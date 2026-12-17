// Подделки Cloudflare-окружения для тестов: D1 на node:sqlite, Vectorize в памяти,
// Workers AI (эмбеддинги «мешок слов», Whisper), и перехват fetch к Telegram/Claude/Supadata.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())), _db: db };
}

export function fakeVectorize() {
  const store = new Map();
  const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return d / (Math.sqrt(x * y) || 1); };
  return {
    store,
    upsert: async (vs) => vs.forEach((v) => store.set(v.id, v)),
    deleteByIds: async (ids) => ids.forEach((id) => store.delete(id)),
    query: async (vec, { topK }) => ({
      matches: [...store.values()].map((v) => ({ id: v.id, score: cos(vec, v.values), metadata: v.metadata }))
        .sort((a, b) => b.score - a.score).slice(0, topK),
    }),
  };
}

const DIM = 256;
export function bow(text) {
  const v = new Array(DIM).fill(0);
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) {
    let h = 0; for (const ch of w) h = (h * 31 + ch.codePointAt(0)) % DIM;
    v[h] += 1;
  }
  return v;
}

export function fakeAI({ whisperText = "Привет, это голосовая заметка про векторные базы и эмбеддинги." } = {}) {
  const calls = [];
  return {
    calls,
    run: async (model, input) => {
      calls.push(model);
      if (model.includes("bge-m3")) return { shape: [input.text.length, DIM], data: input.text.map(bow) };
      if (model.includes("whisper")) return { text: whisperText };
      throw new Error("unknown model " + model);
    },
  };
}

export function fakeQueue() {
  const sent = [];
  return { sent, send: async (m) => sent.push(m) };
}

// Перехват fetch: возвращает функцию, накапливающую вызовы Telegram.
export function installFetch({ claude, supadata, page } = {}) {
  const tg = [];
  const original = globalThis.fetch;
  let msgId = 100;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url ?? String(input);
    if (url.startsWith("https://api.telegram.org/file/")) return new Response(new Uint8Array([1, 2, 3]));
    if (url.startsWith("https://api.telegram.org/")) {
      const method = url.split("/").pop();
      const body = JSON.parse(init.body);
      tg.push({ method, body });
      if (method === "getFile") return Response.json({ ok: true, result: { file_path: "voice/1.oga" } });
      return Response.json({ ok: true, result: { message_id: ++msgId } });
    }
    if (url.startsWith("https://api.anthropic.com/")) {
      const body = JSON.parse(typeof init.body === "string" ? init.body : await new Response(init.body).text());
      const text = claude(body);
      return Response.json({
        id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn",
        content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 10 },
      });
    }
    if (url.startsWith("https://api.supadata.ai/")) return supadata(url, init);
    if (page) return page(url);
    throw new Error("unexpected fetch " + url);
  };
  return { tg, restore: () => { globalThis.fetch = original; } };
}

export function makeEnv(extra = {}) {
  return {
    TELEGRAM_TOKEN: "TEST", WEBHOOK_SECRET: "s3cret", ALLOWED_USER_IDS: "42", ANTHROPIC_API_KEY: "sk-test",
    SUPADATA_API_KEY: "sd-test", MODEL: "claude-sonnet-5-5", EFFORT: "low",
    DB: fakeD1(), VECTORS: fakeVectorize(), AI: fakeAI(), JOBS: fakeQueue(), ...extra,
  };
}
