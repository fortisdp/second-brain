// Точка входа Cloudflare Worker.
//   fetch  — сюда Telegram шлёт сообщения (webhook) и сюда же заходим один раз на /setup
//   queue  — сюда приходят задачи из очереди JOBS (конспект, ответ на вопрос)
import { handleUpdate } from "./bot.js";
import { processJob } from "./pipeline.js";
import { tg } from "./telegram.js";

const COMMANDS = [
  { command: "ask", description: "Вопрос по заметкам" },
  { command: "find", description: "Найти заметки по смыслу" },
  { command: "recent", description: "Последние заметки" },
  { command: "tags", description: "Все теги" },
  { command: "save", description: "Сохранить короткий текст" },
  { command: "help", description: "Как пользоваться" },
];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/webhook") {
      // Проверяем, что запрос действительно от Telegram: он присылает секрет, который мы задали в /setup.
      if (request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const update = await request.json();
      // Отвечаем Telegram сразу, а сообщение разбираем в фоне — иначе он пришлёт его повторно.
      ctx.waitUntil(handleUpdate(update, env).catch((e) => console.error("update", e)));
      return new Response("ok");
    }

    // Один раз после деплоя: https://<воркер>/setup?secret=<WEBHOOK_SECRET>
    if (url.pathname === "/setup") {
      if (!env.WEBHOOK_SECRET || url.searchParams.get("secret") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const hook = await tg(env, "setWebhook", {
        url: `${url.origin}/webhook`,
        secret_token: env.WEBHOOK_SECRET,
        allowed_updates: ["message"],
        drop_pending_updates: true,
      });
      const cmds = await tg(env, "setMyCommands", { commands: COMMANDS });
      return Response.json({ webhook: hook, commands: cmds });
    }

    return new Response("second-brain работает");
  },

  async queue(batch, env) {
    for (const message of batch.messages) {
      await processJob(message.body, env); // ошибки processJob ловит сам и пишет пользователю
      message.ack();
    }
  },
};
