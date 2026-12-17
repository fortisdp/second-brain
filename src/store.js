// Хранилище: D1 (обычная SQL-база) для заметок и Vectorize (векторная база) для поиска по смыслу.
import { chunkText, embed } from "./brain.js";

// Порог близости: ниже — считаем, что кусок не про вопрос. Подбирается на живых данных (переменная MIN_SCORE).
const DEFAULT_MIN_SCORE = 0.45;

export async function saveNote(env, chatId, src, s) {
  const row = await env.DB.prepare(
    `INSERT INTO notes (chat_id, source_type, source_url, title, tldr, key_points, tags, resources, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(
    chatId, src.sourceType, src.sourceUrl, s.title, s.tldr,
    JSON.stringify(s.key_points), ` ${s.tags.join(" ")} `, JSON.stringify(s.resources), src.content,
  ).first();
  const id = row.id;

  // Кусок 0 — сам конспект (по нему лучше всего ищется суть), дальше — исходный текст.
  const pieces = [`${s.title}\n${s.tldr}\n${s.key_points.join("\n")}`, ...chunkText(src.content)];
  const vectors = await embed(env, pieces);
  await env.DB.batch(pieces.map((text, i) =>
    env.DB.prepare("INSERT INTO chunks (id, note_id, idx, text) VALUES (?, ?, ?, ?)").bind(`${id}-${i}`, id, i, text),
  ));
  await env.VECTORS.upsert(vectors.map((values, i) => ({ id: `${id}-${i}`, values, metadata: { note_id: id, chat_id: chatId } })));
  return id;
}

// Поиск по смыслу: вопрос → вектор → ближайшие куски → их заметки.
export async function search(env, chatId, query, topK = 10) {
  const [vector] = await embed(env, [query]);
  // Фильтра по chat_id в Vectorize нет (для него нужен отдельный индекс метаданных) — чужие куски отсекает SQL ниже.
  const res = await env.VECTORS.query(vector, { topK, returnMetadata: "all" });
  const min = Number(env.MIN_SCORE) || DEFAULT_MIN_SCORE;
  const matches = (res.matches || []).filter((m) => m.score >= min);
  if (!matches.length) return [];
  const ids = matches.map((m) => m.id);
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.note_id, c.text, n.title FROM chunks c JOIN notes n ON n.id = c.note_id
     WHERE c.id IN (${ids.map(() => "?").join(",")}) AND n.chat_id = ?`,
  ).bind(...ids, chatId).all();
  const byId = new Map(results.map((r) => [r.id, r]));
  return matches.map((m) => byId.get(m.id) && { ...byId.get(m.id), score: m.score }).filter(Boolean);
}

export async function recent(env, chatId, limit = 10) {
  const { results } = await env.DB.prepare(
    "SELECT id, title, tags, created_at FROM notes WHERE chat_id = ? ORDER BY id DESC LIMIT ?",
  ).bind(chatId, limit).all();
  return results;
}

export async function byTag(env, chatId, tag, limit = 20) {
  const { results } = await env.DB.prepare(
    "SELECT id, title, tags, created_at FROM notes WHERE chat_id = ? AND tags LIKE ? ORDER BY id DESC LIMIT ?",
  ).bind(chatId, `% ${tag} %`, limit).all();
  return results;
}

export async function allTags(env, chatId) {
  const { results } = await env.DB.prepare("SELECT tags FROM notes WHERE chat_id = ?").bind(chatId).all();
  const counts = {};
  for (const r of results) for (const t of r.tags.trim().split(/\s+/).filter(Boolean)) counts[t] = (counts[t] || 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1]);
}

export async function getNote(env, chatId, id) {
  return env.DB.prepare("SELECT * FROM notes WHERE id = ? AND chat_id = ?").bind(id, chatId).first();
}

export async function deleteNote(env, chatId, id) {
  const note = await getNote(env, chatId, id);
  if (!note) return false;
  const { results } = await env.DB.prepare("SELECT id FROM chunks WHERE note_id = ?").bind(id).all();
  if (results.length) await env.VECTORS.deleteByIds(results.map((r) => r.id));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM chunks WHERE note_id = ?").bind(id),
    env.DB.prepare("DELETE FROM notes WHERE id = ?").bind(id),
  ]);
  return true;
}
