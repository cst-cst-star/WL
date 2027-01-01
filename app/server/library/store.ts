import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import { Book, Section, type ManualSection } from "../../shared/contracts.ts";
import { inspectPdf } from "../adapters/pdf.ts";
import { saving, transaction } from "../db.ts";
import { WlError } from "../errors.ts";
import { checkManualSections, sectionsFromOutline } from "./sections.ts";

export const BOOK = "id, title, path, sha256, page_count AS pageCount, kind";
const SECTION = `id, book_id AS bookId, title, level, ord AS "order", start_page AS startPage, end_page AS endPage, source`;

const FOREIGN_KEY_VIOLATED = 787;   // SQLITE_CONSTRAINT_FOREIGNKEY

export class LibraryStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  async importBook(rawPath: string): Promise<Book> {
    const file = rawPath.trim().replace(/^"(.*)"$/, "$1");
    if (!path.isAbsolute(file)) throw new WlError("data", "bad_path", "请填写 PDF 的完整路径。");
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat?.isFile()) throw new WlError("data", "file_missing", `找不到这个文件：${file}`);

    const sha256 = await hashFile(file);
    const known = this.#db.prepare("SELECT id FROM books WHERE sha256 = ?").get(sha256);
    if (known) {
      this.#db.prepare("UPDATE books SET path = ?, stamp = ? WHERE sha256 = ?").run(file, stampOf(stat), sha256);
      return this.getBook(String(known.id));
    }

    // Another book read from this path has lost its file to this one.
    this.#db.prepare("UPDATE books SET stamp = NULL WHERE path = ?").run(file);
    const { pageCount, kind, outline } = await inspectPdf(file);
    return transaction(this.#db, () => {
      // Another import of the same file may have finished while this one was being read.
      const existing = this.#db.prepare("SELECT id FROM books WHERE sha256 = ?").get(sha256);
      if (existing) return this.getBook(String(existing.id));
      const id = randomUUID();
      this.#db.prepare("INSERT INTO books (id, title, path, sha256, page_count, kind, added_at, stamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, path.basename(file, path.extname(file)), file, sha256, pageCount, kind, new Date().toISOString(), stampOf(stat));
      const addPage = this.#db.prepare("INSERT INTO pages (book_id, page) VALUES (?, ?)");
      for (let page = 1; page <= pageCount; page++) addPage.run(id, page);
      for (const section of sectionsFromOutline(outline, pageCount)) this.#insert({ ...section, id: randomUUID(), bookId: id });
      return this.getBook(id);
    });
  }

  listBooks(): Book[] {
    return Book.array().parse(this.#db.prepare(`SELECT ${BOOK} FROM books ORDER BY added_at, id`).all());
  }

  getBook(id: string): Book {
    const row = this.#db.prepare(`SELECT ${BOOK} FROM books WHERE id = ?`).get(id);
    if (!row) throw new WlError("data", "book_missing", "找不到这本书。");
    return Book.parse(row);
  }

  /**
   * The path to read a book from. Its blocks and sections belong to one exact file, so another edition saved under the
   * same name is refused.
   */
  async bookFile(id: string): Promise<string> {
    const { path: file, sha256 } = this.getBook(id);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat?.isFile()) {
      throw new WlError("resource", "book_file_missing", `找不到教材文件：${file}。如果移动过它，请从新位置重新导入一次，进度会保留。`);
    }
    const seen = this.#db.prepare("SELECT stamp FROM books WHERE id = ?").get(id);
    if (seen?.stamp === stampOf(stat)) return file;
    if (await hashFile(file) !== sha256) {
      throw new WlError("resource", "book_file_changed", `这个位置的文件已经换成了另一个版本：${file}。请把原来的文件放回去；要读新版本，请重新导入，它会成为另一本书。`);
    }
    saving(() => this.#db.prepare("UPDATE books SET stamp = ? WHERE id = ?").run(stampOf(stat), id));
    return file;
  }

  /** Sections from bookmarks first, in the book's order, then the user's own. */
  listSections(bookId: string): Section[] {
    this.getBook(bookId);
    return Section.array().parse(
      this.#db.prepare(`SELECT ${SECTION} FROM sections WHERE book_id = ? ORDER BY source = 'manual', ord`).all(bookId));
  }

  getSection(id: string): Section {
    const row = this.#db.prepare(`SELECT ${SECTION} FROM sections WHERE id = ?`).get(id);
    if (!row) throw new WlError("data", "section_missing", "找不到这一节。");
    return Section.parse(row);
  }

  /**
   * `items` is the whole new list: a manual section left out of it is removed. `base` is the list the change was made
   * from; when it is no longer the stored one, the change is refused so it cannot undo another tab's.
   */
  #remove(sectionId: string): void {
    try {
      this.#db.prepare("DELETE FROM sections WHERE id = ?").run(sectionId);
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== FOREIGN_KEY_VIOLATED) throw error;
      throw new WlError("logic", "section_in_use", "这一节已经有对话，不能删除。可以改它的标题和页码。");
    }
  }

  replaceManualSections(bookId: string, base: ManualSection[], items: ManualSection[]): Section[] {
    const checked = checkManualSections(items, this.getBook(bookId).pageCount);
    return transaction(this.#db, () => {
      const stored = this.listSections(bookId).filter((s) => s.source === "manual");
      if (fingerprint(stored) !== fingerprint(base)) {
        throw new WlError("logic", "sections_changed", "目录已经在别处改过，请刷新页面后再改。");
      }
      const old = new Set(stored.map((s) => s.id));
      const update = this.#db.prepare("UPDATE sections SET title = ?, ord = ?, start_page = ?, end_page = ? WHERE id = ?");
      for (const { id, ...section } of checked) {
        if (id === undefined) this.#insert({ ...section, id: randomUUID(), bookId });
        else if (old.delete(id)) update.run(section.title, section.order, section.startPage, section.endPage, id);
        else throw new WlError("data", "bad_section", `“${section.title}”已经不存在，请刷新后再改。`);
      }
      for (const id of old) this.#remove(id);
      return this.listSections(bookId).filter((s) => s.source === "manual");
    });
  }

  #insert(s: Section): void {
    this.#db.prepare("INSERT INTO sections VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(s.id, s.bookId, s.title, s.level, s.order, s.startPage, s.endPage, s.source);
  }
}

/** The change time and file number also differ after a replacement that kept the size and the date. */
const stampOf = (stat: fs.Stats) => [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join("/");

const fingerprint = (sections: ManualSection[]) => JSON.stringify(sections.map((s) => [s.id, s.title, s.startPage, s.endPage]));

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  try {
    await pipeline(fs.createReadStream(file), hash);
  } catch (cause) {
    throw new WlError("data", "file_unreadable", `读不了这个文件：${file}`, { cause });
  }
  return hash.digest("hex");
}
