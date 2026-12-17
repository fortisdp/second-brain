// Сквозной сценарий: webhook → очередь → конспект → поиск → ответ.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { makeEnv, installFetch } from "./fakes.mjs";

const SUMMARY = {
  title: "Как устроен RAG",
  tldr: "RAG ищет куски заметок по смыслу и даёт их модели.",
  key_points: ["Эмбеддинги превращают текст в векторы", "Векторная база ищет ближайшие"],
  tags: ["RAG", "#ИИ"],
  resources: [{ name: "Cloudflare Vectorize", url: "https://developers.cloudflare.com/vectorize/", note: "векторная база" }],
};

function claude(body) {
  if (body.output_config?.format) return JSON.stringify(SUMMARY);
  return "RAG сначала ищет похожие куски, потом отвечает по ним [1].";
}

async function webhook(env, message, secret = "s3cret") {
  const waits = [];
  const res = await worker.fetch(
    new Request("https://bot.example/webhook", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": secret, "content-type": "application/json" },
      body: JSON.stringify({ update_id: 1, message: { message_id: 7, chat: { id: 42 }, from: { id: 42 }, ...message } }),
    }),
    env,
    { waitUntil: (p) => waits.push(p) },
  );
  await Promise.all(waits);
  return res;
}

async function drain(env) {
  while (env.JOBS.sent.length) {
    const body = env.JOBS.sent.shift();
    await worker.queue({ messages: [{ body, ack() {} }] }, env);
  }
}

test("чужой секрет → 403, чужой пользователь → тишина", async () => {
  const env = makeEnv();
  const f = installFetch({ claude });
  try {
    assert.equal((await webhook(env, { text: "hi" }, "bad")).status, 403);
    await webhook(env, { text: "привет", from: { id: 1 } });
    assert.equal(f.tg.length, 0);
    assert.equal(env.JOBS.sent.length, 0);
  } finally { f.restore(); }
});

test("статья → конспект в D1 и векторы → вопрос → ответ с источником", async () => {
  const env = makeEnv();
  const article = `<html><title>RAG простыми словами</title><article>${"<p>Эмбеддинги превращают текст в векторы, а векторная база ищет ближайшие куски. </p>".repeat(20)}</article></html>`;
  const f = installFetch({ claude, page: () => new Response(article, { headers: { "content-type": "text/html; charset=utf-8" } }) });
  try {
    const url = "https://habr.com/ru/articles/rag";
    await webhook(env, { text: `${url} про поиск`, entities: [{ type: "url", offset: 0, length: url.length }] });
    assert.equal(f.tg[0].body.text, "⏳ Принял, разбираю…");
    await drain(env);

    const note = env.DB._db.prepare("SELECT * FROM notes").get();
    assert.equal(note.title, "Как устроен RAG");
    assert.equal(note.source_type, "article");
    assert.equal(note.tags, " rag ии ");
    assert.ok(env.VECTORS.store.size >= 2);
    const card = f.tg.at(-1);
    assert.equal(card.method, "editMessageText");
    assert.match(card.body.text, /Как устроен RAG/);

    await webhook(env, { text: "эмбеддинги превращают текст в векторы?" });
    await drain(env);
    const reply = f.tg.at(-1).body.text;
    assert.match(reply, /RAG сначала ищет/);
    assert.match(reply, /\[1\] Как устроен RAG — \/note 1/);

    await webhook(env, { text: "/tag rag" });
    assert.match(f.tg.at(-1).body.text, /Как устроен RAG — \/note 1/);

    await webhook(env, { text: "/delete 1" });
    assert.equal(env.VECTORS.store.size, 0);
    assert.equal(env.DB._db.prepare("SELECT count(*) n FROM chunks").get().n, 0);
  } finally { f.restore(); }
});

test("голосовое → Whisper → заметка с типом voice", async () => {
  const env = makeEnv();
  const f = installFetch({ claude });
  try {
    await webhook(env, { voice: { file_id: "v1", mime_type: "audio/ogg" } });
    await drain(env);
    assert.ok(env.AI.calls.some((m) => m.includes("whisper")));
    assert.equal(env.DB._db.prepare("SELECT source_type FROM notes").get().source_type, "voice");
  } finally { f.restore(); }
});

test("видео-ссылка → Supadata; вопрос без заметок → честный отказ", async () => {
  const env = makeEnv();
  const f = installFetch({ claude, supadata: () => Response.json({ content: "Сегодня разберём таргет в Facebook: аудитории, бюджеты, креативы.", lang: "ru" }) });
  try {
    await webhook(env, { text: "совсем другое?" });
    await drain(env);
    assert.match(f.tg.at(-1).body.text, /ничего нет/);

    const url = "https://www.tiktok.com/@a/video/1";
    await webhook(env, { text: url, entities: [{ type: "url", offset: 0, length: url.length }] });
    await drain(env);
    assert.equal(env.DB._db.prepare("SELECT source_type FROM notes").get().source_type, "video");
  } finally { f.restore(); }
});

test("ошибка пользователя показывается в статусном сообщении", async () => {
  const env = makeEnv({ SUPADATA_API_KEY: "" });
  const f = installFetch({ claude });
  try {
    const url = "https://youtu.be/x";
    await webhook(env, { text: url, entities: [{ type: "url", offset: 0, length: url.length }] });
    await drain(env);
    assert.match(f.tg.at(-1).body.text, /SUPADATA_API_KEY/);
  } finally { f.restore(); }
});
