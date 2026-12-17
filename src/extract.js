// Шаг 1 конвейера: из того, что прислали, достаём ТЕКСТ.
//   видео-ссылка  → Supadata (расшифровка YouTube/TikTok/Instagram/X/Facebook)
//   ссылка        → скачиваем страницу и вырезаем текст из HTML
//   голосовое/видео-файл → Whisper в Cloudflare Workers AI
//   длинный текст / пересланный пост → берём как есть
import { Buffer } from "node:buffer";
import { downloadFile, UserError } from "./telegram.js";

const VIDEO_HOSTS = /(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|x\.com|twitter\.com|facebook\.com|fb\.watch)$/i;
const MAX_CONTENT = 200_000; // ~50k токенов: хватает на часовое видео
const MAX_HTML = 2_000_000;
const WHISPER = "@cf/openai/whisper-large-v3-turbo";

export function isVideoUrl(url) {
  try {
    return VIDEO_HOSTS.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

export async function getSource(job, env) {
  if (job.kind === "media") {
    const bytes = await downloadFile(env, job.fileId);
    const text = await transcribeAudio(env, bytes);
    return { content: cap(text), sourceType: job.mediaType === "video" ? "video" : "voice", sourceUrl: null, comment: job.caption || "" };
  }

  const { text = "", urls = [] } = job;
  const textWithoutUrls = urls.reduce((t, u) => t.split(u).join(" "), text).trim();

  // Пересланный пост или длинный текст: сам текст и есть материал, ссылки — его ресурсы.
  if (!urls.length || textWithoutUrls.length > 280) {
    if (textWithoutUrls.length < 20) throw new UserError("Тут почти нет текста — нечего конспектировать.");
    const linksNote = urls.length ? `\n\nСсылки из поста:\n${urls.join("\n")}` : "";
    return { content: cap(text + linksNote), sourceType: job.forwarded ? "post" : "text", sourceUrl: urls[0] || null, comment: "" };
  }

  // Короткий комментарий + ссылка: материал — то, что по ссылке.
  const url = urls[0];
  if (isVideoUrl(url)) {
    return { content: cap(await videoTranscript(env, url)), sourceType: "video", sourceUrl: url, comment: textWithoutUrls };
  }
  return { content: cap(await articleText(url)), sourceType: "article", sourceUrl: url, comment: textWithoutUrls };
}

function cap(s) {
  return s.length > MAX_CONTENT ? s.slice(0, MAX_CONTENT) + "\n[…текст обрезан]" : s;
}

// ---------- Видео по ссылке: Supadata ----------
// https://docs.supadata.ai/get-transcript — mode=auto: сначала готовые субтитры (1 кредит),
// если их нет — генерирует расшифровку ИИ (2 кредита за минуту видео).
export async function videoTranscript(env, url, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!env.SUPADATA_API_KEY) throw new UserError("Не задан SUPADATA_API_KEY — видео по ссылкам пока не читаю.");
  const headers = { "x-api-key": env.SUPADATA_API_KEY };
  const api = "https://api.supadata.ai/v1/transcript";
  const res = await fetch(`${api}?url=${encodeURIComponent(url)}&text=true&mode=auto`, { headers });

  if (res.status === 206) throw new UserError("У этого видео нет речи или субтитров — расшифровать нечего.");
  if (res.status === 401 || res.status === 403) throw new UserError("Supadata не принял ключ. Проверь SUPADATA_API_KEY.");
  if (res.status === 402 || res.status === 429) throw new UserError("Кончились кредиты Supadata (или лимит запросов). Попробуй позже.");
  const data = await res.json().catch(() => ({}));
  if (res.status === 200) return asText(data.content);
  if (res.status !== 202 || !data.jobId) throw new UserError(`Supadata не смог прочитать видео (${res.status}${data.message ? `: ${data.message}` : ""}).`);

  // Длинное видео: Supadata делает задачу в фоне, опрашиваем раз в 2 секунды (до ~10 минут).
  for (let i = 0; i < 300; i++) {
    await sleep(2000);
    const job = await (await fetch(`${api}/${data.jobId}`, { headers })).json().catch(() => ({}));
    if (job.status === "completed") return asText(job.content ?? job.result?.content);
    if (job.status === "failed") throw new UserError(`Supadata не смог расшифровать видео: ${job.error?.message || job.error || "ошибка"}.`);
  }
  throw new UserError("Расшифровка видео идёт слишком долго. Попробуй ещё раз позже.");
}

function asText(content) {
  if (Array.isArray(content)) return content.map((c) => c.text).join(" ");
  if (typeof content !== "string" || !content.trim()) throw new UserError("Расшифровка пришла пустой.");
  return content;
}

// ---------- Статья по ссылке ----------
export async function articleText(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; SecondBrainBot/1.0)", accept: "text/html,*/*" },
      redirect: "follow",
    });
  } catch {
    throw new UserError("Не открылась ссылка.");
  }
  if (!res.ok) throw new UserError(`Сайт ответил ошибкой ${res.status}. Перешли текст поста или статьи сообщением.`);
  const type = res.headers.get("content-type") || "";
  if (!/text\/html|text\/plain|xml/.test(type)) throw new UserError("По ссылке не страница с текстом (PDF и файлы пока не читаю).");
  const html = (await res.text()).slice(0, MAX_HTML);
  const text = /text\/plain/.test(type) ? html : htmlToText(html);
  if (text.length < 200) throw new UserError("Со страницы почти не достаётся текст (часто так у соцсетей и сайтов за логином). Перешли сам текст сообщением.");
  return text;
}

export function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").trim();
  let body = html.match(/<article[\s\S]*?<\/article>/i)?.[0] || html.match(/<main[\s\S]*?<\/main>/i)?.[0] || html;
  body = body
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|aside)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decodeEntities(body).replace(/[ \t\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return title ? `${decodeEntities(title)}\n\n${text}` : text;
}

function decodeEntities(s) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", laquo: "«", raquo: "»", hellip: "…" };
  return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, code) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return named[code.toLowerCase()] ?? m;
  });
}

// ---------- Голос и видеофайлы: Whisper ----------
// Модель принимает аудио в base64 и сама определяет язык.
export async function transcribeAudio(env, bytes) {
  let out;
  try {
    out = await env.AI.run(WHISPER, { audio: Buffer.from(bytes).toString("base64") });
  } catch (e) {
    console.error("whisper", e);
    throw new UserError("Не получилось расшифровать аудио. Если это большое видео — пришли ссылку на него вместо файла.");
  }
  const text = (out?.text || "").trim();
  if (!text) throw new UserError("В записи не нашлось речи.");
  return text;
}
