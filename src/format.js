// Как заметка выглядит в Telegram (HTML-разметка: <b>, <i>, <a>).
import { escapeHtml } from "./telegram.js";

const ICON = { video: "🎬", article: "📰", post: "📌", voice: "🎙", text: "📝" };

export function noteCard(n) {
  const points = parse(n.key_points);
  const resources = parse(n.resources);
  const tags = n.tags.trim().split(/\s+/).filter(Boolean);
  const parts = [
    `${ICON[n.source_type] || "📝"} <b>${escapeHtml(n.title)}</b>`,
    escapeHtml(n.tldr),
    points.length ? `<b>Главное</b>\n${points.map((p) => `• ${escapeHtml(p)}`).join("\n")}` : "",
    resources.length ? `<b>Ресурсы</b>\n${resources.map(resourceLine).join("\n")}` : "",
    [tags.map((t) => `#${escapeHtml(t)}`).join(" "), n.source_url ? `<a href="${escapeHtml(n.source_url)}">источник</a>` : "", `/note ${n.id}`]
      .filter(Boolean).join(" · "),
  ];
  return parts.filter(Boolean).join("\n\n");
}

function resourceLine(r) {
  const name = /^https?:\/\//.test(r.url || "") ? `<a href="${escapeHtml(r.url)}">${escapeHtml(r.name)}</a>` : escapeHtml(r.name);
  return `• ${name}${r.note ? ` — ${escapeHtml(r.note)}` : ""}`;
}

function parse(json) {
  try { return JSON.parse(json) || []; } catch { return []; }
}
