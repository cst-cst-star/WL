import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import type { ParsedBlock } from "../shared/contracts.ts";
import { openDb } from "../server/db.ts";
import { WlError } from "../server/errors.ts";
import { LibraryStore } from "../server/library/store.ts";
import { silentLog } from "../server/log.ts";
import { ParseQueue, type PageParser } from "../server/parsing/queue.ts";
import { makePdf } from "./fixtures/make-pdf.ts";
import { tempDir, writeFile } from "./fixtures/temp.ts";

const block = (page: number, text = `p${page}`): ParsedBlock =>
  ({ page, order: 0, type: "text", bbox: [0, 0, 1, 0.1], text, parser: "fake" });
const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => first + i);
const parsed = (first: number, last: number) => range(first, last).map((page) => block(page));

/** `behaviour` decides each call; every call is recorded as "first-last". */
async function setup(pageCount: number, behaviour: PageParser = (_b, first, last) => Promise.resolve(parsed(first, last))) {
  const dir = tempDir();
  const db = openDb(path.join(dir, "wl.db"));
  const library = new LibraryStore(db);
  let copies = 0;
  const addBook = (pages: number) => library.importBook(writeFile(dir, `${++copies}.pdf`,
    makePdf(Array.from({ length: pages }, () => ({ lines: [`book ${copies}`] })))));
  const book = await addBook(pageCount);
  const calls: string[] = [];
  let active = 0;
  let mostActive = 0;
  const parser: PageParser = async (b, first, last, signal) => {
    calls.push(`${first}-${last}`);
    mostActive = Math.max(mostActive, ++active);
    try {
      return await behaviour(b, first, last, signal);
    } finally {
      active--;
    }
  };
  const makeQueue = () => {
    const queue = new ParseQueue({ db, library, parser, log: silentLog });
    onTestFinished(() => queue.stop());
    return queue;
  };
  onTestFinished(() => db.close());   // runs after the queues above it have stopped
  const queue = makeQueue();
  const idle = (q = queue, id = book.id) => vi.waitFor(() => {
    const p = q.progress(id);
    if (p.running || (!p.problem && p.pages.includes("pending"))) throw new Error("still parsing");
  });
  return { db, library, book, addBook, queue, makeQueue, calls, idle, mostActive: () => mostActive };
}

/** A parser call that waits until the test lets it go. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open: () => open(), opened };
}

test("a book is parsed ten pages at a time, one batch at a time", async () => {
  const { queue, book, calls, idle, mostActive } = await setup(25);
  queue.start();
  await idle();
  expect(calls).toEqual(["1-10", "11-20", "21-25"]);
  expect(mostActive()).toBe(1);
  expect(queue.progress(book.id)).toMatchObject({ done: 25, failed: 0, total: 25, running: false, problem: null });
  const blocks = queue.blocks(book.id, 9, 12);
  expect(blocks.map((b) => [b.page, b.text])).toEqual([[9, "p9"], [10, "p10"], [11, "p11"], [12, "p12"]]);
  expect(new Set(blocks.map((b) => b.id)).size).toBe(4);
  expect(blocks[0]).toMatchObject({ bookId: book.id, bbox: [0, 0, 1, 0.1], order: 0 });
});

test("after prioritize, the next batch starts at that section's first unparsed page", async () => {
  const first = gate();
  const { queue, library, book, calls, idle } = await setup(40, async (_b, from, to) => {
    if (from === 1) await first.opened;
    return parsed(from, to);
  });
  const [section] = library.replaceManualSections(book.id, [], [{ title: "后面", startPage: 28, endPage: 31 }]);
  queue.start();
  await vi.waitFor(() => expect(calls).toEqual(["1-10"]));
  queue.prioritize(section!.id);
  first.open();
  await idle();
  expect(calls).toEqual(["1-10", "28-37", "11-20", "21-27", "38-40"]);
});

test("a batch that cannot be stored leaves no block behind", async () => {
  const { queue, book, idle } = await setup(2, (_b, first, last) =>
    Promise.resolve([...parsed(first, last), block(first)]));   // a repeated position breaks the unique rule
  queue.start();
  await idle();
  expect(queue.blocks(book.id, 1, 2)).toEqual([]);
  expect(queue.progress(book.id).pages).toEqual(["failed", "failed"]);
});

test("blocks for a page that was not asked for are refused", async () => {
  const { queue, book, idle } = await setup(1, () => Promise.resolve([block(1), block(2)]));
  queue.start();
  await idle();
  expect(queue.progress(book.id).pages).toEqual(["failed"]);
});

test("stopping mid-batch and starting again parses only what was not finished", async () => {
  const { queue, makeQueue, book, calls, idle } = await setup(12, (_b, first, last, signal) => first === 11 && calls.length === 2
    ? new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("killed"))))
    : Promise.resolve(parsed(first, last)));
  queue.start();
  await vi.waitFor(() => expect(calls).toEqual(["1-10", "11-12"]));
  await queue.stop();
  expect(queue.progress(book.id)).toMatchObject({ done: 10, failed: 0, running: false });
  const again = makeQueue();
  again.start();
  await idle(again);
  expect(calls).toEqual(["1-10", "11-12", "11-12"]);
  expect(again.progress(book.id).done).toBe(12);
});

test("pages left as running by a crash are parsed again", async () => {
  const { db, queue, book, calls, idle } = await setup(3);
  db.prepare("UPDATE pages SET status = 'running' WHERE page = 2").run();
  db.prepare("UPDATE pages SET status = 'done' WHERE page <> 2").run();
  queue.start();
  await idle();
  expect(calls).toEqual(["2-2"]);
  expect(queue.progress(book.id).done).toBe(3);
});

test("a failed batch is retried page by page; bad pages are marked and the rest goes on", async () => {
  const { queue, book, calls, idle } = await setup(13, (_b, first, last) => first <= 2 && 2 <= last
    ? Promise.reject(new WlError("model", "mineru_failed", "坏页"))
    : Promise.resolve(parsed(first, last)));
  queue.start();
  await idle();
  expect(calls).toEqual(["1-10", ...range(1, 10).map((n) => `${n}-${n}`), "11-13"]);
  expect(queue.progress(book.id)).toMatchObject({ done: 12, failed: 1, problem: null });
  expect(queue.progress(book.id).pages[1]).toBe("failed");
});

test("retry parses a failed page again", async () => {
  let broken = true;
  const { queue, book, idle } = await setup(2, (_b, first, last) => broken && last === 2
    ? Promise.reject(new Error("boom")) : Promise.resolve(parsed(first, last)));
  queue.start();
  await idle();
  expect(queue.progress(book.id).pages).toEqual(["done", "failed"]);
  broken = false;
  queue.retry(book.id, 2);
  await idle();
  expect(queue.progress(book.id).pages).toEqual(["done", "done"]);
  expect(() => queue.retry(book.id, 3)).toThrow(expect.objectContaining({ code: "page_missing" }));
});

test("a missing program pauses this book with an explanation, and resume tries again", async () => {
  let installed = false;
  const { queue, addBook, book, calls, idle } = await setup(12, (b, first, last) => installed || b.pageCount === 3
    ? Promise.resolve(parsed(first, last)) : Promise.reject(new WlError("resource", "mineru_missing", "没有找到 MinerU")));
  const other = await addBook(3);
  queue.start();
  await idle();
  await idle(queue, other.id);
  expect(queue.progress(book.id)).toMatchObject({ done: 0, failed: 0, running: false, problem: "没有找到 MinerU" });
  expect(new Set(queue.progress(book.id).pages)).toEqual(new Set(["pending"]));
  expect(queue.progress(other.id)).toMatchObject({ done: 3, problem: null });
  expect(calls).toEqual(["1-10", "1-3"]);
  installed = true;
  queue.resume(book.id);
  await idle();
  expect(queue.progress(book.id)).toMatchObject({ done: 12, problem: null });
});

test("running out of time or GPU memory is retried in smaller parts, not a pause", async () => {
  const { queue, book, idle } = await setup(4, (_b, first, last) => last > first
    ? Promise.reject(new WlError("resource", "mineru_timeout", "超时", { retryable: true })) : Promise.resolve(parsed(first, last)));
  queue.start();
  await idle();
  expect(queue.progress(book.id)).toMatchObject({ done: 4, problem: null });
});

test("when a whole batch fails twice, the book pauses instead of failing every page", async () => {
  const { queue, book, calls, idle } = await setup(30, () => Promise.reject(new WlError("model", "mineru_failed", "模型没有下载")));
  queue.start();
  await idle();
  expect(calls).toHaveLength(11);
  expect(queue.progress(book.id)).toMatchObject({ failed: 10, done: 0 });
  expect(queue.progress(book.id).problem).toMatch(/模型没有下载/);
});

test("a book imported while the queue is idle is picked up by wake", async () => {
  const { queue, addBook, idle } = await setup(1);
  queue.start();
  await idle();
  const later = await addBook(2);
  queue.wake();
  await idle(queue, later.id);
  expect(queue.progress(later.id).done).toBe(2);
});

test("when the database cannot store a result, the book pauses without parsing again", async () => {
  const { db, queue, book, calls, idle } = await setup(12);
  db.exec("CREATE TRIGGER full BEFORE INSERT ON blocks BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  queue.start();
  await idle();
  expect(calls).toEqual(["1-10"]);
  expect(queue.progress(book.id)).toMatchObject({ done: 0, failed: 0 });
  expect(queue.progress(book.id).problem).toMatch(/保存/);
  expect(new Set(queue.progress(book.id).pages)).toEqual(new Set(["pending"]));
  db.exec("DROP TRIGGER full");
  queue.resume(book.id);
  await idle();
  expect(queue.progress(book.id).done).toBe(12);
});

test("resume also frees pages left as running when even their status could not be saved", async () => {
  const { db, queue, book, idle } = await setup(2);
  queue.start();
  await idle();
  db.exec("UPDATE pages SET status = 'running'");
  queue.resume(book.id);
  await idle();
  expect(queue.progress(book.id).done).toBe(2);
});

test("the reason a page failed is kept, also for a book of one page", async () => {
  let broken = true;
  const { queue, book, idle } = await setup(1, (_b, first, last) => broken
    ? Promise.reject(new WlError("model", "mineru_failed", "模型出错")) : Promise.resolve(parsed(first, last)));
  queue.start();
  await idle();
  expect(queue.progress(book.id)).toMatchObject({ failed: 1, failure: "模型出错" });
  broken = false;
  queue.retry(book.id, 1);
  await idle();
  expect(queue.progress(book.id)).toMatchObject({ done: 1, failure: null });
});

test.each([["a negative order", { order: -1 }], ["a position off the page", { bbox: [0, 0, 2, 1] }], ["a half page", { page: 1.5 }]])(
  "a block with %s is refused before it is stored", async (_name, bad) => {
    const { queue, book, idle } = await setup(2, () => Promise.resolve([{ ...block(1), ...bad } as ParsedBlock]));
    queue.start();
    await idle();
    expect(queue.progress(book.id).failed).toBe(2);
    expect(queue.blocks(book.id, 1, 2)).toEqual([]);
  });
