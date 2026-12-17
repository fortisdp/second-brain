# Второй мозг — Telegram-бот

Кидаешь боту ссылку (YouTube, TikTok, Reels, статья), пересылаешь пост или пишешь голосовое — он делает конспект (суть, главное, теги, ресурсы) и запоминает. Пишешь вопрос — отвечает по твоим заметкам со ссылками на них.

**Стек:** Cloudflare Workers (сервер, очередь, база D1, векторная база Vectorize, Whisper и эмбеддинги bge-m3 из Workers AI) + Claude API, модель Sonnet 5.5 (конспект и ответы) + Supadata (расшифровка видео по ссылке).

```
Telegram → /webhook (Worker) → очередь JOBS → достать текст → Claude: конспект → D1 + Vectorize → карточка в Telegram
вопрос   → /webhook → очередь → bge-m3 → Vectorize: ближайшие куски → Claude: ответ по ним → Telegram
```

## Что понадобится

- [Node.js](https://nodejs.org) 20 или новее (проверка: `node -v`).
- Аккаунт Cloudflare (уже есть).
- Ключ Claude API из [Claude Console](https://platform.claude.com) (можно тот же, что для CopyLab, или новый).
- Бесплатный аккаунт [Supadata](https://supadata.ai) — 100 кредитов в месяц без карты.

## Запуск по шагам

**1. Бот в Telegram.** Напиши [@BotFather](https://t.me/BotFather) → `/newbot` → имя и username. Сохрани токен (`123456:ABC…`) — это пароль бота, никому не показывай.

**2. Ключ Supadata.** Зарегистрируйся на supadata.ai → Dashboard → API key.

**3. Код и зависимости.** В терминале:

```bash
git clone https://github.com/fortisdp/second-brain.git
cd second-brain
npm install
npx wrangler login          # откроется браузер, разреши доступ к Cloudflare
```

**4. База заметок (D1).**

```bash
npx wrangler d1 create second-brain
```

Команда выведет `database_id`. Вставь его в `wrangler.toml` вместо `ВСТАВЬ_ID_ИЗ_wrangler_d1_create`, затем создай таблицы:

```bash
npm run db:init
```

**5. Векторная база и очередь.**

```bash
npx wrangler vectorize create second-brain --dimensions=1024 --metric=cosine
npx wrangler queues create second-brain-jobs
```

`1024` — длина вектора модели bge-m3, менять нельзя.

**6. Деплой.**

```bash
npm run deploy
```

В конце будет адрес вида `https://second-brain.<твой-поддомен>.workers.dev`.

**7. Секреты.** Каждая команда спросит значение — вставляешь и жмёшь Enter. В чат и в код их не кладём.

```bash
npx wrangler secret put TELEGRAM_TOKEN      # токен от BotFather
npx wrangler secret put ANTHROPIC_API_KEY   # ключ Claude API
npx wrangler secret put SUPADATA_API_KEY    # ключ Supadata
npx wrangler secret put WEBHOOK_SECRET      # любая длинная строка из букв и цифр, придумай сам
npx wrangler secret put ALLOWED_USER_IDS    # пока впиши 0, ниже узнаем твой ID
```

**8. Подключить webhook.** Открой в браузере:

```
https://second-brain.<твой-поддомен>.workers.dev/setup?secret=<твой WEBHOOK_SECRET>
```

Должен прийти JSON, где `"ok": true` в обоих блоках.

**9. Свой ID и проверка.** Напиши боту `/start` — он ответит «Это личный бот. Твой Telegram ID: 123…». Впиши его:

```bash
npx wrangler secret put ALLOWED_USER_IDS    # твой ID (несколько — через запятую)
```

Снова `/start` — придёт инструкция. Кинь ссылку на любое видео — через 10–60 секунд будет конспект.

## Если что-то не работает

- `npm run logs` — живые логи воркера, там видна причина любой ошибки.
- Бот молчит: проверь шаг 8 (webhook) и что твой ID в `ALLOWED_USER_IDS`.
- `Exceeded CPU time limit` в логах: на бесплатном плане у воркера 10 мс процессорного времени на запрос. Обычно хватает, но большие видеофайлы и огромные страницы могут не влезть. Решение — Workers Paid ($5/мес) в Cloudflare → Workers → Plans.
- Поиск находит слишком мало или слишком много: поменяй `MIN_SCORE` в `wrangler.toml` (0.35–0.6) и `npm run deploy`.

## Команды бота

| Что пишешь | Что делает |
| --- | --- |
| ссылка / пересланный пост / длинный текст / голосовое | конспект + сохранение |
| короткий вопрос или `/ask вопрос` | ответ по заметкам с источниками |
| `/find запрос` | список похожих заметок |
| `/save текст` | сохранить короткий текст |
| `/recent`, `/tags`, `/tag имя` | последние, все теги, по тегу |
| `/note 12`, `/delete 12` | открыть, удалить |

## Разработка

```bash
npm test        # 15 тестов: разбор сообщений, извлечение текста, сквозной сценарий на подделках D1/Vectorize/AI
```

Код: `src/index.js` (вход: webhook и очередь), `src/bot.js` (разбор сообщений и команды), `src/pipeline.js` (конспект и ответ), `src/extract.js` (текст из видео/статей/голоса), `src/brain.js` (Claude и эмбеддинги), `src/store.js` (D1 и Vectorize), `src/format.js` (карточка заметки).
