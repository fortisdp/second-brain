// Разбор входящего сообщения: команда, материал для конспекта или вопрос.
// Быстрые вещи (команды) делаем сразу, долгие (конспект, ответ) кладём в очередь.
import { send, escapeHtml, extractUrls } from "./telegram.js";
import { recent, byTag, allTags, getNote, deleteNote, search } from "./store.js";
import { noteCard } from "./format.js";

const HELP = `<b>Второй мозг</b> 🧠

<b>Сохранить:</b> пришли ссылку (YouTube, TikTok, Reels, статья), перешли пост, вставь длинный текст или запиши голосовое. Я сделаю конспект и запомню.
Можно добавить к ссылке комментарий — на что обратить внимание.

<b>Спросить:</b> просто напиши короткий вопрос — отвечу по твоим заметкам со ссылками на них.

<b>Команды</b>
/ask вопрос — ответ по заметкам
/find запрос — найти заметки по смыслу
/save текст — сохранить короткий текст как заметку
/recent — последние 10
/tags — все теги
/tag имя — заметки с тегом
/note 12 — открыть заметку
/delete 12 — удалить заметку`;

export function classify(msg) {
  const text = msg.text ?? msg.caption ?? "";
  const media = msg.voice || msg.audio || msg.video_note || msg.video ||
    (msg.document && /^(audio|video)\//.test(msg.document.mime_type || "") ? msg.document : null);
  if (media) {
    const mediaType = msg.video || msg.video_note || /^video/.test(msg.document?.mime_type || "") ? "video" : "audio";
    return { type: "ingest", job: { kind: "media", fileId: media.file_id, mediaType, caption: text } };
  }
  if (text.startsWith("/")) {
    const [, cmd, arg = ""] = text.match(/^\/(\w+)(?:@\w+)?\s*([\s\S]*)$/) || [];
    return { type: "command", cmd: (cmd || "").toLowerCase(), arg: arg.trim() };
  }
  if (!text.trim()) return { type: "unsupported" };
  const urls = extractUrls(msg);
  const forwarded = Boolean(msg.forward_origin || msg.forward_date);
  if (forwarded || urls.length || text.length > 280) {
    return { type: "ingest", job: { kind: "text", text, urls, forwarded } };
  }
  return { type: "ask", question: text.trim() };
}

export function isAllowed(env, userId) {
  const allowed = String(env.ALLOWED_USER_IDS || "").split(/[\s,]+/).filter(Boolean);
  return allowed.includes(String(userId));
}

export async function handleUpdate(update, env) {
  const msg = update.message;
  if (!msg || !msg.from) return;
  const chatId = msg.chat.id;

  if (!isAllowed(env, msg.from.id)) {
    // Чужим не отвечаем ничем, кроме их ID — чтобы владелец мог добавить себя в ALLOWED_USER_IDS.
    if ((msg.text || "").startsWith("/start")) {
      await send(env, chatId, `Это личный бот. Твой Telegram ID: <code>${msg.from.id}</code>`);
    }
    return;
  }

  const c = classify(msg);
  if (c.type === "ingest") return enqueue(env, chatId, msg.message_id, { type: "ingest", ...c.job }, "⏳ Принял, разбираю…");
  if (c.type === "ask") return enqueue(env, chatId, msg.message_id, { type: "ask", question: c.question }, "🔎 Ищу в заметках…");
  if (c.type === "unsupported") return send(env, chatId, "Такое пока не умею. Пришли ссылку, текст или голосовое.");
  return command(env, chatId, msg.message_id, c.cmd, c.arg);
}

async function enqueue(env, chatId, replyTo, job, placeholder) {
  const statusId = await send(env, chatId, placeholder, replyTo);
  await env.JOBS.send({ ...job, chatId, statusId });
}

async function command(env, chatId, replyTo, cmd, arg) {
  switch (cmd) {
    case "start":
    case "help":
      return send(env, chatId, HELP);
    case "ask":
      if (!arg) return send(env, chatId, "Напиши вопрос после команды: /ask как работает RAG");
      return enqueue(env, chatId, replyTo, { type: "ask", question: arg }, "🔎 Ищу в заметках…");
    case "save":
      if (!arg) return send(env, chatId, "Напиши текст после команды: /save …");
      return enqueue(env, chatId, replyTo, { type: "ingest", kind: "text", text: arg, urls: [], forwarded: false }, "⏳ Принял, разбираю…");
    case "find": {
      if (!arg) return send(env, chatId, "Напиши, что искать: /find промпты для таргета");
      const hits = await search(env, chatId, arg, 20);
      const seen = new Map();
      for (const h of hits) if (!seen.has(h.note_id)) seen.set(h.note_id, h);
      if (!seen.size) return send(env, chatId, "Ничего похожего в заметках не нашёл.");
      const lines = [...seen.values()].slice(0, 7).map((h) => `• ${escapeHtml(h.title)} — /note ${h.note_id} <i>(${Math.round(h.score * 100)}%)</i>`);
      return send(env, chatId, `<b>Нашёл:</b>\n${lines.join("\n")}`);
    }
    case "recent":
      return send(env, chatId, listNotes(await recent(env, chatId), "Заметок пока нет. Пришли первую ссылку!"));
    case "tags": {
      const tags = await allTags(env, chatId);
      if (!tags.length) return send(env, chatId, "Тегов пока нет.");
      return send(env, chatId, tags.slice(0, 60).map(([t, n]) => `#${escapeHtml(t)} ${n}`).join("\n") + "\n\nОткрыть: /tag имя");
    }
    case "tag": {
      const tag = arg.replace(/^#/, "").toLowerCase();
      if (!tag) return send(env, chatId, "Напиши тег: /tag маркетинг");
      return send(env, chatId, listNotes(await byTag(env, chatId, tag), `С тегом #${escapeHtml(tag)} ничего нет. Все теги: /tags`));
    }
    case "note": {
      const note = await getNote(env, chatId, parseInt(arg, 10));
      return send(env, chatId, note ? noteCard(note) : "Нет такой заметки. Последние: /recent");
    }
    case "delete": {
      const ok = await deleteNote(env, chatId, parseInt(arg, 10));
      return send(env, chatId, ok ? `🗑 Заметка ${parseInt(arg, 10)} удалена.` : "Нет такой заметки.");
    }
    default:
      return send(env, chatId, "Не знаю такой команды. Список: /help");
  }
}

function listNotes(rows, empty) {
  if (!rows.length) return empty;
  return rows.map((r) => `• ${escapeHtml(r.title)} — /note ${r.id}`).join("\n");
}
