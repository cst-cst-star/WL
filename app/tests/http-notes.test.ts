import path from "node:path";
import { expect, test, vi } from "vitest";
import { Workspaces } from "../server/adapters/workspace.ts";
import { WlError } from "../server/errors.ts";
import { createApp, type Deps } from "../server/http/app.ts";
import { NotesService } from "../server/notes/service.ts";
import type { Note } from "../shared/contracts.ts";
import { NO_LINKS } from "./fixtures/links.ts";
import { tempDir } from "./fixtures/temp.ts";

function setup() {
  const dir = tempDir();
  const workspaces = new Workspaces(path.join(dir, "workspaces"), path.join(dir, "file-versions"));
  const of = vi.spyOn(workspaces, "of");
  const library = { getBook: (id: string) => {
    if (id !== "b") throw new WlError("data", "book_missing", "找不到这本书。");
    return { id, title: "", path: "", sha256: "", pageCount: 1, kind: "text" as const };
  } };
  const app = createApp({ notes: new NotesService({ library, workspaces, links: NO_LINKS }), files: workspaces, webDir: dir, log: () => undefined } as unknown as Deps);
  const send = (method: string, url: string, body?: unknown) => app.request(`/api/books/${url}`, {
    method, headers: { host: "127.0.0.1:4870", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { send, of };
}
const ARP = `b/notes/${encodeURIComponent("网络/ARP")}`;

test("a page is written, read, renamed, taken back and removed over HTTP", async () => {
  const { send } = setup();
  const made = await (await send("PUT", ARP, { text: "一", base: null })).json() as Note;
  expect(made).toMatchObject({ name: "网络/ARP", text: "一" });
  expect(await (await send("GET", "b/notes")).json()).toEqual([{ name: "网络/ARP", version: made.version }]);
  expect(await (await send("GET", ARP)).json()).toEqual(made);
  expect(await (await send("POST", `${ARP}/rename`, { to: "ARP" })).json()).toEqual({ name: "ARP", version: made.version });
  expect((await send("POST", "b/notes/ARP/undo", { before: null, after: made.version })).status).toBe(204);
  expect((await send("POST", "b/notes/ARP/redo", { before: null, after: made.version })).status).toBe(204);
  expect((await send("POST", "b/notes/ARP/redo", { before: null, after: made.version })).status).toBe(409);
  expect((await send("POST", "b/notes/ARP/undo", { before: null, after: made.version })).status).toBe(204);
  expect(await (await send("GET", "b/notes")).json()).toEqual([]);
  await send("PUT", ARP, { text: "一", base: null });
  expect((await send("DELETE", ARP)).status).toBe(204);
  expect((await send("GET", ARP)).status).toBe(404);
});

test("what is refused says why", async () => {
  const { send, of } = setup();
  await send("PUT", ARP, { text: "一", base: null });
  const refusals: [string, string, unknown, number, string][] = [
    ["PUT", ARP, { text: "二", base: "0".repeat(64) }, 409, "note_changed"], ["PUT", ARP, { text: "二", base: null }, 409, "note_exists"],
    ["PUT", ARP, { text: "二", base: "x" }, 400, "bad_request"], ["PUT", "b/notes/a%3Ab", { text: "", base: null }, 400, "bad_note_name"],
    ["POST", `${ARP}/rename`, { to: "ARP " }, 400, "bad_note_name"], ["DELETE", "b/notes/none", undefined, 404, "note_missing"], ["GET", "none/notes", undefined, 404, "book_missing"],
  ];
  for (const [method, url, body, status, code] of refusals) {
    const response = await send(method, url, body);
    expect([response.status, (await response.json() as { error: { code: string } }).error.code]).toEqual([status, code]);
  }
  of.mockClear();
  expect((await send("GET", "%2E%2E%2Fx/notes")).status).toBe(404);
  expect(of).not.toHaveBeenCalled();
});
