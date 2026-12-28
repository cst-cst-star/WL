import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { samePage } from "../../shared/notes.ts";
import { saving, transaction } from "../db.ts";
import { WlError } from "../errors.ts";

/** `version` is what the page and its file had in common when they were last alike. */
const Link = z.object({ page: z.string(), path: z.string(), version: z.string() });
export type Link = z.infer<typeof Link>;

const FOLDER = "note_folder";

/** Which file of the learner's notes folder a page belongs to. */
export class NoteLinks {
  readonly #db: DatabaseSync;
  /** Pages that are being written to the folder right now. */
  readonly #held = new Set<{ bookId: string; page: string; path: string }>();

  constructor(db: DatabaseSync) { this.#db = db; }

  folder(): string | null {
    return z.string().nullable().parse(this.#db.prepare("SELECT value FROM settings WHERE key = ?").get(FOLDER)?.value ?? null);
  }

  setFolder(folder: string | null): void {
    saving(() => folder === null ? this.#db.prepare("DELETE FROM settings WHERE key = ?").run(FOLDER)
      : this.#db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(FOLDER, folder), ADVICE);
  }

  /** The newest first. */
  of(bookId: string): Link[] {
    return z.array(Link).parse(this.#db.prepare("SELECT page, path, version FROM note_links WHERE book_id = ? ORDER BY linked_at DESC, page").all(bookId).map((row) => ({ ...row })));
  }

  set(bookId: string, { page, path, version }: Link): void {
    saving(() => this.#db.prepare(`INSERT INTO note_links (book_id, page, path, version, linked_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (book_id, page) DO UPDATE SET path = excluded.path, version = excluded.version, linked_at = excluded.linked_at`)
      .run(bookId, page, path, version, new Date().toISOString()), ADVICE);
  }

  /** Keeps the page and the place as they are while `work` writes the file, which may take a while. */
  async hold(bookId: string, page: string, path: string, work: () => Promise<void>): Promise<void> {
    this.mustBeFree(bookId, page, path);
    const held = { bookId, page, path };
    this.#held.add(held);
    try {
      await work();
    } finally {
      this.#held.delete(held);
    }
  }

  mustBeFree(bookId: string, page: string | null, path: string | null): void {
    for (const held of this.#held) {
      if (held.bookId === bookId && (held.page === page || (path !== null && samePage(held.path, path)))) {
        throw new WlError("logic", "folder_writing", "正在写入笔记文件夹，等一下再试。", { retryable: true });
      }
    }
  }

  /** `move` renames the page itself. The link changes only when it succeeds. */
  rename(bookId: string, from: string, to: string, move: () => void): void {
    this.mustBeFree(bookId, from, null);
    transaction(this.#db, () => {
      if (from !== to) saving(() => {
        this.#delete(bookId, to);   // left by a page that is long gone
        this.#db.prepare("UPDATE note_links SET page = ? WHERE book_id = ? AND page = ?").run(to, bookId, from);
      }, ADVICE);
      move();
    });
  }

  /** `work` removes the page itself. The link goes only when it succeeds. */
  remove(bookId: string, page: string, work: () => void): void {
    this.mustBeFree(bookId, page, null);
    transaction(this.#db, () => {
      saving(() => { this.#delete(bookId, page); }, ADVICE);
      work();
    });
  }

  #delete(bookId: string, page: string): void { this.#db.prepare("DELETE FROM note_links WHERE book_id = ? AND page = ?").run(bookId, page); }
}

const ADVICE = "再试一次";
