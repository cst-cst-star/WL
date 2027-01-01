import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { inspectPdf, pageLines } from "../server/adapters/pdf.ts";
import { openDb } from "../server/db.ts";
import { sectionsFromOutline } from "../server/library/sections.ts";
import { LibraryStore } from "../server/library/store.ts";
import { makePdf, type FakePage } from "./fixtures/make-pdf.ts";
import { tempDir, writeFile } from "./fixtures/temp.ts";

const PROSE = { lines: ["Indirect addressing reads memory twice.", "The first read returns the address."] };
const prose = (n: number): FakePage[] => Array.from({ length: n }, () => PROSE);

/** The user's sections as a page would have loaded them. */
const own = (store: LibraryStore, bookId: string) => store.listSections(bookId).filter((s) => s.source === "manual")
  .map(({ id, title, startPage, endPage }) => ({ id, title, startPage, endPage }));

function library(dir = tempDir()) {
  const db = openDb(path.join(dir, "wl.db"));
  onTestFinished(() => { if (db.isOpen) db.close(); });
  return { dir, db, store: new LibraryStore(db) };
}

test("a section ends where the next one of the same or higher level starts", () => {
  const s = sectionsFromOutline([
    { title: "第4章", level: 1, page: 10 }, { title: "4.1", level: 2, page: 10 },
    { title: "4.2", level: 2, page: 14 }, { title: "第5章", level: 1, page: 20 }], 30);
  expect(s.map((x) => [x.title, x.startPage, x.endPage])).toEqual([
    ["第4章", 10, 20], ["4.1", 10, 14], ["4.2", 14, 20], ["第5章", 20, 30]]);
  expect(s.map((x) => x.order)).toEqual([0, 1, 2, 3]);
});

test("bookmarks out of order are sorted by page, and ones outside the book are dropped", () => {
  const s = sectionsFromOutline([
    { title: "B", level: 1, page: 5 }, { title: "A", level: 1, page: 2 },
    { title: "zero", level: 1, page: 0 }, { title: "beyond", level: 1, page: 9 }], 8);
  expect(s.map((x) => [x.title, x.startPage, x.endPage])).toEqual([["A", 2, 5], ["B", 5, 8]]);
});

test("a PDF with text is recognised, with its nested bookmarks and 1-based pages", async () => {
  const file = writeFile(tempDir(), "a.pdf", makePdf(prose(3), [
    { title: "第1章", page: 1, children: [{ title: "1.1 概念", page: 2 }] }, { title: "第2章", page: 3 }]));
  expect(await inspectPdf(file)).toEqual({
    pageCount: 3, kind: "text",
    outline: [{ title: "第1章", level: 1, page: 1 }, { title: "1.1 概念", level: 2, page: 2 }, { title: "第2章", level: 1, page: 3 }],
  });
});

test("a bookmark pointing nowhere is dropped without losing the others", async () => {
  const file = writeFile(tempDir(), "a.pdf", makePdf(prose(2), [{ title: "broken", page: 77 }, { title: "ok", page: 2 }]));
  expect((await inspectPdf(file)).outline).toEqual([{ title: "ok", level: 1, page: 2 }]);
});

test("a PDF of images is recognised as scanned", async () => {
  const file = writeFile(tempDir(), "a.pdf", makePdf([{ image: true }, { image: true }, PROSE]));
  expect(await inspectPdf(file)).toMatchObject({ pageCount: 3, kind: "scanned", outline: [] });
});

test("lines come back in reading order with positions between 0 and 1", async () => {
  const file = writeFile(tempDir(), "a.pdf", makePdf([{ image: true }, PROSE]));
  const [page] = await pageLines(file, 2, 2);
  expect(page!.map((line) => line.text)).toEqual(PROSE.lines);
  const [x0, y0, x1, y1] = page![0]!.bbox;
  expect(x0).toBeCloseTo(60 / 600, 3);
  expect(y0).toBeLessThan(100 / 800);   // the baseline is 100 pt from the top of an 800 pt page
  expect(y1).toBeGreaterThan(100 / 800);
  expect(y1 - y0).toBeCloseTo(12 / 800, 3);
  expect(x1).toBeGreaterThan(0.3);
});

test("importing stores the book and its sections; the folder may have Chinese and spaces in its name", async () => {
  const { dir, store } = library();
  const file = writeFile(dir, "计算机 组成.pdf", makePdf(prose(3), [{ title: "第1章", page: 1 }, { title: "第2章", page: 3 }]));
  const book = await store.importBook(file);
  expect(book).toMatchObject({ title: "计算机 组成", path: file, pageCount: 3, kind: "text" });
  expect(store.listBooks()).toEqual([book]);
  expect(store.getBook(book.id)).toEqual(book);
  const sections = store.listSections(book.id);
  expect(sections.map((s) => [s.title, s.startPage, s.endPage, s.source])).toEqual([["第1章", 1, 3, "outline"], ["第2章", 3, 3, "outline"]]);
  expect(store.getSection(sections[1]!.id)).toEqual(sections[1]);
});

test("the same file imported again, or from a new place, is the same book", async () => {
  const { dir, store } = library();
  const bytes = makePdf(prose(1));
  const first = await store.importBook(writeFile(dir, "a.pdf", bytes));
  const moved = writeFile(dir, "moved.pdf", bytes);
  const second = await store.importBook(moved);
  expect(second.id).toBe(first.id);
  expect(second.path).toBe(moved);
  expect(store.listBooks()).toHaveLength(1);
});

test("a path pasted from Windows Explorer may have quotes around it", async () => {
  const { dir, store } = library();
  const file = writeFile(dir, "a.pdf", makePdf(prose(1)));
  expect((await store.importBook(` "${file}" `)).path).toBe(file);
});

test.each([
  ["a relative path", () => "a.pdf", "bad_path"],
  ["a missing file", (dir: string) => path.join(dir, "no.pdf"), "file_missing"],
  ["a folder", (dir: string) => dir, "file_missing"],
  ["a file that is not a PDF", (dir: string) => writeFile(dir, "a.pdf", "hello"), "not_pdf"],
  ["a damaged PDF", (dir: string) => writeFile(dir, "a.pdf", "%PDF-1.7\njunk"), "pdf_unreadable"],
])("%s is refused and nothing is stored", async (_name, make, code) => {
  const { dir, store } = library();
  await expect(store.importBook(make(dir))).rejects.toMatchObject({ code });
  expect(store.listBooks()).toEqual([]);
});

test("manual sections replace the earlier manual ones and keep their ids when given", async () => {
  const { dir, store } = library();
  const book = await store.importBook(writeFile(dir, "a.pdf", makePdf(prose(5))));
  const [one, two] = store.replaceManualSections(book.id, [], [
    { title: "第二讲", startPage: 3, endPage: 5 }, { title: "第一讲", startPage: 1, endPage: 3 }]);
  expect([one!.title, two!.title]).toEqual(["第一讲", "第二讲"]);
  const after = store.replaceManualSections(book.id, own(store, book.id), [{ id: two!.id, title: "第 2 讲", startPage: 3, endPage: 4 }]);
  expect(after).toMatchObject([{ id: two!.id, title: "第 2 讲", endPage: 4, source: "manual" }]);
  expect(store.listSections(book.id)).toEqual(after);
});

test("editing manual sections leaves bookmark sections alone", async () => {
  const { dir, store } = library();
  const book = await store.importBook(writeFile(dir, "a.pdf", makePdf(prose(2), [{ title: "书签", page: 1 }])));
  store.replaceManualSections(book.id, [], [{ title: "手动", startPage: 1, endPage: 1 }]);
  expect(store.listSections(book.id).map((s) => s.title)).toEqual(["书签", "手动"]);
});

test.each([
  ["reversed", { title: "x", startPage: 3, endPage: 2 }],
  ["past the end", { title: "x", startPage: 1, endPage: 6 }],
  ["before the start", { title: "x", startPage: 0, endPage: 2 }],
  ["untitled", { title: "  ", startPage: 1, endPage: 2 }],
  ["with an unknown id", { id: "nope", title: "x", startPage: 1, endPage: 2 }],
])("a manual section that is %s is refused and the old ones stay", async (_name, bad) => {
  const { dir, store } = library();
  const book = await store.importBook(writeFile(dir, "a.pdf", makePdf(prose(5))));
  const before = store.replaceManualSections(book.id, [], [{ title: "旧", startPage: 1, endPage: 2 }]);
  expect(() => store.replaceManualSections(book.id, own(store, book.id), [{ title: "新", startPage: 1, endPage: 1 }, bad]))
    .toThrow(expect.objectContaining({ code: "bad_section" }));
  expect(store.listSections(book.id)).toEqual(before);
});

test("unknown books and sections are reported, not returned as empty", () => {
  const { store } = library();
  expect(() => store.getBook("x")).toThrow(expect.objectContaining({ code: "book_missing" }));
  expect(() => store.listSections("x")).toThrow(expect.objectContaining({ code: "book_missing" }));
  expect(() => store.getSection("x")).toThrow(expect.objectContaining({ code: "section_missing" }));
});

test("the database reopens with its content, and one from a newer WL is refused", async () => {
  const { dir, db, store } = library();
  const book = await store.importBook(writeFile(dir, "a.pdf", makePdf(prose(1))));
  db.close();
  const again = openDb(path.join(dir, "wl.db"));
  expect(new LibraryStore(again).listBooks()).toEqual([book]);
  again.exec("PRAGMA user_version = 999");
  again.close();
  expect(() => openDb(path.join(dir, "wl.db"))).toThrow(expect.objectContaining({ code: "db_too_new" }));
  expect(fs.existsSync(path.join(dir, "wl.db"))).toBe(true);
});

test("a change based on an old list is refused instead of deleting what another tab added", async () => {
  const { dir, store } = library();
  const book = await store.importBook(writeFile(dir, "a.pdf", makePdf(prose(5))));
  store.replaceManualSections(book.id, [], [{ title: "一", startPage: 1, endPage: 2 }]);
  const seen = own(store, book.id);
  store.replaceManualSections(book.id, seen, [...seen, { title: "二", startPage: 3, endPage: 4 }]);
  const now = store.listSections(book.id);
  expect(() => store.replaceManualSections(book.id, seen, [{ ...seen[0]!, title: "改" }])).toThrow(expect.objectContaining({ code: "sections_changed" }));
  expect(store.listSections(book.id)).toEqual(now);
});

test("a book is not read from a file that was replaced by another edition", async () => {
  const { dir, store } = library();
  const file = writeFile(dir, "a.pdf", makePdf(prose(1)));
  const old = await store.importBook(file);
  expect(await store.bookFile(old.id)).toBe(file);
  writeFile(dir, "a.pdf", makePdf(prose(2)));
  await expect(store.bookFile(old.id)).rejects.toMatchObject({ category: "resource", code: "book_file_changed", retryable: false });
  const revised = await store.importBook(file);
  expect(revised.id).not.toBe(old.id);
  expect(await store.bookFile(revised.id)).toBe(file);
  await expect(store.bookFile(old.id)).rejects.toMatchObject({ code: "book_file_changed" });
  fs.rmSync(file);
  await expect(store.bookFile(old.id)).rejects.toMatchObject({ category: "resource", code: "book_file_missing" });
});

test("a file that was only touched, not changed, is still the book", async () => {
  const { dir, store } = library();
  const file = writeFile(dir, "a.pdf", makePdf(prose(1)));
  const book = await store.importBook(file);
  fs.utimesSync(file, new Date(0), new Date(0));
  expect(await store.bookFile(book.id)).toBe(file);
});

/** Undoes version 5 and all that follow. */
const WITHOUT_TALKS = "ALTER TABLE books DROP COLUMN folder_id; DROP TABLE folders; DROP INDEX asked_order; DROP TABLE note_links; DROP TABLE settings; ALTER TABLE books DROP COLUMN setting; ALTER TABLE books DROP COLUMN web_search; DROP TABLE messages; DROP TABLE threads; DROP TABLE selections;";

test("a database from the first trial version is upgraded with its content", async () => {
  const { dir, db, store } = library();
  const book = await store.importBook(writeFile(dir, "a.pdf", makePdf(prose(1))));
  db.exec(WITHOUT_TALKS + "ALTER TABLE books DROP COLUMN stamp; ALTER TABLE pages DROP COLUMN error; PRAGMA user_version = 1");
  db.close();
  const again = openDb(path.join(dir, "wl.db"));
  const upgraded = new LibraryStore(again);
  expect(await upgraded.bookFile(book.id)).toBe(book.path);
  expect(upgraded.listBooks()).toEqual([book]);
  again.close();
});

test("another edition is noticed even with the same length and modification time", async () => {
  const { dir, store } = library();
  const time = new Date(1_700_000_000_000);
  const file = writeFile(dir, "a.pdf", makePdf([{ lines: ["edition one"] }]));
  fs.utimesSync(file, time, time);
  const old = await store.importBook(file);
  writeFile(dir, "a.pdf", makePdf([{ lines: ["edition two"] }]));
  fs.utimesSync(file, time, time);
  await store.importBook(file);
  await expect(store.bookFile(old.id)).rejects.toMatchObject({ code: "book_file_changed" });
});

test("a full disk while checking a book's file is a storage problem, not a parsing one", async () => {
  const { dir, db, store } = library();
  const file = writeFile(dir, "a.pdf", makePdf(prose(1)));
  const book = await store.importBook(file);
  fs.utimesSync(file, new Date(0), new Date(0));
  db.exec("CREATE TRIGGER full BEFORE UPDATE ON books BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  await expect(store.bookFile(book.id)).rejects.toMatchObject({ category: "resource", code: "store_failed", retryable: false });
});

test("failure messages stored by an earlier version, which could hold MinerU's own output, are removed", async () => {
  const { dir, db, store } = library();
  const book = await store.importBook(writeFile(dir, "a.pdf", makePdf(prose(1))));
  db.exec(WITHOUT_TALKS + "UPDATE pages SET status = 'failed', error = 'token=abc123'; PRAGMA user_version = 3");
  db.close();
  const again = openDb(path.join(dir, "wl.db"));
  expect(again.prepare("SELECT status, error FROM pages WHERE book_id = ?").get(book.id)).toEqual({ status: "failed", error: null });
  again.close();
});
