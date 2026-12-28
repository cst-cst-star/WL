import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { Workspaces } from "../server/adapters/workspace.ts";
import { tempDir, writeFile } from "./fixtures/temp.ts";

const code = (name: string): unknown => expect.objectContaining({ code: name });

function setup() {
  const dir = tempDir();
  const workspaces = new Workspaces(path.join(dir, "workspaces"), path.join(dir, "file-versions"));
  return { dir, workspaces, space: workspaces.of("book-1") };
}

test.each(["../a.txt", "a/../../b", "/etc/x", "C:\\x.txt", "C:x", "\\\\host\\share\\x", "..\\a", "a.txt:b", "CON", "con.txt", "dir/NUL.html", "a.", "a ", "", ".",
  "a\0b", "a//b", "x".repeat(300)])("%j is refused", (name) => {
  const { dir, space } = setup();
  expect(() => space.write(name, "x")).toThrow(code("outside_workspace"));
  expect(() => space.read(name)).toThrow(code("outside_workspace"));
  expect(space.freeze(name)).toBeNull();
  expect(fs.existsSync(path.join(dir, "a.txt"))).toBe(false);
});

test("files in folders are written, listed by name and read again", () => {
  const { space, workspaces } = setup();
  expect(space.list()).toEqual([]);
  space.write("图/过程.html", "<p>一</p>");
  space.write("./b.md", "b");
  space.write("图\\二.md", "二");
  expect(space.list()).toEqual([{ name: "b.md", bytes: 1 }, { name: "图/二.md", bytes: 3 }, { name: "图/过程.html", bytes: 10 }]);
  expect(space.read("图/过程.html")).toBe("<p>一</p>");
  expect(fs.readFileSync(path.join(space.folder, "图", "过程.html"), "utf8")).toBe("<p>一</p>");
  expect(workspaces.of("book-2").list()).toEqual([]);
});

test("an earlier version stays after the file is written again", () => {
  const { space, workspaces } = setup();
  const first = space.write("a.html", "旧");
  const second = space.write("a.html", "新");
  expect(first.version).not.toBe(second.version);
  expect(workspaces.version(first.version)?.toString()).toBe("旧");
  expect(space.freeze("a.html")).toEqual(second);
  expect(space.freeze("none.html")).toBeNull();
  expect(workspaces.version("0".repeat(64))).toBeNull();
  expect(workspaces.version("../../wl.db")).toBeNull();
});

test("a link that leads out of the workspace is not followed", () => {
  const { dir, space } = setup();
  const secret = writeFile(dir, "secret.txt", "秘密");
  fs.mkdirSync(space.folder, { recursive: true });
  fs.symlinkSync(dir, path.join(space.folder, "out"), "junction");
  expect(() => space.read("out/secret.txt")).toThrow(code("outside_workspace"));
  expect(() => space.write("out/secret.txt", "x")).toThrow(code("outside_workspace"));
  expect(() => space.write("out/new/a.txt", "x")).toThrow(code("outside_workspace"));
  if (process.platform !== "win32") {   // Windows lets only administrators link to a file
    fs.symlinkSync(secret, path.join(space.folder, "file.txt"));
    expect(() => space.write("file.txt", "x")).toThrow(code("outside_workspace"));
    expect(space.freeze("file.txt")).toBeNull();
  }
  expect(space.list()).toEqual([]);
  expect(fs.readFileSync(secret, "utf8")).toBe("秘密");
});

test("what cannot be read or written says why", () => {
  const { space } = setup();
  expect(() => space.read("none.md")).toThrow(code("workspace_file_missing"));
  expect(() => space.write("big.txt", "x".repeat(2 * 1024 * 1024 + 1))).toThrow(code("file_too_large"));
  space.write("folder/a.md", "a");
  expect(() => space.write("folder", "x")).toThrow(code("outside_workspace"));
  expect(() => space.read("folder")).toThrow(code("workspace_file_missing"));
  expect(() => space.write("folder/a.md/b.md", "x")).toThrow(code("outside_workspace"));
  fs.writeFileSync(path.join(space.folder, "p.png"), Buffer.from([0x89, 0x50, 0xff, 0]));
  expect(() => space.read("p.png")).toThrow(code("file_not_text"));
  expect(space.freeze("p.png")).toMatchObject({ name: "p.png" });
});

test("writing replaces a file instead of changing one that is shared with another folder", () => {
  const { dir, space } = setup();
  const outside = writeFile(dir, "mine.txt", "我的");
  fs.mkdirSync(space.folder, { recursive: true });
  fs.linkSync(outside, path.join(space.folder, "a.txt"));
  space.write("a.txt", "新");
  expect(space.read("a.txt")).toBe("新");
  expect(fs.readFileSync(outside, "utf8")).toBe("我的");
  expect(space.list().map(({ name }) => name)).toEqual(["a.txt"]);
});

test("a file changes only after its new version is kept", () => {
  const { dir, space } = setup();
  space.save("a.md", "旧");
  writeFile(dir, "file-versions", "in the way");   // no version can be kept
  expect(() => space.write("a.md", "新")).toThrow(code("store_failed"));
  expect(space.read("a.md")).toBe("旧");
});

test("a file that is too large is refused before it is read", () => {
  const { space } = setup();
  space.write("a.txt", "x");
  fs.truncateSync(path.join(space.folder, "a.txt"), 3 * 1024 ** 3);   // sparse: takes no room, and is more than Node reads at once
  expect(() => space.read("a.txt")).toThrow(code("file_too_large"));
  expect(space.freeze("a.txt")).toBeNull();
});

test.each(["the folder of the book", "the folder of all workspaces"])("%s must not be a link: it is refused, not shown as empty", (which) => {
  const { dir, space } = setup();
  const ofBook = which === "the folder of the book";
  const link = ofBook ? space.folder : path.dirname(space.folder);
  const outside = path.join(dir, "outside");
  const reached = ofBook ? outside : path.join(outside, "book-1");   // where the workspace would really lie
  fs.mkdirSync(reached, { recursive: true });
  fs.writeFileSync(path.join(reached, "a.txt"), "秘密");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(outside, link, "junction");
  const looked = vi.spyOn(fs, "readdirSync");
  try {
    expect(() => space.list()).toThrow(code("workspace_is_link"));
    expect(looked).not.toHaveBeenCalled();
  } finally { looked.mockRestore(); }
  expect(() => space.write("a.txt", "x")).toThrow(code("workspace_is_link"));
  expect(() => space.read("a.txt")).toThrow(code("workspace_is_link"));
  expect(space.freeze("a.txt")).toBeNull();
  expect(fs.readFileSync(path.join(reached, "a.txt"), "utf8")).toBe("秘密");
});

test("a name may be 150 characters long and no longer", () => {
  const { space } = setup();
  const name = `${"长".repeat(20)}/${"x".repeat(129)}`;
  space.write(name, "x");
  expect(space.list().map((file) => file.name)).toEqual([name]);
  expect(() => space.write(`${name}x`, "x")).toThrow(code("outside_workspace"));
});
