import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { NoteFolder, NoteFolders, samePlace } from "../server/adapters/note-folder.ts";
import { tempDir } from "./fixtures/temp.ts";

const code = (name: string): unknown => expect.objectContaining({ code: name });
type Rename = (from: string, to: string) => void;

function setup(rename?: Rename) {
  const dir = path.join(tempDir(), "我的 库");
  fs.mkdirSync(dir);
  const put = (name: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  };
  return { dir, put, disk: (name: string) => fs.readFileSync(path.join(dir, name), "utf8"), folder: rename ? new NoteFolder(dir, rename) : new NoteFolder(dir) };
}
/** Fails as Windows does while another program holds the file. */
const busy = (kind: string) => { throw Object.assign(new Error("held"), { code: kind }); };

test("a folder is taken only when it exists and lies apart from the data of WL", async () => {
  const home = tempDir();
  const data = path.join(home, "数据");
  for (const name of ["数据/workspaces", "库", "数据2", "外/数据"]) fs.mkdirSync(path.join(home, name), { recursive: true });
  fs.writeFileSync(path.join(home, "file"), "x");
  expect(await new NoteFolders(data).check(path.join(home, "库"))).toBe(fs.realpathSync.native(path.join(home, "库")));
  expect(await new NoteFolders(data).check(` ${path.join(home, "数据2")} `)).toBe(fs.realpathSync.native(path.join(home, "数据2")));
  for (const wrong of ["库", "", path.join(home, "none"), path.join(home, "file"), data, path.join(data, "workspaces"), home, path.join(home, "外", "..")]) {
    await expect(new NoteFolders(data).check(wrong), wrong).rejects.toThrow(code("bad_note_folder"));
  }
});

test("the chosen folder may itself be a link, but not one into the data of WL", async () => {
  const home = tempDir();
  for (const name of ["真的", "data"]) fs.mkdirSync(path.join(home, name));
  fs.symlinkSync(path.join(home, "真的"), path.join(home, "link"), "junction");
  fs.symlinkSync(path.join(home, "data"), path.join(home, "trap"), "junction");
  const folder = await new NoteFolders(path.join(home, "data")).open(path.join(home, "link"));
  fs.writeFileSync(path.join(home, "真的", "a.md"), "一");
  expect(folder.read("a.md")?.text).toBe("一");
  await expect(new NoteFolders(path.join(home, "data")).check(path.join(home, "trap"))).rejects.toThrow(code("bad_note_folder"));
});

test.each(["../a.md", "a/../../b.md", "/etc/a.md", "C:\\a.md", "C:a.md", "..\\a.md", ".obsidian/a.md", "a/.b/c.md", ".md", "a.txt", "a", "", "a//b.md", "CON.md", "link/a.md", "link.md", `${"长".repeat(500)}.md`])("%j is refused", async (name) => {
  const { dir, folder } = setup();
  const outside = tempDir();
  fs.writeFileSync(path.join(outside, "a.md"), "外面");
  fs.symlinkSync(outside, path.join(dir, "link"), "junction");
  fs.symlinkSync(outside, path.join(dir, "link.md"), "junction");
  expect(() => folder.read(name)).toThrow(code("outside_note_folder"));
  expect(() => folder.versionOf(name)).toThrow(code("outside_note_folder"));
  await expect(folder.replace(name, "x", null)).rejects.toThrow(code("outside_note_folder"));
  expect(fs.readdirSync(outside)).toEqual(["a.md"]);
  expect(fs.readFileSync(path.join(outside, "a.md"), "utf8")).toBe("外面");
});

test("a file is read as it is, and written byte for byte into folders that may be new", async () => {
  const { folder, put, disk } = setup();
  put("网络/ARP 协议.md", "\uFEFF一\r\n");
  const found = folder.read("网络/ARP 协议.md");
  expect(found).toMatchObject({ path: "网络/ARP 协议.md", text: "\uFEFF一\r\n" });
  expect(folder.versionOf("网络\\ARP 协议.md")).toBe(found?.version);
  expect([folder.read("none.md"), folder.versionOf("none/none.md")]).toEqual([null, null]);
  const version = await folder.replace("新/子/x.md", "\uFEFF二\r\n", null);
  expect(disk("新/子/x.md")).toBe("\uFEFF二\r\n");
  expect(folder.versionOf("新/子/x.md")).toBe(version);
  expect(await folder.replace("新/子/x.md", "三", version)).not.toBe(version);
  expect(disk("新/子/x.md")).toBe("三");
});

test("what is no text or too large is not read", async () => {
  const { folder, dir, put } = setup();
  fs.writeFileSync(path.join(dir, "gbk.md"), Buffer.from([0xc4, 0xe3]));
  put("big.md", "x".repeat(2 * 1024 * 1024 + 1));
  expect(() => folder.read("gbk.md")).toThrow(code("file_not_text"));
  expect(() => folder.read("big.md")).toThrow(code("file_too_large"));
  expect(folder.versionOf("big.md")).toMatch(/^[0-9a-f]{64}$/);
  await expect(folder.replace("new.md", "x".repeat(2 * 1024 * 1024 + 1), null)).rejects.toThrow(code("file_too_large"));
  expect(fs.existsSync(path.join(dir, "new.md"))).toBe(false);
});

test("files are found by any part of their path; hidden folders, links and other kinds are left out", async () => {
  const { folder, put, dir } = setup();
  for (const name of ["网络/ARP.md", "网络/arp 缓存.MD", "组成/arp.txt", ".obsidian/arp.md", "组成/.trash/arp.md", "TCP.md"]) put(name, "x");
  fs.symlinkSync(path.join(dir, "网络"), path.join(dir, "link"), "junction");
  expect(await folder.find("Arp 网络")).toEqual({ files: ["网络/ARP.md", "网络/arp 缓存.MD"], folders: ["组成", "网络"].toSorted(), more: false });
  expect((await folder.find("")).files.toSorted()).toEqual(["TCP.md", "网络/ARP.md", "网络/arp 缓存.MD"].toSorted());
});

test("only the first fifty are listed, and there is a word about the rest", async () => {
  const { folder, put } = setup();
  for (let i = 0; i < 51; i++) put(`n${String(i).padStart(2, "0")}.md`, "x");
  expect(await folder.find("n")).toMatchObject({ more: true });
  expect((await folder.find("n")).files).toHaveLength(50);
  expect(await folder.find("n0")).toMatchObject({ more: false });
});

test("a file that is not as expected is left alone", async () => {
  const { folder, put, disk, dir } = setup();
  put("a.md", "那边");
  for (const expected of [null, "0".repeat(64)]) await expect(folder.replace("a.md", "这边", expected)).rejects.toThrow(code("folder_file_changed"));
  await expect(folder.replace("新/b.md", "这边", "0".repeat(64))).rejects.toThrow(code("folder_file_changed"));
  expect(disk("a.md")).toBe("那边");
  expect(fs.readdirSync(dir)).toEqual(["a.md"]);
});

test("a file another program holds for a moment is written all the same", async () => {
  const rename = vi.fn<Rename>(fs.renameSync).mockImplementationOnce(() => busy("EPERM")).mockImplementationOnce(() => busy("EBUSY"));
  const { folder, put, disk, dir } = setup(rename);
  put("a.md", "旧");
  await folder.replace("a.md", "新", folder.versionOf("a.md"));
  expect(rename).toHaveBeenCalledTimes(3);
  expect(disk("a.md")).toBe("新");
  expect(fs.readdirSync(dir)).toEqual(["a.md"]);
});

test("a file that changes while it is held is not overwritten", async () => {
  const rename = vi.fn<Rename>(fs.renameSync).mockImplementationOnce((_from, to) => { fs.writeFileSync(to, "刚写的"); busy("EACCES"); });
  const { folder, put, disk, dir } = setup(rename);
  put("a.md", "旧");
  await expect(folder.replace("a.md", "新", folder.versionOf("a.md"))).rejects.toThrow(code("folder_file_changed"));
  expect(disk("a.md")).toBe("刚写的");
  expect(fs.readdirSync(dir)).toEqual(["a.md"]);
});

test("a file that stays held is given up after a second, and one that cannot be written at once", async () => {
  const held = setup(() => busy("EBUSY"));
  held.put("a.md", "旧");
  const start = performance.now();
  await expect(held.folder.replace("a.md", "新", held.folder.versionOf("a.md"))).rejects.toThrow(code("folder_file_busy"));
  expect(performance.now() - start).toBeGreaterThan(800);
  expect(performance.now() - start).toBeLessThan(4000);
  expect([held.disk("a.md"), fs.readdirSync(held.dir)]).toEqual(["旧", ["a.md"]]);
  const full = setup(() => busy("ENOSPC"));
  await expect(full.folder.replace("a.md", "新", null)).rejects.toThrow(code("note_folder_failed"));
  expect(fs.readdirSync(full.dir)).toEqual([]);
});

test("a folder that is not there is not mistaken for one without the file", async () => {
  const { folder, dir } = setup();
  fs.rmdirSync(dir);
  for (const attempt of [() => folder.read("a.md"), () => folder.versionOf("a.md")]) expect(attempt).toThrow(code("note_folder_missing"));
  await expect(folder.find("a")).rejects.toThrow(code("note_folder_missing"));
  await expect(folder.replace("a.md", "x", null)).rejects.toThrow(code("note_folder_missing"));
  expect(fs.existsSync(dir)).toBe(false);
});

test("a folder that may not be read is told of; one inside it is only left out", async () => {
  const { folder, put, dir } = setup();
  put("a.md", "x");
  put("锁/b.md", "x");
  const real = fs.promises.readdir;
  let closed = path.join(dir, "锁");
  vi.spyOn(fs.promises, "readdir").mockImplementation(((at: string, options: { withFileTypes: true }) =>
    at === closed ? Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })) : real(at, options)) as unknown as typeof real);
  onTestFinished(() => { vi.restoreAllMocks(); });
  expect(await folder.find("")).toEqual({ files: ["a.md"], folders: ["锁"], more: true });
  closed = dir;
  await expect(folder.find("")).rejects.toThrow(code("note_folder_failed"));
});

test("a search ends after five seconds, whatever the drive does", async () => {
  const { folder, put, dir } = setup();
  put("a.md", "x");
  put("慢/b.md", "x");
  const real = fs.promises.readdir;
  let stuck = path.join(dir, "慢");
  let reached: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => { reached = resolve; });
  vi.spyOn(fs.promises, "readdir").mockImplementation(((at: string, options: { withFileTypes: true }) =>
    at === stuck ? (reached(), new Promise(() => undefined)) : real(at, options)) as unknown as typeof real);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const partly = folder.find("");
  await waiting;
  await vi.advanceTimersByTimeAsync(5000);
  expect(await partly).toEqual({ files: ["a.md"], folders: ["慢"], more: true });
  stuck = dir;
  const nothing = expect(folder.find("")).rejects.toThrow(code("note_folder_missing"));
  await vi.advanceTimersByTimeAsync(5000);
  await nothing;
});

test("a search looks at twenty thousand entries and no more", async () => {
  const { folder } = setup();
  const entry = (name: string) => ({ name, isDirectory: () => false, isFile: () => true });
  vi.spyOn(fs.promises, "readdir").mockResolvedValue([...Array.from({ length: 20_000 }, (_, i) => entry(`${i}.txt`)), entry("last.md")] as never);
  onTestFinished(() => { vi.restoreAllMocks(); });
  expect(await folder.find("last")).toEqual({ files: [], folders: [], more: true });
});

test("two spellings are one place only where the system says so", () => {
  expect(["win32", "darwin", "linux"].map((system) => samePlace("Net/ARP.md", "net/arp.md", system))).toEqual([true, true, false]);
  expect(["win32", "linux"].map((system) => samePlace("网络/ARP.md", "网络/ARP.md", system))).toEqual([true, true]);
  expect(samePlace("ARP.md", "ARP2.md", "win32")).toBe(false);
});
