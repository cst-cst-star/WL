import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { saving, transaction } from "../db.ts";

/** `version` is what the page and its file had in common when they were last alike. */
const Link = z.object({ page: z.string(), path: z.string(), version: z.string() });
export type Link = z.infer<typeof Link>;

const FOLDER = "note_folder";

/** Which file of the learner's notes folder a page belongs to. */
export class NoteLinks {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) { this.#db = db; }

  folder(): string | null {
    return z.string().nullable().parse(this.#db.prepare("SELECT value FROM settings WHERE key = ?").get(FOLDER)?.value ?? null);
  }

  setFolder(folder: string | null): void {
    write(() => folder === null ? this.#db.prepare("DELETE FROM settings WHERE key = ?").run(FOLDER)
      : this.#db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(FOLDER, folder));
  }

  /** The newest first. */
  of(bookId: string): Link[] {
    return z.array(Link).parse(this.#db.prepare("SELECT page, path, version FROM note_links WHERE book_id = ? ORDER BY linked_at DESC, page").all(bookId).map((row) => ({ ...row })));
  }

  set(bookId: string, { page, path, version }: Link): void {
    write(() => this.#db.prepare(`INSERT INTO note_links (book_id, page, path, version, linked_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (book_id, page) DO UPDATE SET path = excluded.path, version = excluded.version, linked_at = excluded.linked_at`)
      .run(bookId, page, path, version, new Date().toISOString()));
  }

  /** Sets what the page of a file, if it still has one, has in common with it. */
  settle(bookId: string, path: string, version: string): void {
    write(() => this.#db.prepare("UPDATE note_links SET version = ? WHERE book_id = ? AND path = ?").run(version, bookId, path));
  }

  rename(bookId: string, from: string, to: string): void {
    if (from === to) return;
    write(() => transaction(this.#db, () => {
      this.remove(bookId, to);   // left by a page that is long gone
      this.#db.prepare("UPDATE note_links SET page = ? WHERE book_id = ? AND page = ?").run(to, bookId, from);
    }));
  }

  remove(bookId: string, page: string): void {
    write(() => this.#db.prepare("DELETE FROM note_links WHERE book_id = ? AND page = ?").run(bookId, page));
  }
}

const write = (work: () => unknown): void => { saving(work, "再试一次"); };
