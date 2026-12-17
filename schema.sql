-- Заметки: одна строка = один материал (видео, статья, пост, голосовое)
CREATE TABLE IF NOT EXISTS notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  chat_id     INTEGER NOT NULL,
  source_type TEXT    NOT NULL,          -- video | article | post | voice | text
  source_url  TEXT,
  title       TEXT    NOT NULL,
  tldr        TEXT    NOT NULL,
  key_points  TEXT    NOT NULL,          -- JSON-массив строк
  tags        TEXT    NOT NULL,          -- " тег1 тег2 " (пробелы по краям — для поиска LIKE)
  resources   TEXT    NOT NULL,          -- JSON-массив {name, url, note}
  content     TEXT    NOT NULL           -- исходный текст (расшифровка/статья)
);
CREATE INDEX IF NOT EXISTS notes_chat ON notes (chat_id, id);

-- Кусочки текста, по которым ищем. id совпадает с id вектора в Vectorize.
CREATE TABLE IF NOT EXISTS chunks (
  id       TEXT    PRIMARY KEY,          -- "<note_id>-<idx>"
  note_id  INTEGER NOT NULL,
  idx      INTEGER NOT NULL,
  text     TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_note ON chunks (note_id);
