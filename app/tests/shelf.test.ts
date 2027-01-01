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
  return { library, shelf, importBook, folderOf };
}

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
    expect(() => shelf.renameFolder(other.id, name)).toThrow(expect.objectContaining({ code: "folder_name_taken" }));
  }
  expect(shelf.renameFolder(math.id, "MATH")).toEqual({ id: math.id, name: "MATH" });
  expect(shelf.shelf().folders.map((f) => f.name)).toEqual(["MATH", "Physics"]);
});

test("removing a folder keeps its books and their sections", async () => {
  const { library, shelf, importBook, folderOf } = setup();
  const book = await importBook("a");
  const folder = shelf.addFolder("数学");
  shelf.moveBook(book.id, folder.id);
  const sections = library.listSections(book.id);
  expect(sections).toHaveLength(1);

  shelf.removeFolder(folder.id);
  expect(shelf.shelf().folders).toEqual([]);
  expect(folderOf(book.id)).toBeNull();
  expect(library.listSections(book.id)).toEqual(sections);
  expect(() => shelf.removeFolder(folder.id)).toThrow(expect.objectContaining({ code: "folder_missing" }));
  expect(() => shelf.renameFolder(folder.id, "x")).toThrow(expect.objectContaining({ code: "folder_missing" }));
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
