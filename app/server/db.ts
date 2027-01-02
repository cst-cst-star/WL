import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WlError } from "./errors.ts";

/** One entry per schema version; never edit an entry that has been released, append a new one. */
export const MIGRATIONS = [
  `CREATE TABLE books (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL UNIQUE,
     page_count INTEGER NOT NULL, kind TEXT NOT NULL, added_at TEXT NOT NULL
   ) STRICT;
   CREATE TABLE sections (
     id TEXT PRIMARY KEY, book_id TEXT NOT NULL REFERENCES books(id), title TEXT NOT NULL, level INTEGER NOT NULL,
     ord INTEGER NOT NULL, start_page INTEGER NOT NULL, end_page INTEGER NOT NULL, source TEXT NOT NULL
   ) STRICT;
   CREATE INDEX sections_by_book ON sections(book_id, source, ord);
   CREATE TABLE pages (
     book_id TEXT NOT NULL REFERENCES books(id), page INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
     PRIMARY KEY (book_id, page)
   ) STRICT;
   CREATE TABLE blocks (
     id TEXT PRIMARY KEY, book_id TEXT NOT NULL, page INTEGER NOT NULL, ord INTEGER NOT NULL, type TEXT NOT NULL,
     bbox TEXT NOT NULL, text TEXT NOT NULL, parser TEXT NOT NULL,
     UNIQUE (book_id, page, ord), FOREIGN KEY (book_id, page) REFERENCES pages(book_id, page)
   ) STRICT;`,
  `ALTER TABLE books ADD COLUMN size INTEGER;
   ALTER TABLE books ADD COLUMN mtime_ms REAL;
   ALTER TABLE pages ADD COLUMN error TEXT;`,
  // One value that changes whenever the file is replaced or rewritten, even with its old size and date.
  `ALTER TABLE books DROP COLUMN size;
   ALTER TABLE books DROP COLUMN mtime_ms;
   ALTER TABLE books ADD COLUMN stamp TEXT;`,
  // Version 2 kept MinerU's own words here, which could hold a download key.
  "UPDATE pages SET error = NULL;",
  // Removing a section removes its threads only while they are empty: a message holds on to its thread.
  `CREATE TABLE selections (
     id TEXT PRIMARY KEY, book_id TEXT NOT NULL REFERENCES books(id), page INTEGER NOT NULL, bbox TEXT NOT NULL,
     block_ids TEXT NOT NULL, text TEXT NOT NULL, has_image INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE threads (
     id TEXT PRIMARY KEY, section_id TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE, kind TEXT NOT NULL, ord INTEGER NOT NULL,
     selection_id TEXT REFERENCES selections(id), message_id TEXT REFERENCES messages(id), quote TEXT,
     UNIQUE (section_id, ord)
   ) STRICT;
   CREATE UNIQUE INDEX one_main_thread ON threads(section_id) WHERE kind = 'main';
   CREATE TABLE messages (
     id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id), ord INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL,
     selection_id TEXT REFERENCES selections(id), status TEXT NOT NULL, error TEXT, citations TEXT NOT NULL DEFAULT '[]',
     UNIQUE (thread_id, ord)
   ) STRICT;`,
  `ALTER TABLE books ADD COLUMN setting TEXT NOT NULL DEFAULT '讲完整一些，配上图解、例子和易错点。';
   ALTER TABLE books ADD COLUMN web_search INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE messages ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
   ALTER TABLE messages ADD COLUMN sources TEXT NOT NULL DEFAULT '[]';
   ALTER TABLE messages ADD COLUMN files TEXT NOT NULL DEFAULT '[]';
   ALTER TABLE messages ADD COLUMN usage TEXT;
   ALTER TABLE messages ADD COLUMN page INTEGER;`,
  `ALTER TABLE messages ADD COLUMN quoted_id TEXT REFERENCES messages(id);
   ALTER TABLE messages ADD COLUMN quote TEXT;`,
  "ALTER TABLE messages ADD COLUMN open_note TEXT;",
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
   CREATE TABLE note_links (
     book_id TEXT NOT NULL REFERENCES books(id), page TEXT NOT NULL, path TEXT NOT NULL,
     version TEXT NOT NULL, linked_at TEXT NOT NULL, PRIMARY KEY (book_id, page)
   ) STRICT;`,
  `ALTER TABLE messages ADD COLUMN asked INTEGER;
   UPDATE messages SET asked = rowid;
   CREATE UNIQUE INDEX asked_order ON messages(asked);`,
  // Removing a folder puts its books back on the shelf itself; it never removes them.
  `CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
   ALTER TABLE books ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;`,
];

export function openDb(file: string): DatabaseSync {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function migrate(db: DatabaseSync): void {
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
  if (version > MIGRATIONS.length) {
    throw new WlError("data", "db_too_new", "数据是由更新版本的 WL 保存的，请先更新 WL。");
  }
  MIGRATIONS.slice(version).forEach((sql, i) => {
    transaction(db, () => {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${version + i + 1}`);
    });
  });
}

/** Runs `work` atomically. `work` must be synchronous, so no other statement can slip into the transaction. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Runs a write and reports its failure as something only the user can fix, so that nobody retries the work before it. */
export function saving<T>(write: () => T, advice = "再点“继续解析”"): T {
  try {
    return write();
  } catch (cause) {
    if (cause instanceof WlError) throw cause;
    throw new WlError("resource", "store_failed", `数据保存不了，请检查磁盘空间，${advice}。`, { cause });
  }
}
