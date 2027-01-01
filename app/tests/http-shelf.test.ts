import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import type { Book, Folder, Shelf } from "../shared/contracts.ts";
import { openDb } from "../server/db.ts";
import { createApp, type Deps } from "../server/http/app.ts";
import { ShelfStore } from "../server/library/shelf.ts";
import { LibraryStore } from "../server/library/store.ts";
import { makePdf } from "./fixtures/make-pdf.ts";
import { tempDir, writeFile } from "./fixtures/temp.ts";

const HOST = { host: "127.0.0.1:4870" };

function setup() {
  const dir = tempDir();
  const db = openDb(path.join(dir, "wl.db"));
  onTestFinished(() => db.close());
  const queue = { resume: () => undefined };
  const store = new ShelfStore(db);
  const app = createApp({ library: new LibraryStore(db), shelf: store, queue, webDir: dir, log: () => undefined } as unknown as Deps);
  const pdf = writeFile(dir, "a.pdf", makePdf([{ lines: ["x"] }]));
  const send = (method: string, url: string, body?: unknown) =>
    app.request(url, { method, headers: { ...HOST, "content-type": "application/json" }, body: JSON.stringify(body) });
  const shelf = async () => await (await app.request("/api/shelf", { headers: HOST })).json() as Shelf;
  const addFolder = async (name: string) => await (await send("POST", "/api/folders", { name })).json() as Folder;
  const importBook = (folderId?: string | null) => send("POST", "/api/books", { path: pdf, folderId });
  return { send, shelf, addFolder, importBook, queue, store };
}

const refusal = async (response: Response) => ({ status: response.status, ...(await response.json() as { error: { code: string; message: string } }).error });

test("folders can be made, renamed and removed", async () => {
  const { send, shelf } = setup();
  const made = await send("POST", "/api/folders", { name: "  数学 " });
  expect(made.status).toBe(201);
  const folder = await made.json() as Folder;
  expect(folder.name).toBe("数学");
  expect(await shelf()).toEqual({ folders: [folder], books: [] });

  const renamed = await send("PUT", `/api/folders/${folder.id}`, { name: "高数" });
  expect(renamed.status).toBe(200);
  expect(await renamed.json()).toEqual({ id: folder.id, name: "高数" });
  expect((await shelf()).folders).toEqual([{ id: folder.id, name: "高数" }]);

  expect((await send("DELETE", `/api/folders/${folder.id}`)).status).toBe(204);
  expect((await shelf()).folders).toEqual([]);
  expect(await refusal(await send("DELETE", `/api/folders/${folder.id}`))).toMatchObject({ status: 404, code: "folder_missing", message: "这个文件夹已经不在了。" });
});

test("an empty or too long name is refused with the rule", async () => {
  const { send, shelf, addFolder } = setup();
  const folder = await addFolder("数学");
  const rule = { status: 400, code: "bad_folder_name", message: "文件夹的名称要有 1 到 60 个字。" };
  for (const name of ["  ", "长".repeat(61)]) {
    expect(await refusal(await send("POST", "/api/folders", { name }))).toMatchObject(rule);
    expect(await refusal(await send("PUT", `/api/folders/${folder.id}`, { name }))).toMatchObject(rule);
  }
  expect(await refusal(await send("POST", "/api/folders", {}))).toMatchObject({ status: 400, code: "bad_request" });
  expect((await shelf()).folders).toEqual([folder]);
  expect((await send("POST", "/api/folders", { name: "长".repeat(60) })).status).toBe(201);
});

test("the limit of a name counts characters, not UTF-16 units", async () => {
  const { send } = setup();
  expect((await send("POST", "/api/folders", { name: "📚".repeat(60) })).status).toBe(201);
  expect(await refusal(await send("POST", "/api/folders", { name: "📘".repeat(61) }))).toMatchObject({ status: 400, code: "bad_folder_name" });
});

test("a taken name and a book moved to or from nowhere are refused; a move answers with nothing", async () => {
  const { send, shelf, addFolder, importBook } = setup();
  const folder = await addFolder("Math");
  expect(await refusal(await send("POST", "/api/folders", { name: "math" }))).toMatchObject({
    status: 409, code: "folder_name_taken", message: "已经有叫“Math”的文件夹了。" });
  const { id } = await (await importBook()).json() as Book;

  expect((await send("PUT", `/api/books/${id}/folder`, { folderId: folder.id })).status).toBe(204);
  expect((await shelf()).books).toMatchObject([{ id, folderId: folder.id }]);
  expect((await send("PUT", `/api/books/${id}/folder`, { folderId: null })).status).toBe(204);
  expect((await shelf()).books).toMatchObject([{ id, folderId: null }]);

  expect(await refusal(await send("PUT", `/api/books/${id}/folder`, { folderId: "nothing" }))).toMatchObject({ status: 404, code: "folder_missing" });
  expect(await refusal(await send("PUT", "/api/books/nothing/folder", { folderId: null }))).toMatchObject({ status: 404, code: "book_missing" });
  expect(await refusal(await send("PUT", `/api/books/${id}/folder`, {}))).toMatchObject({ status: 400, code: "bad_request" });
});

test("an import can name a folder, and a missing one is refused before anything is added", async () => {
  const { shelf, addFolder, importBook } = setup();
  expect(await refusal(await importBook("nothing"))).toMatchObject({ status: 404, code: "folder_missing" });
  expect((await shelf()).books).toEqual([]);

  const folder = await addFolder("数学");
  const imported = await importBook(folder.id);
  expect(imported.status).toBe(201);
  expect(await imported.json()).not.toHaveProperty("folderId");
  expect((await shelf()).books).toMatchObject([{ folderId: folder.id }]);
});

test("importing a known book again without a folder leaves it where it is, and with one moves it", async () => {
  const { shelf, addFolder, importBook } = setup();
  const one = await addFolder("一");
  const two = await addFolder("二");
  await importBook(one.id);
  for (const folderId of [undefined, null]) {
    expect((await importBook(folderId)).status).toBe(201);
    expect((await shelf()).books).toMatchObject([{ folderId: one.id }]);
  }
  await importBook(two.id);
  expect((await shelf()).books).toMatchObject([{ folderId: two.id }]);
});

test("a folder removed while the import runs is reported, and the new book stays outside every folder", async () => {
  const { shelf, addFolder, importBook, queue, store } = setup();
  const folder = await addFolder("数学");
  // The queue is told about the book after the import and before the move into the folder.
  queue.resume = () => { store.removeFolder(folder.id); };
  expect(await refusal(await importBook(folder.id))).toMatchObject({ status: 404, code: "folder_missing" });
  expect(await shelf()).toMatchObject({ folders: [], books: [{ folderId: null }] });
});
