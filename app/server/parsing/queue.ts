import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { Block, PageStatus, type Book, type ParsedBlock, type ParseProgress } from "../../shared/contracts.ts";
import { transaction } from "../db.ts";
import { WlError } from "../errors.ts";
import type { LibraryStore } from "../library/store.ts";
import type { Log } from "../log.ts";

/** Parses pages `first`..`last` of a book. Rejects when any of them could not be parsed. */
export type PageParser = (book: Book, first: number, last: number, signal: AbortSignal) => Promise<ParsedBlock[]>;

const BATCH_PAGES = 10;

type Batch = { book: Book; first: number; last: number };
type Deps = { db: DatabaseSync; library: LibraryStore; parser: PageParser; log: Log };

/**
 * Parses every imported book in the background, one batch at a time. Page status lives in the database, and a batch is
 * stored in one transaction, so closing WL loses at most the batch that was running.
 */
export class ParseQueue {
  readonly #db: DatabaseSync;
  readonly #library: LibraryStore;
  readonly #parser: PageParser;
  readonly #log: Log;
  readonly #problems = new Map<string, string>();
  #wanted: { bookId: string; first: number; last: number } | null = null;
  #running: Batch | null = null;
  #abort = new AbortController();
  #loop: Promise<void> | null = null;
  #started = false;

  constructor({ db, library, parser, log }: Deps) {
    this.#db = db;
    this.#library = library;
    this.#parser = parser;
    this.#log = log;
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#abort = new AbortController();
    this.#db.exec("UPDATE pages SET status = 'pending' WHERE status = 'running'");
    this.wake();
  }

  async stop(): Promise<void> {
    this.#started = false;
    this.#abort.abort();
    await this.#loop;
  }

  /** Looks for work again, e.g. after a book was imported. */
  wake(): void {
    if (!this.#started || this.#loop) return;
    this.#loop = this.#work().finally(() => { this.#loop = null; });
  }

  /** Parses this section before anything else, once the running batch is done. */
  prioritize(sectionId: string): void {
    const section = this.#library.getSection(sectionId);
    this.#wanted = { bookId: section.bookId, first: section.startPage, last: section.endPage };
    this.wake();
  }

  retry(bookId: string, page: number): void {
    if (page < 1 || page > this.#library.getBook(bookId).pageCount) {
      throw new WlError("data", "page_missing", "没有这一页。");
    }
    this.#db.prepare("UPDATE pages SET status = 'pending', error = NULL WHERE book_id = ? AND page = ? AND status = 'failed'").run(bookId, page);
    this.#problems.delete(bookId);
    this.#wanted = { bookId, first: page, last: page };
    this.wake();
  }

  /** Continues a book that was paused by a problem, including the pages that failed before. */
  resume(bookId: string): void {
    this.#library.getBook(bookId);
    this.#db.prepare("UPDATE pages SET status = 'pending', error = NULL WHERE book_id = ? AND status = 'failed'").run(bookId);
    // Pages can be left as running when the disk was too full to save even their status.
    if (this.#running?.book.id !== bookId) this.#db.prepare("UPDATE pages SET status = 'pending' WHERE book_id = ? AND status = 'running'").run(bookId);
    this.#problems.delete(bookId);
    this.wake();
  }

  progress(bookId: string): ParseProgress {
    this.#library.getBook(bookId);
    const pages = this.#db.prepare("SELECT status FROM pages WHERE book_id = ? ORDER BY page").all(bookId)
      .map((row) => PageStatus.parse(row.status));
    const failure = this.#db.prepare("SELECT error FROM pages WHERE book_id = ? AND status = 'failed' ORDER BY page LIMIT 1").get(bookId);
    const count = (status: PageStatus) => pages.filter((page) => page === status).length;
    return {
      done: count("done"), failed: count("failed"), total: pages.length, pages,
      running: this.#running?.book.id === bookId, problem: this.#problems.get(bookId) ?? null,
      failure: typeof failure?.error === "string" ? failure.error : null,
    };
  }

  blocks(bookId: string, first: number, last: number): Block[] {
    this.#library.getBook(bookId);
    return this.#db.prepare(`SELECT id, book_id AS bookId, page, ord AS "order", type, bbox, text, parser FROM blocks
      WHERE book_id = ? AND page BETWEEN ? AND ? ORDER BY page, ord`).all(bookId, first, last)
      .map((row) => Block.parse({ ...row, bbox: JSON.parse(String(row.bbox)) as unknown }));
  }

  async #work(): Promise<void> {
    const { signal } = this.#abort;
    for (let batch = this.#next(); batch && !signal.aborted; batch = this.#next()) {
      this.#running = batch;
      try {
        await this.#run(batch, signal);
      } catch (error) {
        // Only the database can fail here. Pausing the book keeps a broken disk from causing an endless loop.
        this.#problems.set(batch.book.id, storeError(error).message);
        this.#log("parse_store_failed", { book: batch.book.id });
      } finally {
        this.#running = null;
      }
    }
  }

  #next(): Batch | null {
    const wanted = this.#wanted;
    if (wanted) {
      const batch = this.#firstPending(this.#library.getBook(wanted.bookId), wanted.first, wanted.last);
      if (batch) return batch;
      this.#wanted = null;
    }
    const books = this.#library.listBooks();
    // The book being read comes before the others.
    if (wanted) books.sort((a, b) => Number(b.id === wanted.bookId) - Number(a.id === wanted.bookId));
    for (const book of books) {
      const batch = this.#firstPending(book, 1, book.pageCount);
      if (batch) return batch;
    }
    return null;
  }

  /** Up to ten neighbouring unparsed pages, the first of them between `from` and `to`. */
  #firstPending(book: Book, from: number, to: number): Batch | null {
    if (this.#problems.has(book.id)) return null;
    const pending = this.#db.prepare("SELECT page FROM pages WHERE book_id = ? AND page >= ? AND status = 'pending' ORDER BY page LIMIT ?")
      .all(book.id, from, BATCH_PAGES).map((row) => Number(row.page));
    const first = pending[0];
    if (first === undefined || first > to) return null;
    const last = first + pending.findLastIndex((page, i) => page === first + i);
    return { book, first, last };
  }

  async #run(batch: Batch, signal: AbortSignal): Promise<void> {
    const { book, first, last } = batch;
    const started = Date.now();
    this.#mark(batch, "running");
    const error = await this.#attempt(batch, signal);
    if (error === null) {
      this.#log("parse_done", { book: book.id, first, last, ms: Date.now() - started });
      return;
    }
    if (this.#stops(batch, error, signal)) return;

    let failed = 0;
    for (let page = first; page <= last; page++) {
      const retryError = await this.#attempt({ book, first: page, last: page }, signal);
      if (retryError === null) continue;
      if (this.#stops({ book, first: page, last }, retryError, signal)) return;
      this.#db.prepare("UPDATE pages SET status = 'failed', error = ? WHERE book_id = ? AND page = ?").run(messageOf(retryError), book.id, page);
      failed++;
    }
    this.#log("parse_retried", { book: book.id, first, last, failed, code: codeOf(error), ms: Date.now() - started });
    if (last > first && failed === last - first + 1) {
      this.#problems.set(book.id, `第 ${first}–${last} 页全部解析失败，已暂停。${messageOf(error)}`);
    }
  }

  /** null on success. */
  async #attempt({ book, first, last }: Batch, signal: AbortSignal): Promise<Error | null> {
    try {
      const blocks = await this.#parser(book, first, last, signal);
      this.#store(book, first, last, blocks);
      return null;
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  /** WL is closing, or something only the user can fix: leave these pages unparsed and stop trying. */
  #stops(rest: Batch, error: Error, signal: AbortSignal): boolean {
    const needsUser = error instanceof WlError && error.category === "resource" && !error.retryable;
    if (!signal.aborted && !needsUser) return false;
    this.#mark(rest, "pending");
    if (needsUser && !signal.aborted) {
      this.#problems.set(rest.book.id, error.message);
      this.#log("parse_paused", { book: rest.book.id, code: error.code });
    }
    return true;
  }

  #mark({ book, first, last }: Batch, status: PageStatus): void {
    this.#db.prepare("UPDATE pages SET status = ? WHERE book_id = ? AND page BETWEEN ? AND ?").run(status, book.id, first, last);
  }

  #store(book: Book, first: number, last: number, blocks: ParsedBlock[]): void {
    checkBlocks(blocks, first, last);
    const save = () => transaction(this.#db, () => {
      this.#db.prepare("DELETE FROM blocks WHERE book_id = ? AND page BETWEEN ? AND ?").run(book.id, first, last);
      const insert = this.#db.prepare("INSERT INTO blocks VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const b of blocks) insert.run(randomUUID(), book.id, b.page, b.order, b.type, JSON.stringify(b.bbox), b.text, b.parser);
      this.#mark({ book, first, last }, "done");
    });
    try {
      save();
    } catch (error) {
      throw storeError(error);
    }
  }
}

/** Nothing from a parser is stored before it has been checked: a bad row would make the whole page unreadable. */
function checkBlocks(blocks: ParsedBlock[], first: number, last: number): void {
  const places = new Set(blocks.map((block) => `${block.page}/${block.order}`));
  const valid = z.array(Block.omit({ id: true, bookId: true })).safeParse(blocks).success
    && places.size === blocks.length && blocks.every((block) => block.page >= first && block.page <= last);
  if (!valid) throw new WlError("model", "parser_output", "解析结果的内容不完整或位置不对。");
}

/** The parsing went well, so parsing again would not help: the user has to make room or free the database. */
const storeError = (cause: unknown) =>
  new WlError("resource", "store_failed", "解析结果保存不了，请检查磁盘空间，再点“继续解析”。", { cause });

const messageOf = (error: unknown) => error instanceof WlError ? error.message : "程序内部错误。";
const codeOf = (error: Error) => error instanceof WlError ? error.code : error.name;
