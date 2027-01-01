import { afterEach, expect, test, vi } from "vitest";
import { api, checkFile } from "../web/api.ts";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("a request that gets no answer ends with an explanation", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) =>
    new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason as Error))));
  const ended = expect(api.listBooks()).rejects.toMatchObject({ code: "timeout", retryable: true });
  await vi.advanceTimersByTimeAsync(31_000);
  await ended;
});

test("an answer in an unknown shape is reported, not thrown as a program error", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json([{ nonsense: true }])));
  await expect(api.listBooks()).rejects.toMatchObject({ code: "bad_answer" });
});

test.each([["stalls", "timeout"], ["breaks off", "offline"]])("an answer that %s halfway can be asked for again", async (how, code) => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => Promise.resolve(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("["));
      if (how === "stalls") signal!.addEventListener("abort", () => controller.error(signal!.reason));
      else controller.error(new TypeError("network error"));
    },
  }))));
  const ended = expect(api.listBooks()).rejects.toMatchObject({ code, retryable: true });
  await vi.advanceTimersByTimeAsync(31_000);
  await ended;
});

test("a file is asked for before it is run", async () => {
  const file = { name: "图/arp.html", version: "b".repeat(64) };
  const ask = vi.fn(() => Promise.resolve(new Response("<!doctype html><p>1</p>")));
  vi.stubGlobal("fetch", ask);
  await expect(checkFile(file)).resolves.toBeNull();
  expect(ask).toHaveBeenCalledWith(`/api/files/${file.version}/${encodeURIComponent(file.name)}`, expect.objectContaining({ method: "GET" }));
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ error: { code: "not_found", message: "找不到这个文件。", retryable: false } }, { status: 404 })));
  await expect(checkFile(file)).rejects.toMatchObject({ code: "not_found", message: "找不到这个文件。" });
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
  await expect(checkFile(file)).rejects.toMatchObject({ code: "offline" });
});

test("the shelf and its folders are asked for where the server answers", async () => {
  const sent: string[] = [];
  const folder = { id: "f", name: "数学" };
  const book = { id: "b", title: "书", path: "D:\\书.pdf", sha256: "", pageCount: 1, kind: "text" };
  const answers = [{ folders: [folder], books: [{ ...book, folderId: "f" }] }, folder, folder, null, null, book];
  vi.stubGlobal("fetch", (url: string, { method, body }: { method: string; body?: string }) => {
    sent.push([method, url, body].filter(Boolean).join(" "));
    const answer = answers.shift();
    return Promise.resolve(answer === null ? new Response(null, { status: 204 }) : Response.json(answer));
  });
  await api.shelf();
  await api.addFolder("数学");
  await api.renameFolder("f", "数学", "旧名");
  await api.removeFolder("f", { name: "数学", bookIds: ["b"] });
  await api.moveBook("b", null, "f");
  await api.importBook("D:\\书.pdf", "f");
  expect(sent).toEqual([
    "GET /api/shelf",
    'POST /api/folders {"name":"数学"}',
    'PUT /api/folders/f {"name":"数学","seen":"旧名"}',
    'DELETE /api/folders/f {"name":"数学","bookIds":["b"]}',
    'PUT /api/books/b/folder {"folderId":null,"seen":"f"}',
    'POST /api/books {"path":"D:\\\\书.pdf","folderId":"f"}',
  ]);
});
