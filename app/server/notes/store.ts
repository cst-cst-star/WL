import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { samePlace } from "../adapters/note-folder.ts";
import { saving, transaction } from "../db.ts";
import { WlError } from "../errors.ts";

/** `version` is what the page and its file had in common when they were last alike. */
const Link = z.object({ page: z.string(), path: z.string(), version: z.string() });
export type Link = z.infer<typeof Link>;

/** Changes a file, and tells how to take that back in case the database cannot be written after all. */
export type Work = () => () => void;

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

  /** `work` changes the page to match. */
  set(bookId: string, { page, path, version }: Link, work?: Work): void {
    this.#together(() => this.#db.prepare(`INSERT INTO note_links (book_id, page, path, version, linked_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (book_id, page) DO UPDATE SET path = excluded.path, version = excluded.version, linked_at = excluded.linked_at`)
      .run(bookId, page, path, version, new Date().toISOString()), work);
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
      if (held.bookId === bookId && (held.page === page || (path !== null && samePlace(held.path, path)))) {
        throw new WlError("logic", "folder_writing", "正在写入笔记文件夹，等一下再试。", { retryable: true });
      }
    }
  }

  /** `work` renames the page itself. */
  rename(bookId: string, from: string, to: string, work: Work): void {
    this.mustBeFree(bookId, from, null);
    this.#together(() => {
      if (from === to) return;
      this.#delete(bookId, to);   // left by a page that is long gone
      this.#db.prepare("UPDATE note_links SET page = ? WHERE book_id = ? AND page = ?").run(to, bookId, from);
    }, work);
  }

  /** `work` removes the page itself, or makes a new one of this name. */
  remove(bookId: string, page: string, work: Work): void {
    this.mustBeFree(bookId, page, null);
    this.#together(() => { this.#delete(bookId, page); }, work);
  }

  /** The link and the page change together, or neither does. */
  #together(change: () => unknown, work?: Work): void {
    let undo: (() => void) | undefined;
    try {
      transaction(this.#db, () => {
        saving(change, ADVICE);
        undo = work?.();
      });
    } catch (error) {
      undo?.();
      throw error;
    }
  }

  #delete(bookId: string, page: string): void { this.#db.prepare("DELETE FROM note_links WHERE book_id = ? AND page = ?").run(bookId, page); }
}

const ADVICE = "再试一次";
