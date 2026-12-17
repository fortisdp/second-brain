import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, isAllowed } from "../src/bot.js";
import { extractUrls } from "../src/telegram.js";
import { htmlToText, isVideoUrl, videoTranscript } from "../src/extract.js";
import { chunkText, normalizeTag } from "../src/brain.js";
import { noteCard } from "../src/format.js";

test("ссылки достаются из entities, включая спрятанные под текстом", () => {
  const msg = {
    text: "Смотри youtu.be/abc и вот тут",
    entities: [{ type: "url", offset: 7, length: 12 }, { type: "text_link", offset: 22, length: 3, url: "https://site.ru/a" }],
  };
  assert.deepEqual(extractUrls(msg), ["https://youtu.be/abc", "https://site.ru/a"]);
});

test("classify: вопрос, ссылка, пересланный пост, голосовое, команда", () => {
  assert.equal(classify({ text: "что такое RAG?" }).type, "ask");
  const link = classify({ text: "https://www.tiktok.com/@a/video/1", entities: [{ type: "url", offset: 0, length: 33 }] });
  assert.equal(link.type, "ingest");
  assert.equal(link.job.urls[0], "https://www.tiktok.com/@a/video/1");
  assert.equal(classify({ text: "короткий", forward_origin: { type: "channel" } }).job.forwarded, true);
  assert.equal(classify({ voice: { file_id: "v1" } }).job.kind, "media");
  assert.equal(classify({ video: { file_id: "v2" } }).job.mediaType, "video");
  assert.deepEqual(classify({ text: "/tag@my_bot Маркетинг" }), { type: "command", cmd: "tag", arg: "Маркетинг" });
  assert.equal(classify({ text: "x".repeat(300) }).type, "ingest");
});

test("белый список пользователей", () => {
  assert.ok(isAllowed({ ALLOWED_USER_IDS: "1, 42" }, 42));
  assert.ok(!isAllowed({ ALLOWED_USER_IDS: "1" }, 42));
  assert.ok(!isAllowed({}, 42));
});

test("видео-хосты распознаются", () => {
  for (const u of ["https://youtu.be/x", "https://www.youtube.com/watch?v=1", "https://vm.tiktok.com/x", "https://www.instagram.com/reel/x", "https://x.com/a/status/1"]) assert.ok(isVideoUrl(u), u);
  assert.ok(!isVideoUrl("https://habr.com/ru/articles/1"));
});

test("htmlToText вырезает скрипты и меню, берёт article", () => {
  const html = `<html><head><title>Статья &laquo;про RAG&raquo;</title><script>alert(1)</script></head>
  <body><nav>Меню</nav><article><h1>RAG</h1><p>Поиск &amp; генерация.</p><p>Второй абзац</p></article><footer>©</footer></body></html>`;
  const t = htmlToText(html);
  assert.match(t, /^Статья «про RAG»/);
  assert.match(t, /Поиск & генерация\./);
  assert.doesNotMatch(t, /alert|Меню|©/);
});

test("chunkText режет с нахлёстом и ограничением", () => {
  const text = Array.from({ length: 200 }, (_, i) => `Предложение номер ${i}.`).join(" ");
  const chunks = chunkText(text, 300, 50, 5);
  assert.equal(chunks.length, 5);
  assert.ok(chunks.every((c) => c.length <= 300));
  assert.deepEqual(chunkText("коротко"), ["коротко"]);
});

test("normalizeTag", () => {
  assert.equal(normalizeTag("#Facebook Ads"), "facebook_ads");
  assert.equal(normalizeTag("ИИ-агенты!"), "ии_агенты");
});

test("noteCard экранирует HTML и показывает ресурсы", () => {
  const card = noteCard({
    id: 3, source_type: "video", source_url: "https://youtu.be/x", title: "A <b>", tldr: "Суть",
    key_points: JSON.stringify(["пункт 1"]), tags: " ai rag ", resources: JSON.stringify([{ name: "Supabase", url: "https://supabase.com", note: "БД" }, { name: "Книга", url: "", note: "" }]),
  });
  assert.match(card, /A &lt;b&gt;/);
  assert.match(card, /<a href="https:\/\/supabase.com">Supabase<\/a> — БД/);
  assert.match(card, /#ai #rag/);
  assert.match(card, /\/note 3/);
});

test("Supadata: асинхронная задача опрашивается до completed", async () => {
  const orig = globalThis.fetch;
  let polls = 0;
  globalThis.fetch = async (url) => {
    if (!String(url).includes("/transcript/")) return Response.json({ jobId: "j1" }, { status: 202 });
    polls++;
    return Response.json(polls < 2 ? { status: "active" } : { status: "completed", content: "текст видео" });
  };
  try {
    const t = await videoTranscript({ SUPADATA_API_KEY: "k" }, "https://youtu.be/x", { sleep: async () => {} });
    assert.equal(t, "текст видео");
    assert.equal(polls, 2);
  } finally { globalThis.fetch = orig; }
});

test("Supadata 206 = понятная ошибка", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 206 });
  try {
    await assert.rejects(videoTranscript({ SUPADATA_API_KEY: "k" }, "https://youtu.be/x"), /нет речи/);
  } finally { globalThis.fetch = orig; }
});
