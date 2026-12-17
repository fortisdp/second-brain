// Обёртка над Telegram Bot API: https://core.telegram.org/bots/api
// Любой метод = POST https://api.telegram.org/bot<токен>/<метод> с JSON-телом.

const MAX_TEXT = 4000; // лимит Telegram — 4096 символов на сообщение

export async function tg(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) console.error(`Telegram ${method} failed:`, data.description || res.status);
  return data;
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function clip(text) {
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 1) + "…" : text;
}

export async function send(env, chatId, html, replyTo) {
  const body = { chat_id: chatId, text: clip(html), parse_mode: "HTML", link_preview_options: { is_disabled: true } };
  if (replyTo) body.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
  const data = await tg(env, "sendMessage", body);
  return data.result?.message_id;
}

// Меняем сообщение «⏳ разбираю…» на готовую карточку. Не вышло — шлём новым сообщением.
export async function edit(env, chatId, messageId, html) {
  if (messageId) {
    const data = await tg(env, "editMessageText", {
      chat_id: chatId, message_id: messageId, text: clip(html), parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    if (data.ok) return;
  }
  await send(env, chatId, html);
}

// Скачать файл, который прислали боту (голосовое, видео). Бот может скачать до 20 МБ.
export async function downloadFile(env, fileId) {
  const info = await tg(env, "getFile", { file_id: fileId });
  if (!info.ok) throw new UserError("Telegram не отдал файл. Для ботов лимит — 20 МБ.");
  const res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${info.result.file_path}`);
  if (!res.ok) throw new UserError("Не получилось скачать файл из Telegram.");
  return new Uint8Array(await res.arrayBuffer());
}

// Все ссылки из сообщения: и видимые (url), и спрятанные под текстом (text_link).
export function extractUrls(msg) {
  const text = msg.text ?? msg.caption ?? "";
  const entities = msg.entities ?? msg.caption_entities ?? [];
  const urls = [];
  for (const e of entities) {
    if (e.type === "text_link" && e.url) urls.push(e.url);
    if (e.type === "url") urls.push(sliceUtf16(text, e.offset, e.length));
  }
  if (!entities.length) {
    for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/g)) urls.push(m[0]);
  }
  return [...new Set(urls.map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`)))];
}

// Telegram считает offset в UTF-16 единицах — как и строки JS, так что slice подходит напрямую.
function sliceUtf16(text, offset, length) {
  return text.slice(offset, offset + length);
}

// Ошибка, текст которой можно показать пользователю как есть.
export class UserError extends Error {}
