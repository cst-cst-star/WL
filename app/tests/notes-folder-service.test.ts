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
  const all = await withFolder();
  await all.send("b", "ARP", { path: PLACE, base: all.page("ARP", "一") });
  const state = async () => (await all.folder.view("b")).links.map((link) => link.state);
  return { ...all, state };
}

test("a page goes to a place, and from then on to the same one", async () => {
  const { send, folder, page, disk, kept } = await linked();
  expect(disk(PLACE)).toBe("一");
  expect(await folder.view("b")).toMatchObject({ problem: null, links: [{ page: "ARP", path: PLACE, state: "same" }], lastFolder: "网络" });
  await send("b", "ARP", { path: PLACE, base: page("ARP", "二") });
  expect(disk(PLACE)).toBe("二");
  expect(kept()).toContain("一");   // what was replaced there
});

test("the state of a page tells which side has changed", async () => {
  const { page, put, state, vault } = await linked();
  expect(await state()).toEqual(["same"]);
  page("ARP", "这边");
  expect(await state()).toEqual(["newer_here"]);
  put(PLACE, "那边");
  expect(await state()).toEqual(["both_changed"]);
  put(PLACE, "这边");
  expect(await state()).toEqual(["same"]);   // both came to the same text
  page("ARP", "一");
  put(PLACE, "那边");
  expect(await state()).toEqual(["newer_there"]);
  fs.rmSync(path.join(vault, PLACE));
  expect(await state()).toEqual(["gone"]);
});

test("a page that never went anywhere has no link", async () => {
  const { folder, page } = await withFolder();
  page("ARP", "一");
  expect(await folder.view("b")).toMatchObject({ links: [], lastFolder: "" });
});

test("without the folder there is a reason instead of states, and the notes go on", async () => {
  const { send, folder, vault, page, notes } = await linked();
  fs.rmSync(vault, { recursive: true });
  const view = await folder.view("b");
  expect(view.links).toEqual([]);
  expect(view.problem).toMatch(/打不开笔记文件夹/);
  const base = page("ARP", "二");
  await expect(send("b", "ARP", { path: PLACE, base })).rejects.toThrow(code("note_folder_missing"));
  expect(notes.read("b", "ARP").text).toBe("二");
});

test.each([["changed", "那边"], ["is gone", null]])("a file that %s is not written over until the learner has seen it", async (_name, there) => {
  const { send, folder, page, put, disk, kept, vault, state } = await linked();
  if (there === null) fs.rmSync(path.join(vault, PLACE));
  else put(PLACE, there);
  const base = page("ARP", "二");
  await expect(send("b", "ARP", { path: PLACE, base })).rejects.toThrow(code("folder_file_changed"));
  expect(disk(PLACE)).toBe(there);
  const seen = (await folder.there(PLACE))?.version ?? null;
  await send("b", "ARP", { path: PLACE, base, seen });
  expect(disk(PLACE)).toBe("二");
  if (there) expect(kept()).toContain(there);
  expect(await state()).toEqual(["same"]);
});

test("a file that changes again while the learner looks is not written over either", async () => {
  const { send, folder, page, put, disk } = await linked();
  put(PLACE, "那边");
  const seen = (await folder.there(PLACE))?.version ?? null;
  put(PLACE, "又改了");
  await expect(send("b", "ARP", { path: PLACE, base: page("ARP", "二"), seen })).rejects.toThrow(code("folder_file_changed"));
  expect(disk(PLACE)).toBe("又改了");
});

test("a file of the same name is met before the first writing, unless it says the same", async () => {
  const { send, folder, page, put, disk } = await withFolder();
  const base = page("ARP", "一");
  put("ARP.md", "别的");
  await expect(send("b", "ARP", { path: "ARP.md", base })).rejects.toThrow(code("folder_file_changed"));
  expect(disk("ARP.md")).toBe("别的");
  expect((await folder.view("b")).links).toEqual([]);
  put("ARP.md", "一");
  await send("b", "ARP", { path: "ARP.md", base });
  expect((await folder.view("b")).links).toMatchObject([{ state: "same" }]);
});

test("a file that cannot be kept is not written over", async () => {
  const { send, page, vault } = await withFolder();
  const base = page("ARP", "一");
  const gbk = Buffer.from([0xc4, 0xe3]);
  fs.writeFileSync(path.join(vault, "ARP.md"), gbk);
  const seen = createHash("sha256").update(gbk).digest("hex");
  await expect(send("b", "ARP", { path: "ARP.md", base, seen })).rejects.toThrow(code("file_not_text"));
  expect(fs.readFileSync(path.join(vault, "ARP.md"))).toEqual(gbk);
});

test("only the page the learner sees is written", async () => {
  const { send, page, disk } = await linked();
  const base = page("ARP", "二");
  page("ARP", "AI 刚改的");
  await expect(send("b", "ARP", { path: PLACE, base })).rejects.toThrow(code("note_changed"));
  await expect(send("b", "none", { path: PLACE, base })).rejects.toThrow(code("note_missing"));
  expect(disk(PLACE)).toBe("一");
});

test("written to another place, a page belongs there, and the old file stays", async () => {
  const { send, folder, page, disk } = await linked();
  await send("b", "ARP", { path: "别处\\新.md", base: page("ARP", "二") });
  expect([disk(PLACE), disk("别处/新.md")]).toEqual(["一", "二"]);
  expect(await folder.view("b")).toMatchObject({ links: [{ path: "别处/新.md", state: "same" }], lastFolder: "别处" });
});

test("two pages of a book do not share a file, but two books may", async () => {
  const { send, take, folder, page, notes } = await linked();
  const base = page("另一页", "x");
  await expect(send("b", "另一页", { path: PLACE, base })).rejects.toThrow(/ARP/);
  await expect(send("b", "另一页", { path: PLACE, base })).rejects.toThrow(code("folder_file_taken"));
  expect(await take("b2", { path: PLACE })).toEqual({ page: "ARP", already: false });
  notes.remove("b", "ARP");
  await send("b", "另一页", { path: PLACE, base, seen: (await folder.there(PLACE))?.version ?? null });
});

test("the other text can take the place of the page, and the page is kept", async () => {
  const { adopt, folder, page, put, notes, kept, state } = await linked();
  const base = page("ARP", "这边");
  put(PLACE, "\uFEFF那边\r\n");
  const seen = (await folder.there(PLACE))?.version ?? "";
  for (const wrong of [{ base: "0".repeat(64), seen }, { base, seen: "0".repeat(64) }]) await expect(adopt("b", "ARP", { path: PLACE, ...wrong })).rejects.toThrow(code("seen" in wrong && wrong.seen === seen ? "note_changed" : "folder_file_changed"));
  expect(notes.read("b", "ARP").text).toBe("这边");
  await adopt("b", "ARP", { path: PLACE, base, seen });
  expect(notes.read("b", "ARP").text).toBe("\uFEFF那边\r\n");
  expect(kept()).toContain("这边");
  expect(await state()).toEqual(["same"]);
});

test("a file is taken byte for byte, changed in one place and written back", async () => {
  const { send, take, put, notes, disk } = await withFolder();
  put(PLACE, "\uFEFF---\r\ntags: [网络]\r\n---\r\n见 [[TCP]]\r\n");
  expect(await take("b", { path: PLACE })).toEqual({ page: "ARP", already: false });
  const { text, version } = notes.read("b", "ARP");
  expect(text).toBe(disk(PLACE));
  await send("b", "ARP", { path: PLACE, base: notes.save("b", "ARP", { text: text.replace("见", "参见"), base: version }).version });
  expect(disk(PLACE)).toBe("\uFEFF---\r\ntags: [网络]\r\n---\r\n参见 [[TCP]]\r\n");
});

test("a file taken before opens the page it became; one of the same name gets a number", async () => {
  const { take, put, page, notes } = await withFolder();
  page("arp", "我的");
  put(PLACE, "一");
  put("组成/ARP.md", "二");
  expect((await take("b", { path: PLACE })).page).toBe("ARP 2");
  expect((await take("b", { path: "组成/ARP.md" })).page).toBe("ARP 3");
  notes.rename("b", "ARP 2", "网络的 ARP");
  expect(await take("b", { path: PLACE })).toEqual({ page: "网络的 ARP", already: true });
  expect(notes.read("b", "arp").text).toBe("我的");
});

test("what cannot be taken says why and leaves no page", async () => {
  const { take, put, vault, notes } = await withFolder();
  fs.writeFileSync(path.join(vault, "gbk.md"), Buffer.from([0xc4, 0xe3]));
  put("big.md", "x".repeat(2 * 1024 * 1024 + 1));
  await expect(take("b", { path: "gbk.md" })).rejects.toThrow(code("file_not_text"));
  await expect(take("b", { path: "big.md" })).rejects.toThrow(code("file_too_large"));
  await expect(take("b", { path: "none.md" })).rejects.toThrow(code("folder_file_missing"));
  expect(notes.list("b")).toEqual([]);
});

test("a link follows a new name, ends with the page, and leaves the file alone", async () => {
  const { folder, notes, page, disk } = await linked();
  notes.rename("b", "ARP", "地址解析");
  expect((await folder.view("b")).links).toMatchObject([{ page: "地址解析", path: PLACE, state: "same" }]);
  notes.remove("b", "地址解析");
  expect(disk(PLACE)).toBe("一");
  page("地址解析", "新的一页");
  expect((await folder.view("b")).links).toEqual([]);
});

test("the folder is remembered, checked, and can be changed or given up", async () => {
  const { send, folder, data, vault, home, db, workspaces, library, state } = await linked();
  expect((await new NoteFolderService({ library, workspaces, links: new NoteLinks(db), dataDir: data }).view("b")).folder).toBe(fs.realpathSync.native(vault));
  await expect(folder.setFolder(data)).rejects.toThrow(code("bad_note_folder"));
  expect((await folder.view("b")).folder).toBe(fs.realpathSync.native(vault));
  const other = path.join(home, "搬走后");
  fs.cpSync(vault, other, { recursive: true });
  await folder.setFolder(other);
  expect(await state()).toEqual(["same"]);
  await folder.setFolder(null);
  expect(await folder.view("b")).toMatchObject({ folder: null, problem: null, links: [] });
  await expect(folder.find("a")).rejects.toThrow(code("note_folder_unset"));
  await expect(send("b", "ARP", { path: PLACE, base: "0".repeat(64) })).rejects.toThrow(code("note_folder_unset"));
});

test("a page is found by its file, however the ending is written", async () => {
  const { send, adopt, folder, workspaces, disk } = await withFolder();
  const version = workspaces.of("b").save("notes/ARP.MD", "一");
  await send("b", "ARP", { path: "ARP.md", base: version });
  expect((await folder.view("b")).links).toMatchObject([{ page: "ARP", state: "same" }]);
  await adopt("b", "ARP", { path: "ARP.md", base: version, seen: version });
  expect(disk("ARP.md")).toBe("一");
  expect(workspaces.of("b").list().map(({ name }) => name)).toEqual(["notes/ARP.MD"]);
});

test("a folder that cannot be used is told of even when no page belongs there", async () => {
  const { folder, vault } = await withFolder();
  fs.rmSync(vault, { recursive: true });
  expect((await folder.view("b")).problem).toMatch(/打不开笔记文件夹/);
});

test("a folder that has come to lead into the data of WL is not used", async () => {
  const { send, folder, vault, data, page, workspaces } = await linked();
  const base = page("ARP", "二");
  fs.renameSync(vault, `${vault} 搬走`);
  fs.symlinkSync(path.join(data, "workspaces"), vault, "junction");
  const before = workspaces.of("b").list();
  await expect(send("b", "ARP", { path: "x.md", base })).rejects.toThrow(code("bad_note_folder"));
  await expect(folder.find("ARP")).rejects.toThrow(code("bad_note_folder"));
  expect(await folder.view("b")).toMatchObject({ links: [], problem: expect.stringMatching(/WL/) as string });
  expect(workspaces.of("b").list()).toEqual(before);
});

/** A page whose file another program holds until `release` is called. */
async function held() {
  const all = await linked();
  const real = fs.renameSync;
  let busy = true;
  let met: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => { met = resolve; });
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (busy && String(to).includes("我的 库")) { met(); throw Object.assign(new Error("held"), { code: "EBUSY" }); }
    real(from, to);
  });
  onTestFinished(() => { vi.restoreAllMocks(); });
  const base = all.page("ARP", "二");
  all.page("别的", "x");
  return { ...all, base, waiting, release: () => { busy = false; } };
}

test("while its file is held a page is neither renamed, removed nor written elsewhere, and nobody takes its places", async () => {
  const { send, take, folder, notes, page, put, base, waiting, release } = await held();
  put("新.md", "占着");
  const sending = send("b", "ARP", { path: "新.md", base, seen: (await folder.there("新.md"))?.version ?? null });
  await waiting;
  expect(() => notes.rename("b", "ARP", "改名")).toThrow(code("folder_writing"));
  expect(() => notes.remove("b", "ARP")).toThrow(code("folder_writing"));
  await expect(send("b", "ARP", { path: "再一处.md", base })).rejects.toThrow(code("folder_writing"));
  await expect(take("b", { path: "新.md" })).rejects.toThrow(code("folder_writing"));
  expect(await take("b", { path: PLACE })).toEqual({ page: "ARP", already: true });
  notes.rename("b", "别的", "别的 2");   // other pages go on
  notes.remove("b", "别的 2");
  page("新的", "x");
  release();
  await sending;
  expect((await folder.view("b")).links).toEqual([{ page: "ARP", path: "新.md", state: "same" }]);
  notes.rename("b", "ARP", "改名");
  expect((await folder.view("b")).links).toMatchObject([{ page: "改名" }]);
});

test("a file that stays held leaves the old link, and the page free", async () => {
  const { send, folder, notes, base, disk } = await held();
  await expect(send("b", "ARP", { path: "新.md", base })).rejects.toThrow(code("folder_file_busy"));
  expect((await folder.view("b")).links).toEqual([{ page: "ARP", path: PLACE, state: "newer_here" }]);
  expect([disk("新.md"), disk(PLACE)]).toEqual([null, "一"]);
  notes.remove("b", "ARP");
});

test("a drive that does not answer holds up nothing and is asked only once", async () => {
  const { folder, page } = await linked();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const real = vi.spyOn(fs.promises, "realpath").mockImplementation(() => new Promise(() => undefined));
  onTestFinished(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const views = [folder.view("b"), folder.view("b")];
  page("另一页", "照常");
  await vi.advanceTimersByTimeAsync(3000);
  for (const view of await Promise.all(views)) expect(view.problem).toMatch(/打不开笔记文件夹/);
  expect(real).toHaveBeenCalledTimes(1);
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
  expect((await folder.view("b")).links).toMatchObject([{ page: "ARP", state: "same" }]);
  const unlink = vi.spyOn(fs, "rmSync").mockImplementation(() => { throw new Error("open elsewhere"); });
  expect(() => notes.remove("b", "ARP")).toThrow();
  unlink.mockRestore();
  const move = vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("open elsewhere"); });
  expect(() => notes.rename("b", "ARP", "B")).toThrow();
  move.mockRestore();
  expect((await folder.view("b")).links).toMatchObject([{ page: "ARP", state: "same" }]);
  workspaces.of("b").remove("notes/ARP.md");   // by something that knows of no links
  notes.save("b", "ARP", { text: "新的一页", base: null });
  expect((await folder.view("b")).links).toEqual([]);
});

test("the last choice of a folder counts, however long an earlier one takes to check", async () => {
  const { folder, vault } = await withFolder({ chosen: false });
  const real = fs.promises.realpath;
  let answer: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => { answer = resolve; });
  vi.spyOn(fs.promises, "realpath").mockImplementation((async (at: string) => { await slow; return real(at); }) as unknown as typeof real);
  onTestFinished(() => { vi.restoreAllMocks(); });
  const earlier = folder.setFolder(vault);
  await folder.setFolder(null);
  answer();
  await earlier;
  expect((await folder.view("b")).folder).toBeNull();
});

test("a page whose new name cannot be stored keeps the old one, and its link", async () => {
  const { notes, folder, db } = await linked();
  const real = db.exec.bind(db);
  const exec = vi.spyOn(db, "exec").mockImplementation((sql) => { if (sql === "COMMIT") throw new Error("disk full"); real(sql); });
  expect(() => notes.rename("b", "ARP", "B")).toThrow("disk full");
  exec.mockRestore();
  expect(notes.list("b").map(({ name }) => name)).toEqual(["ARP"]);
  expect((await folder.view("b")).links).toMatchObject([{ page: "ARP", state: "same" }]);
});

test("nothing goes to or comes from another folder than the one the learner has seen", async () => {
  const { folder, home, vault, page, notes } = await linked();
  const seen = (await folder.view("b")).folder ?? "";
  const other = path.join(home, "另一个库");
  fs.cpSync(vault, other, { recursive: true });
  await folder.setFolder(other);
  const base = page("ARP", "二");
  const version = (await folder.there(PLACE))?.version ?? "";
  await expect(folder.send("b", "ARP", { folder: seen, path: PLACE, base, seen: version })).rejects.toThrow(code("note_folder_changed"));
  await expect(folder.adopt("b", "ARP", { folder: seen, path: PLACE, base, seen: version })).rejects.toThrow(code("note_folder_changed"));
  await expect(folder.take("b", { folder: seen, path: PLACE })).rejects.toThrow(code("note_folder_changed"));
  expect(fs.readFileSync(path.join(other, PLACE), "utf8")).toBe("一");
  expect(notes.read("b", "ARP").text).toBe("二");
});

test("when the link cannot be stored, the page is as it was before", async () => {
  const { take, adopt, folder, notes, page, put, db } = await linked();
  put("新.md", "新的");
  put(PLACE, "那边");
  const base = page("ARP", "二");
  const seen = (await folder.there(PLACE))?.version ?? "";
  const real = db.exec.bind(db);
  const exec = vi.spyOn(db, "exec").mockImplementation((sql) => { if (sql === "COMMIT") throw new Error("disk full"); real(sql); });
  await expect(take("b", { path: "新.md" })).rejects.toThrow("disk full");
  await expect(adopt("b", "ARP", { path: PLACE, base, seen })).rejects.toThrow("disk full");
  expect(() => notes.remove("b", "ARP")).toThrow("disk full");
  expect(() => notes.save("b", "另一页", { text: "x", base: null })).toThrow("disk full");
  exec.mockRestore();
  expect(notes.list("b").map(({ name }) => name)).toEqual(["ARP"]);
  expect(notes.read("b", "ARP").text).toBe("二");
  expect((await folder.view("b")).links).toMatchObject([{ page: "ARP", path: PLACE, state: "both_changed" }]);
});

test("a file taken before opens its page even when it can no longer be read", async () => {
  const { take, vault } = await linked();
  fs.writeFileSync(path.join(vault, PLACE), Buffer.from([0xc4, 0xe3]));
  expect(await take("b", { path: PLACE })).toEqual({ page: "ARP", already: true });
});

test("names that differ only in case are one file or two, as the drive has it", async () => {
  const { take, put, vault, disk } = await linked();
  put("网络/arp.md", "小写");
  const two = fs.readdirSync(path.join(vault, "网络")).length === 2;
  expect((await take("b", { path: "网络/arp.md" })).already).toBe(!two);
  expect(disk(PLACE)).toBe(two ? "一" : "小写");
});

test("the states and the folder they are about belong together, also when it is changed meanwhile", async () => {
  const { folder, home, vault } = await linked();
  const other = path.join(home, "另一个库");
  fs.mkdirSync(other);
  const real = fs.promises.realpath;
  let answer: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => { answer = resolve; });
  vi.spyOn(fs.promises, "realpath").mockImplementation((async (at: string) => { if (at === fs.realpathSync.native(vault)) await slow; return real(at); }) as unknown as typeof real);
  onTestFinished(() => { vi.restoreAllMocks(); });
  const viewing = folder.view("b");
  await folder.setFolder(other);
  answer();
  expect(await viewing).toMatchObject({ folder: fs.realpathSync.native(other), links: [{ state: "gone" }] });
});

test.runIf(process.platform === "win32")("on Windows a missing file has no second name either", async () => {
  const { send, page, vault } = await linked();
  fs.rmSync(path.join(vault, PLACE));
  await expect(send("b", "另一页", { path: "网络/arp.md", base: page("另一页", "x") })).rejects.toThrow(code("folder_file_taken"));
});

test("looking changes nothing in the folder", async () => {
  const { folder, vault, page } = await linked();
  page("ARP", "二");
  const before = fs.statSync(path.join(vault, PLACE)).mtimeMs;
  const write = vi.spyOn(fs, "writeFileSync");
  await folder.view("b");
  await folder.find("ARP");
  await folder.there(PLACE);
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
