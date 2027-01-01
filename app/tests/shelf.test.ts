import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { ShelfStore } from "../server/library/shelf.ts";
import { LibraryStore } from "../server/library/store.ts";
import { makePdf } from "./fixtures/make-pdf.ts";
import { tempDir, writeFile } from "./fixtures/temp.ts";

function setup() {
  const dir = tempDir();
  const db = openDb(path.join(dir, "wl.db"));
  onTestFinished(() => db.close());
  const library = new LibraryStore(db);
  const shelf = new ShelfStore(db);
  const importBook = (name: string) =>
    library.importBook(writeFile(dir, `${name}.pdf`, makePdf([{ lines: [name] }], [{ title: "一", page: 1 }])));
  const folderOf = (bookId: string) => shelf.shelf().books.find((b) => b.id === bookId)?.folderId;
  /** What the page shows of a folder when 删除 is pressed. */
  const seenOf = (folderId: string) => ({
    name: shelf.folder(folderId).name,
    bookIds: shelf.shelf().books.filter((b) => b.folderId === folderId).map((b) => b.id),
  });
  return { library, shelf, importBook, folderOf, seenOf };
}

const changed: unknown = expect.objectContaining({ code: "shelf_changed", category: "logic", message: "书架已经在别处改过了，这次没有改动。请看过最新的书架再试。" });

test("folders are sorted by name, pinyin and numbers included, and books stay in the order they were added", async () => {
  const { shelf, importBook } = setup();
  const first = await importBook("z");
  const second = await importBook("a");
  for (const name of ["第10章", "第2章", "数学", "操作系统"]) shelf.addFolder(name);
  expect(shelf.shelf().folders.map((f) => f.name)).toEqual(["操作系统", "第2章", "第10章", "数学"]);
  expect(shelf.shelf().books).toEqual([{ ...first, folderId: null }, { ...second, folderId: null }]);
});

test("a name that differs only in case, width or outer spaces is taken", () => {
  const { shelf } = setup();
  const math = shelf.addFolder("Math");
  const other = shelf.addFolder("Physics");
  for (const name of [" math ", "ＭＡＴＨ"]) {
    expect(() => shelf.addFolder(name)).toThrow(expect.objectContaining({ code: "folder_name_taken" }));
    expect(() => shelf.renameFolder(other.id, name, "Physics")).toThrow(expect.objectContaining({ code: "folder_name_taken" }));
  }
  expect(shelf.renameFolder(math.id, "MATH", "Math")).toEqual({ id: math.id, name: "MATH" });
  expect(shelf.shelf().folders.map((f) => f.name)).toEqual(["MATH", "Physics"]);
});

test("removing a folder keeps its books and their sections", async () => {
  const { library, shelf, importBook, folderOf, seenOf } = setup();
  const book = await importBook("a");
  const folder = shelf.addFolder("数学");
  shelf.moveBook(book.id, folder.id);
  const sections = library.listSections(book.id);
  expect(sections).toHaveLength(1);

  const seen = seenOf(folder.id);
  shelf.removeFolder(folder.id, seen);
  expect(shelf.shelf().folders).toEqual([]);
  expect(folderOf(book.id)).toBeNull();
  expect(library.listSections(book.id)).toEqual(sections);
  expect(() => shelf.removeFolder(folder.id, seen)).toThrow(expect.objectContaining({ code: "folder_missing" }));
  expect(() => shelf.renameFolder(folder.id, "x", "数学")).toThrow(expect.objectContaining({ code: "folder_missing" }));
});

test("a book is moved in, over and out; an unknown book or folder is refused and changes nothing", async () => {
  const { shelf, importBook, folderOf } = setup();
  const book = await importBook("a");
  const one = shelf.addFolder("一");
  const two = shelf.addFolder("二");
  shelf.moveBook(book.id, one.id);
  expect(folderOf(book.id)).toBe(one.id);
  shelf.moveBook(book.id, two.id);
  expect(folderOf(book.id)).toBe(two.id);

  expect(() => shelf.moveBook("nothing", one.id)).toThrow(expect.objectContaining({ code: "book_missing" }));
  expect(() => shelf.moveBook(book.id, "nothing")).toThrow(expect.objectContaining({ code: "folder_missing" }));
  expect(folderOf(book.id)).toBe(two.id);

  shelf.moveBook(book.id, null);
  expect(folderOf(book.id)).toBeNull();
});

test("a folder is removed only while its name and its books are what the learner saw", async () => {
  const { shelf, importBook, folderOf } = setup();
  const [a, b] = [await importBook("a"), await importBook("b")];
  const folder = shelf.addFolder("数学");
  shelf.moveBook(a.id, folder.id);
  const seen = { name: "数学", bookIds: [a.id] };

  shelf.moveBook(b.id, folder.id);   // another tab
  for (const stale of [seen, { name: "数学", bookIds: [b.id] }, { name: "数学", bookIds: [a.id, a.id] }, { name: "高数", bookIds: [a.id, b.id] }]) {
    expect(() => shelf.removeFolder(folder.id, stale)).toThrow(changed);
  }
  expect(shelf.shelf().folders).toEqual([folder]);
  expect([folderOf(a.id), folderOf(b.id)]).toEqual([folder.id, folder.id]);

  shelf.removeFolder(folder.id, { name: "数学", bookIds: [b.id, a.id] });
  expect(shelf.shelf().folders).toEqual([]);
});

test("a rename from a name that is no longer there is refused", () => {
  const { shelf } = setup();
  const folder = shelf.addFolder("数学");
  shelf.renameFolder(folder.id, "高数", "数学");   // another tab
  expect(() => shelf.renameFolder(folder.id, "线代", "数学")).toThrow(changed);
  expect(shelf.shelf().folders).toEqual([{ id: folder.id, name: "高数" }]);
});

test("a move from a folder the book has left is refused, unless the book is already where it should go", async () => {
  const { shelf, importBook, folderOf } = setup();
  const book = await importBook("a");
  const one = shelf.addFolder("一");
  const two = shelf.addFolder("二");
  shelf.moveBook(book.id, one.id, null);
  for (const [to, seen] of [[two.id, null], [null, two.id]] as const) {
    expect(() => shelf.moveBook(book.id, to, seen)).toThrow(changed);
    expect(folderOf(book.id)).toBe(one.id);
  }
  expect(() => shelf.moveBook(book.id, "nothing", null)).toThrow(expect.objectContaining({ code: "folder_missing" }));
  expect(() => shelf.moveBook("nothing", two.id, null)).toThrow(expect.objectContaining({ code: "book_missing" }));

  shelf.moveBook(book.id, one.id, null);   // already there
  expect(folderOf(book.id)).toBe(one.id);
  shelf.moveBook(book.id, two.id);   // the import says nothing of where the book was
  expect(folderOf(book.id)).toBe(two.id);
});

test("books from before folders existed stand outside of them", () => {
  const file = path.join(tempDir(), "wl.db");
  const old = new DatabaseSync(file);
  for (const sql of MIGRATIONS.slice(0, 10)) old.exec(sql);
  old.exec("PRAGMA user_version = 10");
  old.prepare("INSERT INTO books (id, title, path, sha256, page_count, kind, added_at) VALUES ('b', '旧书', '/b.pdf', 'h', 1, 'text', '2026-01-01')").run();
  old.close();

  const db = openDb(file);
  onTestFinished(() => db.close());
  expect(new ShelfStore(db).shelf()).toMatchObject({ folders: [], books: [{ id: "b", folderId: null }] });
});
