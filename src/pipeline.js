// Долгая работа из очереди: конспект нового материала и ответ на вопрос.
import { edit, escapeHtml, UserError } from "./telegram.js";
import { getSource } from "./extract.js";
import { summarize, answer } from "./brain.js";
import { saveNote, search, getNote } from "./store.js";
import { noteCard } from "./format.js";

export async function processJob(job, env) {
  try {
    if (job.type === "ingest") return await ingest(job, env);
    if (job.type === "ask") return await ask(job, env);
  } catch (e) {
    console.error(job.type, e);
    const text = e instanceof UserError ? `⚠️ ${escapeHtml(e.message)}` : "⚠️ Что-то сломалось. Подробности в логах воркера (npm run logs).";
    await edit(env, job.chatId, job.statusId, text);
  }
}

async function ingest(job, env) {
  const src = await getSource(job, env);                 // 1. достали текст
  const summary = await summarize(env, src);             // 2. Claude сделал конспект
  const id = await saveNote(env, job.chatId, src, summary); // 3. сохранили + векторы
  const note = await getNote(env, job.chatId, id);
  await edit(env, job.chatId, job.statusId, noteCard(note)); // 4. показали карточку
}

async function ask(job, env) {
  const hits = await search(env, job.chatId, job.question, 10);
  if (!hits.length) {
    return edit(env, job.chatId, job.statusId, "В заметках про это ничего нет. Пришли материал — и я запомню.");
  }
  // Группируем куски по заметкам: один источник = один номер [n].
  const groups = new Map();
  for (const h of hits.slice(0, 8)) {
    if (!groups.has(h.note_id)) groups.set(h.note_id, { noteId: h.note_id, title: h.title, texts: [] });
    groups.get(h.note_id).texts.push(h.text);
  }
  const sources = [...groups.values()].map((g) => ({ ...g, text: g.texts.join("\n…\n") }));
  const reply = await answer(env, job.question, sources);
  const list = sources.map((s, i) => `[${i + 1}] ${escapeHtml(s.title)} — /note ${s.noteId}`).join("\n");
  await edit(env, job.chatId, job.statusId, `${escapeHtml(reply)}\n\n<b>Источники</b>\n${list}`);
}
