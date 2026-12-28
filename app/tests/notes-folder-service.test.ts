import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test, vi } from "vitest";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { NoteFolderService } from "../server/notes/folder-service.ts";
import { NoteLinks } from "../server/notes/store.ts";
import { withFolder } from "./fixtures/folder.ts";
import { tempDir } from "./fixtures/temp.ts";

const code = (name: string): unknown => expect.objectContaining({ code: name });
const PLACE = "网络/ARP.md";

/** The page ARP and its file are alike. */
async function linked() {
  const all = withFolder();
  await all.folder.send("b", "ARP", { path: PLACE, base: all.page("ARP", "一") });
  const state = () => all.folder.view("b").links.map((link) => link.state);
  return { ...all, state };
}

test("a page goes to a place, and from then on to the same one", async () => {
  const { folder, page, disk, kept } = await linked();
  expect(disk(PLACE)).toBe("一");
  expect(folder.view("b")).toMatchObject({ problem: null, links: [{ page: "ARP", path: PLACE, state: "same" }], lastFolder: "网络" });
  await folder.send("b", "ARP", { path: PLACE, base: page("ARP", "二") });
  expect(disk(PLACE)).toBe("二");
  expect(kept()).toContain("一");   // what was replaced there
});

test("the state of a page tells which side has changed", async () => {
  const { page, put, state, vault } = await linked();
  expect(state()).toEqual(["same"]);
  page("ARP", "这边");
  expect(state()).toEqual(["newer_here"]);
  put(PLACE, "那边");
  expect(state()).toEqual(["both_changed"]);
  put(PLACE, "这边");
  expect(state()).toEqual(["same"]);   // both came to the same text
  page("ARP", "一");
  put(PLACE, "那边");
  expect(state()).toEqual(["newer_there"]);
  fs.rmSync(path.join(vault, PLACE));
  expect(state()).toEqual(["gone"]);
});

test("a page that never went anywhere has no link", () => {
  const { folder, page } = withFolder();
  page("ARP", "一");
  expect(folder.view("b")).toMatchObject({ links: [], lastFolder: "" });
});

test("without the folder there is a reason instead of states, and the notes go on", async () => {
  const { folder, vault, page, notes } = await linked();
  fs.rmSync(vault, { recursive: true });
  const view = folder.view("b");
  expect(view.links).toEqual([]);
  expect(view.problem).toMatch(/打不开笔记文件夹/);
  const base = page("ARP", "二");
  await expect(folder.send("b", "ARP", { path: PLACE, base })).rejects.toThrow(code("note_folder_missing"));
  expect(notes.read("b", "ARP").text).toBe("二");
});

test.each([["changed", "那边"], ["is gone", null]])("a file that %s is not written over until the learner has seen it", async (_name, there) => {
  const { folder, page, put, disk, kept, vault, state } = await linked();
  if (there === null) fs.rmSync(path.join(vault, PLACE));
  else put(PLACE, there);
  const base = page("ARP", "二");
  await expect(folder.send("b", "ARP", { path: PLACE, base })).rejects.toThrow(code("folder_file_changed"));
  expect(disk(PLACE)).toBe(there);
  const seen = folder.there(PLACE)?.version ?? null;
  await folder.send("b", "ARP", { path: PLACE, base, seen });
  expect(disk(PLACE)).toBe("二");
  if (there) expect(kept()).toContain(there);
  expect(state()).toEqual(["same"]);
});

test("a file that changes again while the learner looks is not written over either", async () => {
  const { folder, page, put, disk } = await linked();
  put(PLACE, "那边");
  const seen = folder.there(PLACE)?.version ?? null;
  put(PLACE, "又改了");
  await expect(folder.send("b", "ARP", { path: PLACE, base: page("ARP", "二"), seen })).rejects.toThrow(code("folder_file_changed"));
  expect(disk(PLACE)).toBe("又改了");
});

test("a file of the same name is met before the first writing, unless it says the same", async () => {
  const { folder, page, put, disk } = withFolder();
  const base = page("ARP", "一");
  put("ARP.md", "别的");
  await expect(folder.send("b", "ARP", { path: "ARP.md", base })).rejects.toThrow(code("folder_file_changed"));
  expect(disk("ARP.md")).toBe("别的");
  expect(folder.view("b").links).toEqual([]);
  put("ARP.md", "一");
  await folder.send("b", "ARP", { path: "ARP.md", base });
  expect(folder.view("b").links).toMatchObject([{ state: "same" }]);
});

test("a file that cannot be kept is not written over", async () => {
  const { folder, page, vault } = withFolder();
  const base = page("ARP", "一");
  const gbk = Buffer.from([0xc4, 0xe3]);
  fs.writeFileSync(path.join(vault, "ARP.md"), gbk);
  const seen = createHash("sha256").update(gbk).digest("hex");
  await expect(folder.send("b", "ARP", { path: "ARP.md", base, seen })).rejects.toThrow(code("file_not_text"));
  expect(fs.readFileSync(path.join(vault, "ARP.md"))).toEqual(gbk);
});

test("only the page the learner sees is written", async () => {
  const { folder, page, disk } = await linked();
  const base = page("ARP", "二");
  page("ARP", "AI 刚改的");
  await expect(folder.send("b", "ARP", { path: PLACE, base })).rejects.toThrow(code("note_changed"));
  await expect(folder.send("b", "none", { path: PLACE, base })).rejects.toThrow(code("note_missing"));
  expect(disk(PLACE)).toBe("一");
});

test("written to another place, a page belongs there, and the old file stays", async () => {
  const { folder, page, disk } = await linked();
  await folder.send("b", "ARP", { path: "别处\\新.md", base: page("ARP", "二") });
  expect([disk(PLACE), disk("别处/新.md")]).toEqual(["一", "二"]);
  expect(folder.view("b")).toMatchObject({ links: [{ path: "别处/新.md", state: "same" }], lastFolder: "别处" });
});

test("two pages of a book do not share a file, but two books may", async () => {
  const { folder, page, notes } = await linked();
  const base = page("另一页", "x");
  await expect(folder.send("b", "另一页", { path: "网络/arp.md", base })).rejects.toThrow(/ARP/);
  await expect(folder.send("b", "另一页", { path: "网络/arp.md", base })).rejects.toThrow(code("folder_file_taken"));
  expect(folder.take("b2", { path: PLACE })).toEqual({ page: "ARP", already: false });
  notes.remove("b", "ARP");
  await folder.send("b", "另一页", { path: PLACE, base, seen: folder.there(PLACE)?.version ?? null });
});

test("the other text can take the place of the page, and the page is kept", async () => {
  const { folder, page, put, notes, kept, state } = await linked();
  const base = page("ARP", "这边");
  put(PLACE, "\uFEFF那边\r\n");
  const seen = folder.there(PLACE)?.version ?? "";
  for (const wrong of [{ base: "0".repeat(64), seen }, { base, seen: "0".repeat(64) }]) expect(() => folder.adopt("b", "ARP", { path: PLACE, ...wrong })).toThrow(code("seen" in wrong && wrong.seen === seen ? "note_changed" : "folder_file_changed"));
  expect(notes.read("b", "ARP").text).toBe("这边");
  folder.adopt("b", "ARP", { path: PLACE, base, seen });
  expect(notes.read("b", "ARP").text).toBe("\uFEFF那边\r\n");
  expect(kept()).toContain("这边");
  expect(state()).toEqual(["same"]);
});

test("a file is taken byte for byte, changed in one place and written back", async () => {
  const { folder, put, notes, disk } = withFolder();
  put(PLACE, "\uFEFF---\r\ntags: [网络]\r\n---\r\n见 [[TCP]]\r\n");
  expect(folder.take("b", { path: PLACE })).toEqual({ page: "ARP", already: false });
  const { text, version } = notes.read("b", "ARP");
  expect(text).toBe(disk(PLACE));
  await folder.send("b", "ARP", { path: PLACE, base: notes.save("b", "ARP", { text: text.replace("见", "参见"), base: version }).version });
  expect(disk(PLACE)).toBe("\uFEFF---\r\ntags: [网络]\r\n---\r\n参见 [[TCP]]\r\n");
});

test("a file taken before opens the page it became; one of the same name gets a number", () => {
  const { folder, put, page, notes } = withFolder();
  page("arp", "我的");
  put(PLACE, "一");
  put("组成/ARP.md", "二");
  expect(folder.take("b", { path: PLACE }).page).toBe("ARP 2");
  expect(folder.take("b", { path: "组成/ARP.md" }).page).toBe("ARP 3");
  notes.rename("b", "ARP 2", "网络的 ARP");
  expect(folder.take("b", { path: "网络/arp.md" })).toEqual({ page: "网络的 ARP", already: true });
  expect(notes.read("b", "arp").text).toBe("我的");
});

test("what cannot be taken says why and leaves no page", () => {
  const { folder, put, vault, notes } = withFolder();
  fs.writeFileSync(path.join(vault, "gbk.md"), Buffer.from([0xc4, 0xe3]));
  put("big.md", "x".repeat(2 * 1024 * 1024 + 1));
  expect(() => folder.take("b", { path: "gbk.md" })).toThrow(code("file_not_text"));
  expect(() => folder.take("b", { path: "big.md" })).toThrow(code("file_too_large"));
  expect(() => folder.take("b", { path: "none.md" })).toThrow(code("folder_file_missing"));
  expect(notes.list("b")).toEqual([]);
});

test("a link follows a new name, ends with the page, and leaves the file alone", async () => {
  const { folder, notes, page, disk } = await linked();
  notes.rename("b", "ARP", "地址解析");
  expect(folder.view("b").links).toMatchObject([{ page: "地址解析", path: PLACE, state: "same" }]);
  notes.remove("b", "地址解析");
  expect(disk(PLACE)).toBe("一");
  page("地址解析", "新的一页");
  expect(folder.view("b").links).toEqual([]);
});

test("the folder is remembered, checked, and can be changed or given up", async () => {
  const { folder, data, vault, home, db, workspaces, library, state } = await linked();
  expect(new NoteFolderService({ library, workspaces, links: new NoteLinks(db), dataDir: data }).view("b").folder).toBe(fs.realpathSync(vault));
  expect(() => folder.setFolder(data)).toThrow(code("bad_note_folder"));
  expect(folder.view("b").folder).toBe(fs.realpathSync(vault));
  const other = path.join(home, "搬走后");
  fs.cpSync(vault, other, { recursive: true });
  folder.setFolder(other);
  expect(state()).toEqual(["same"]);
  folder.setFolder(null);
  expect(folder.view("b")).toMatchObject({ folder: null, problem: null, links: [] });
  await expect(folder.find("a")).rejects.toThrow(code("note_folder_unset"));
  await expect(folder.send("b", "ARP", { path: PLACE, base: "0".repeat(64) })).rejects.toThrow(code("note_folder_unset"));
});

test("a page is found by its file, however the ending is written", async () => {
  const { folder, workspaces, disk } = withFolder();
  const version = workspaces.of("b").save("notes/ARP.MD", "一");
  await folder.send("b", "ARP", { path: "ARP.md", base: version });
  expect(folder.view("b").links).toMatchObject([{ page: "ARP", state: "same" }]);
  folder.adopt("b", "ARP", { path: "ARP.md", base: version, seen: version });
  expect(disk("ARP.md")).toBe("一");
  expect(workspaces.of("b").list().map(({ name }) => name)).toEqual(["notes/ARP.MD"]);
});

test("a folder that cannot be used is told of even when no page belongs there", () => {
  const { folder, vault } = withFolder();
  fs.rmSync(vault, { recursive: true });
  expect(folder.view("b").problem).toMatch(/打不开笔记文件夹/);
});

test("a folder that has come to lead into the data of WL is not used", async () => {
  const { folder, vault, data, page, workspaces } = await linked();
  const base = page("ARP", "二");
  fs.renameSync(vault, `${vault} 搬走`);
  fs.symlinkSync(path.join(data, "workspaces"), vault, "junction");
  const before = workspaces.of("b").list();
  await expect(folder.send("b", "ARP", { path: "x.md", base })).rejects.toThrow(code("bad_note_folder"));
  await expect(folder.find("ARP")).rejects.toThrow(code("bad_note_folder"));
  expect(folder.view("b")).toMatchObject({ links: [], problem: expect.stringMatching(/WL/) as string });
  expect(workspaces.of("b").list()).toEqual(before);
});

/** A page whose file another program holds until `release` is called. */
async function held() {
  const all = await linked();
  const real = fs.renameSync;
  let busy = true;
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (busy && String(to).includes("我的 库")) throw Object.assign(new Error("held"), { code: "EBUSY" });
    real(from, to);
  });
  onTestFinished(() => { vi.restoreAllMocks(); });
  const base = all.page("ARP", "二");
  return { ...all, base, release: () => { busy = false; } };
}

test("a link stays with its page when that is renamed while the file is held", async () => {
  const { folder, notes, base, release } = await held();
  const sending = folder.send("b", "ARP", { path: "新.md", base });
  notes.rename("b", "ARP", "改名");
  release();
  await sending;
  expect(folder.view("b").links).toEqual([{ page: "改名", path: "新.md", state: "same" }]);
});

test("a new page does not get the link of one that was removed while its file was held", async () => {
  const { folder, notes, page, base, release } = await held();
  const sending = folder.send("b", "ARP", { path: "新.md", base });
  notes.remove("b", "ARP");
  page("ARP", "另一页");
  release();
  await sending;
  expect(folder.view("b").links).toEqual([]);
});

test("while a file is held no other page can take its place, and a failure leaves the old link", async () => {
  const { folder, page, base, disk } = await held();
  const sending = folder.send("b", "ARP", { path: "新.md", base });
  await expect(folder.send("b", "别的", { path: "新.md", base: page("别的", "x") })).rejects.toThrow(code("folder_file_taken"));
  await expect(sending).rejects.toThrow(code("folder_file_busy"));
  expect(folder.view("b").links).toEqual([{ page: "ARP", path: PLACE, state: "newer_here" }]);
  expect([disk("新.md"), disk(PLACE)]).toEqual([null, "一"]);
});

test("a page and its link go together, or neither does", async () => {
  const { notes, links, folder, workspaces } = await linked();
  const full = () => { throw new Error("disk full"); };
  const remove = vi.spyOn(links, "remove").mockImplementation(full);
  expect(() => notes.remove("b", "ARP")).toThrow("disk full");
  remove.mockRestore();
  const rename = vi.spyOn(links, "rename").mockImplementation(full);
  expect(() => notes.rename("b", "ARP", "B")).toThrow("disk full");
  rename.mockRestore();
  expect(folder.view("b").links).toMatchObject([{ page: "ARP", state: "same" }]);
  workspaces.of("b").remove("notes/ARP.md");   // by something that knows of no links
  notes.save("b", "ARP", { text: "新的一页", base: null });
  expect(folder.view("b").links).toEqual([]);
});

test("looking changes nothing in the folder", async () => {
  const { folder, vault, page } = await linked();
  page("ARP", "二");
  const before = fs.statSync(path.join(vault, PLACE)).mtimeMs;
  const write = vi.spyOn(fs, "writeFileSync");
  folder.view("b");
  await folder.find("ARP");
  folder.there(PLACE);
  expect(write).not.toHaveBeenCalled();
  expect(fs.statSync(path.join(vault, PLACE)).mtimeMs).toBe(before);
});

test("a database of version 8 keeps its messages", () => {
  const file = path.join(tempDir(), "wl.db");
  const old = new DatabaseSync(file);
  for (const sql of MIGRATIONS.slice(0, 8)) old.exec(sql);
  old.exec(`PRAGMA user_version = 8;
    INSERT INTO books (id, title, path, sha256, page_count, kind, added_at) VALUES ('b', '网络', '/b.pdf', 'x', 9, 'text', '2026');
    INSERT INTO sections VALUES ('s', 'b', '第一节', 1, 0, 1, 3, 'outline');
    INSERT INTO threads (id, section_id, kind, ord) VALUES ('main', 's', 'main', 0);
    INSERT INTO messages (id, thread_id, ord, role, text, status, open_note) VALUES ('q', 'main', 0, 'user', '问', 'done', 'ARP');`);
  old.close();
  const db = openDb(file);
  expect(db.prepare("SELECT text, open_note FROM messages").all()).toMatchObject([{ text: "问", open_note: "ARP" }]);
  expect(new NoteLinks(db).folder()).toBeNull();
  db.close();
});
