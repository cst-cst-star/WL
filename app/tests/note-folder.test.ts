import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { NoteFolder } from "../server/adapters/note-folder.ts";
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

test("a folder is taken only when it exists and lies apart from the data of WL", () => {
  const home = tempDir();
  const data = path.join(home, "数据");
  for (const name of ["数据/workspaces", "库", "数据2", "外/数据"]) fs.mkdirSync(path.join(home, name), { recursive: true });
  fs.writeFileSync(path.join(home, "file"), "x");
  expect(NoteFolder.check(path.join(home, "库"), data)).toBe(fs.realpathSync(path.join(home, "库")));
  expect(NoteFolder.check(` ${path.join(home, "数据2")} `, data)).toBe(fs.realpathSync(path.join(home, "数据2")));
  for (const wrong of ["库", "", path.join(home, "none"), path.join(home, "file"), data, path.join(data, "workspaces"), home, path.join(home, "外", "..")]) {
    expect(() => NoteFolder.check(wrong, data), wrong).toThrow(code("bad_note_folder"));
  }
});

test("the chosen folder may itself be a link, but not one into the data of WL", () => {
  const home = tempDir();
  for (const name of ["真的", "data"]) fs.mkdirSync(path.join(home, name));
  fs.symlinkSync(path.join(home, "真的"), path.join(home, "link"), "junction");
  fs.symlinkSync(path.join(home, "data"), path.join(home, "trap"), "junction");
  const folder = new NoteFolder(NoteFolder.check(path.join(home, "link"), path.join(home, "data")));
  fs.writeFileSync(path.join(home, "真的", "a.md"), "一");
  expect(folder.read("a.md")?.text).toBe("一");
  expect(() => NoteFolder.check(path.join(home, "trap"), path.join(home, "data"))).toThrow(code("bad_note_folder"));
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

test("a search lets other work go on, and ends when the folder is slow", async () => {
  const { folder, put } = setup();
  put("a/b/c.md", "x");
  const real = fs.promises.readdir;
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(fs.promises, "readdir").mockImplementation((async (at: string, options: { withFileTypes: true }) => { now += 4000; return real(at, options); }) as unknown as typeof real);
  onTestFinished(() => { vi.restoreAllMocks(); });
  expect(await folder.find("")).toEqual({ files: [], folders: ["a", "a/b"], more: true });
});
