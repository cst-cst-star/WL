import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { createApp, type Deps } from "../server/http/app.ts";
import type { FolderView } from "../shared/contracts.ts";
import { withFolder } from "./fixtures/folder.ts";

async function setup() {
  const all = await withFolder({ chosen: false });
  const app = createApp({ notes: all.notes, folder: all.folder, files: all.workspaces, webDir: all.data, log: () => undefined } as unknown as Deps);
  const send = (method: string, url: string, body?: unknown) => app.request(`/api/${url}`, {
    method, headers: { host: "127.0.0.1:4870", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { ...all, send };
}
const q = encodeURIComponent;

test("the folder is chosen, written to, searched and read over HTTP", async () => {
  const { send, vault, page, put, notes } = await setup();
  const view = async () => await (await send("GET", "books/b/note-links")).json() as FolderView;
  expect(await view()).toEqual({ folder: null, problem: null, links: [], lastFolder: "" });
  expect((await send("PUT", "note-folder", { folder: vault })).status).toBe(204);
  expect((await view()).folder).toBe(fs.realpathSync.native(vault));
  const base = page("网络/ARP", "一");
  expect((await send("POST", `books/b/notes/${q("网络/ARP")}/send`, { folder: fs.realpathSync.native(vault), path: "ARP.md", base })).status).toBe(204);
  expect((await view()).links).toEqual([{ page: "网络/ARP", path: "ARP.md", state: "same" }]);
  put("ARP.md", "那边");
  expect((await send("POST", `books/b/notes/${q("网络/ARP")}/send`, { folder: fs.realpathSync.native(vault), path: "ARP.md", base })).status).toBe(409);
  const there = await (await send("GET", `note-folder/file?path=${q("ARP.md")}`)).json() as { version: string };
  expect(there).toMatchObject({ path: "ARP.md", text: "那边" });
  expect(await (await send("GET", "note-folder/file?path=none.md")).json()).toBeNull();
  expect((await send("POST", `books/b/notes/${q("网络/ARP")}/adopt`, { folder: fs.realpathSync.native(vault), path: "ARP.md", base, seen: there.version })).status).toBe(204);
  expect(notes.read("b", "网络/ARP").text).toBe("那边");
  put("新/TCP.md", "二");
  expect(await (await send("GET", `note-folder/files?words=${q("tcp 新")}`)).json()).toEqual({ files: ["新/TCP.md"], folders: ["新"], more: false });
  expect(await (await send("POST", "books/b/notes-taken", { folder: fs.realpathSync.native(vault), path: "新/TCP.md" })).json()).toEqual({ page: "TCP", already: false });
  expect((await send("PUT", "note-folder", { folder: null })).status).toBe(204);
});

test.each([
  ["PUT", "note-folder", { folder: "库" }, 400, "bad_note_folder"], ["PUT", "note-folder", {}, 400, "bad_request"],
  ["GET", "note-folder/files", undefined, 409, "note_folder_unset"], ["GET", "books/x/note-links", undefined, 404, "book_missing"],
  ["GET", "note-folder/file", undefined, 400, "bad_request"], ["POST", "books/b/notes-taken", { path: 1 }, 400, "bad_request"],
] as const)("%s %s %j answers %i", async (method, url, body, status, code) => {
  const response = await (await setup()).send(method, url, body);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
});

test("a place outside the folder is refused", async () => {
  const { send, folder, vault, home, page } = await setup();
  await folder.setFolder(vault);
  fs.writeFileSync(path.join(home, "out.md"), "x");
  const base = page("ARP", "一");
  expect((await send("GET", `note-folder/file?path=${q("../out.md")}`)).status).toBe(400);
  expect((await send("POST", "books/b/notes/ARP/send", { folder: fs.realpathSync.native(vault), path: "../out.md", base, seen: null })).status).toBe(400);
  expect(fs.readFileSync(path.join(home, "out.md"), "utf8")).toBe("x");
});
