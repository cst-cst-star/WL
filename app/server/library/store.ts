import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import { Book, Section, type ManualSection } from "../../shared/contracts.ts";
import { inspectPdf } from "../adapters/pdf.ts";
import { transaction } from "../db.ts";
import { WlError } from "../errors.ts";
import { checkManualSections, sectionsFromOutline } from "./sections.ts";

const BOOK = "id, title, path, sha256, page_count AS pageCount, kind";
const SECTION = `id, book_id AS bookId, title, level, ord AS "order", start_page AS startPage, end_page AS endPage, source`;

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
      this.#db.prepare("UPDATE books SET path = ? WHERE sha256 = ?").run(file, sha256);
      return this.getBook(String(known.id));
    }

    const { pageCount, kind, outline } = await inspectPdf(file);
    return transaction(this.#db, () => {
      // Another import of the same file may have finished while this one was being read.
      const existing = this.#db.prepare("SELECT id FROM books WHERE sha256 = ?").get(sha256);
      if (existing) return this.getBook(String(existing.id));
      const id = randomUUID();
      this.#db.prepare("INSERT INTO books VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, path.basename(file, path.extname(file)), file, sha256, pageCount, kind, new Date().toISOString());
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

  /** `items` is the whole new list: a manual section left out of it is removed. */
  replaceManualSections(bookId: string, items: ManualSection[]): Section[] {
    const checked = checkManualSections(items, this.getBook(bookId).pageCount);
    return transaction(this.#db, () => {
      const old = new Set(this.listSections(bookId).filter((s) => s.source === "manual").map((s) => s.id));
      const update = this.#db.prepare("UPDATE sections SET title = ?, ord = ?, start_page = ?, end_page = ? WHERE id = ?");
      for (const { id, ...section } of checked) {
        if (id === undefined) this.#insert({ ...section, id: randomUUID(), bookId });
        else if (old.delete(id)) update.run(section.title, section.order, section.startPage, section.endPage, id);
        else throw new WlError("data", "bad_section", `“${section.title}”已经不存在，请刷新后再改。`);
      }
      for (const id of old) this.#db.prepare("DELETE FROM sections WHERE id = ?").run(id);
      return this.listSections(bookId).filter((s) => s.source === "manual");
    });
  }

  #insert(s: Section): void {
    this.#db.prepare("INSERT INTO sections VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(s.id, s.bookId, s.title, s.level, s.order, s.startPage, s.endPage, s.source);
  }
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  try {
    await pipeline(fs.createReadStream(file), hash);
  } catch (cause) {
    throw new WlError("data", "file_unreadable", `读不了这个文件：${file}`, { cause });
  }
  return hash.digest("hex");
}
