import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WlError } from "./errors.ts";

/** One entry per schema version; never edit an entry that has been released, append a new one. */
const MIGRATIONS = [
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
  // size and mtime_ms tell cheaply whether a book's file may have been replaced; NULL means not recorded yet.
  `ALTER TABLE books ADD COLUMN size INTEGER;
   ALTER TABLE books ADD COLUMN mtime_ms REAL;
   ALTER TABLE pages ADD COLUMN error TEXT;`,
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
