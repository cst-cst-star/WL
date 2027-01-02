import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import type { Book, ParseProgress, Section } from "../shared/contracts.ts";
import type { ModelClient } from "../server/tutor/model.ts";
import { openDb } from "../server/db.ts";
import { createApp } from "../server/http/app.ts";
import { ShelfStore } from "../server/library/shelf.ts";
import { LibraryStore } from "../server/library/store.ts";
import type { NoteFolderService } from "../server/notes/folder-service.ts";
import type { NotesService } from "../server/notes/service.ts";
import type { StudyService } from "../server/study/service.ts";
import { ParseQueue } from "../server/parsing/queue.ts";
import { makePdf } from "./fixtures/make-pdf.ts";
import { tempDir, writeFile } from "./fixtures/temp.ts";

const HOST = { host: "127.0.0.1:4870" };

function setup() {
  const dir = tempDir();
  const db = openDb(path.join(dir, "wl.db"));
  onTestFinished(() => db.close());
  const library = new LibraryStore(db);
  const logged: string[] = [];
  const log = (event: string, fields = {}) => { logged.push(JSON.stringify({ event, ...fields })); };
  const queue = new ParseQueue({ db, library, log, parser: (_b, first, last) => Promise.resolve(
    Array.from({ length: last - first + 1 }, (_, i) => ({ page: first + i, order: 0, type: "text" as const, bbox: [0, 0, 1, 1] as [number, number, number, number], text: `p${first + i}`, parser: "fake" }))) });
  onTestFinished(() => queue.stop());
  const webDir = path.join(dir, "dist");
  fs.mkdirSync(webDir);
  writeFile(webDir, "index.html", "<title>WL</title>");
  const app = createApp({ library, shelf: new ShelfStore(db), queue, models: {} as ModelClient, study: {} as StudyService, notes: {} as NotesService, folder: {} as NoteFolderService, files: { version: () => null }, log, webDir });
  const pdf = writeFile(dir, "书 a.pdf", makePdf([{ lines: ["x"] }, { lines: ["y"] }], [{ title: "一", page: 1 }]));
  const get = (url: string, headers = {}) => app.request(url, { headers: { ...HOST, ...headers } });
  const send = (method: string, url: string, body?: unknown) =>
    app.request(url, { method, headers: { ...HOST, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const importBook = async () => await (await send("POST", "/api/books", { path: pdf })).json() as Book;
  return { app, dir, pdf, get, send, importBook, queue, library, logged };
}

test.each(["evil.com", "evil.com:4870", "localhost:4870", "127.0.0.1:80", ""])("a request for host %j is refused", async (host) => {
  const { app } = setup();
  const response = await app.request("/api/books", { headers: { host } });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: "forbidden", retryable: false } });
});

test.each(["http://evil.com", "null", "http://127.0.0.1:5173", "https://127.0.0.1:4870"])("a request from origin %s is refused", async (origin) => {
  const { get } = setup();
  expect((await get("/api/books", { origin })).status).toBe(403);
});

test("the page itself, and a GET without an origin, are served", async () => {
  const { get } = setup();
  expect((await get("/api/books")).status).toBe(200);
  expect((await get("/api/books", { origin: "http://127.0.0.1:4870" })).status).toBe(200);
  const page = await get("/");
  expect(await page.text()).toContain("WL");
  expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
});

test("WL's own page may frame only WL's own addresses", async () => {
  const { get } = setup();
  expect((await get("/")).headers.get("content-security-policy")?.split("; ")).toContain("frame-src 'self'");
});

test("a book is imported, listed and starts parsing", async () => {
  const { get, importBook, queue } = setup();
  queue.start();
  const book = await importBook();
  expect(book).toMatchObject({ title: "书 a", pageCount: 2 });
  expect(await (await get("/api/books")).json()).toEqual([book]);
  await expect.poll(async () => await (await get(`/api/books/${book.id}/progress`)).json() as ParseProgress).toMatchObject({ done: 2, total: 2 });
  expect(await (await get(`/api/books/${book.id}/blocks?first=2&last=2`)).json()).toMatchObject([{ page: 2, text: "p2" }]);
});

test("the file is served in ranges", async () => {
  const { get, importBook, pdf } = setup();
  const { id } = await importBook();
  const bytes = fs.readFileSync(pdf);
  const body = async (range?: string) => {
    const response = await get(`/api/books/${id}/file`, range ? { range } : {});
    return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) };
  };
  const part = await body("bytes=0-9");
  expect(part.status).toBe(206);
  expect(part.body).toEqual(bytes.subarray(0, 10));
  expect(part.headers.get("content-range")).toBe(`bytes 0-9/${bytes.length}`);
  expect(part.headers.get("content-length")).toBe("10");
  expect((await body("bytes=10-")).body).toEqual(bytes.subarray(10));
  expect((await body("bytes=-5")).body).toEqual(bytes.subarray(-5));
  expect((await body(`bytes=5-${bytes.length + 50}`)).body).toEqual(bytes.subarray(5));
  const whole = await body();
  expect([whole.status, whole.headers.get("accept-ranges"), whole.headers.get("content-type")]).toEqual([200, "bytes", "application/pdf"]);
  expect(whole.body).toEqual(bytes);
  for (const bad of [`bytes=${bytes.length}-`, "bytes=9-2", "bytes=-0"]) {
    const refused = await body(bad);
    expect(JSON.parse(refused.body.toString())).toMatchObject({ error: { code: "bad_range" } });
    expect([bad, refused.status, refused.headers.get("content-range")]).toEqual([bad, 416, `bytes */${bytes.length}`]);
  }
});

test("a book whose file is gone says so", async () => {
  const { get, importBook, pdf } = setup();
  const { id } = await importBook();
  fs.rmSync(pdf);
  const response = await get(`/api/books/${id}/file`);
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ error: { code: "book_file_missing" } });
});

test("sections are read, replaced and opened", async () => {
  const { get, send, importBook } = setup();
  const { id } = await importBook();
  const saved = await send("PUT", `/api/books/${id}/sections`, { base: [], sections: [{ title: "二", startPage: 2, endPage: 2 }] });
  expect(saved.status).toBe(200);
  const sections = await saved.json() as Section[];
  expect(sections.map((s) => s.title)).toEqual(["一", "二"]);
  expect(await (await get(`/api/books/${id}/sections`)).json()).toEqual(sections);
  expect((await send("POST", `/api/sections/${sections[1]!.id}/open`)).status).toBe(204);
  expect((await send("PUT", `/api/books/${id}/sections`, { base: sections.slice(1), sections: [{ title: "x", startPage: 9, endPage: 9 }] })).status).toBe(400);
  const stale = await send("PUT", `/api/books/${id}/sections`, { base: [], sections: [] });
  expect([stale.status, await stale.json()]).toMatchObject([409, { error: { code: "sections_changed" } }]);
});

test("retry and resume reach the queue", async () => {
  const { send, importBook } = setup();
  const { id } = await importBook();
  expect((await send("POST", `/api/books/${id}/pages/1/retry`)).status).toBe(204);
  expect((await send("POST", `/api/books/${id}/pages/3/retry`)).status).toBe(404);
  expect((await send("POST", `/api/books/${id}/resume`)).status).toBe(204);
});

test("unknown things are 404 with a code", async () => {
  const { get, send } = setup();
  for (const url of ["", "/file", "/sections", "/progress", "/blocks?first=1&last=1"].map((end) => `/api/books/nope${end}`).slice(1)) {
    const response = await get(url);
    expect([url, response.status]).toEqual([url, 404]);
    expect(await response.json()).toMatchObject({ error: { code: "book_missing" } });
  }
  expect((await send("POST", "/api/sections/nope/open")).status).toBe(404);
  expect(await (await get("/api/nothing")).json()).toMatchObject({ error: { code: "not_found" } });
});

test.each([["not JSON", "{"], ["the wrong shape", { file: "x" }], ["the wrong type", { path: 3 }]])("a body that is %s is refused", async (_name, body) => {
  const { send } = setup();
  const response = await send("POST", "/api/books", body);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "bad_request" } });
});

test("page numbers in a link must be numbers", async () => {
  const { get, importBook } = setup();
  const { id } = await importBook();
  expect((await get(`/api/books/${id}/blocks?first=a&last=2`)).status).toBe(400);
});

test("an unexpected failure shows no details and is logged", async () => {
  const { get, library, logged } = setup();
  library.listBooks = () => { throw new TypeError("secret detail at /home/me\n    at request with token=secret (file.ts:1:1)"); };
  const response = await get("/api/books");
  expect(response.status).toBe(500);
  const body = await response.text();
  expect(JSON.parse(body)).toMatchObject({ error: { code: "internal", retryable: false } });
  expect(body).not.toMatch(/secret|\/home|TypeError/);
  expect(logged.join()).toContain("TypeError");
  expect(logged.join()).toContain("http-books.test.ts");   // where it happened
  expect(logged.join()).not.toMatch(/secret/);
});

test("the files PDF.js needs are served, and nothing else from its package", async () => {
  const { get } = setup();
  const decoder = await get("/pdfjs/wasm/openjpeg.wasm");
  expect([decoder.status, decoder.headers.get("content-type")]).toEqual([200, "application/wasm"]);
  expect((await get("/pdfjs/package.json")).status).toBe(404);
  expect((await get("/pdfjs/wasm/%2e%2e/package.json")).status).toBe(404);
});
