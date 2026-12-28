import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { Workspaces } from "../server/adapters/workspace.ts";
import { WlError } from "../server/errors.ts";
import { NotesService } from "../server/notes/service.ts";
import { NO_LINKS } from "./fixtures/links.ts";
import { tempDir } from "./fixtures/temp.ts";

const code = (name: string): unknown => expect.objectContaining({ code: name });

function setup() {
  const dir = tempDir();
  const versions = path.join(dir, "file-versions");
  const workspaces = new Workspaces(path.join(dir, "workspaces"), versions);
  const library = { getBook: (id: string) => {
    if (id !== "b") throw new WlError("data", "book_missing", "找不到这本书。");
    return { id, title: "计算机网络", path: "", sha256: "", pageCount: 9, kind: "text" as const };
  } };
  const kept = () => fs.existsSync(versions) ? fs.readdirSync(versions).map((name) => fs.readFileSync(path.join(versions, name), "utf8")) : [];
  return { workspaces, space: workspaces.of("b"), notes: new NotesService({ library, workspaces, links: NO_LINKS }), kept };
}

test("a page is saved only over the version it was read as", () => {
  const { notes, space, kept } = setup();
  const first = notes.save("b", "ARP", { text: "一", base: null });
  const second = notes.save("b", "ARP", { text: "二", base: first.version });
  expect(notes.read("b", "ARP")).toEqual({ name: "ARP", text: "二", version: second.version, files: [] });
  expect(() => notes.save("b", "ARP", { text: "三", base: first.version })).toThrow(code("note_changed"));
  expect(space.read("notes/ARP.md")).toBe("二");
  expect(kept().toSorted()).toEqual(["三", "二"].toSorted());   // the learner may choose either
  space.remove("notes/ARP.md");
  expect(() => notes.save("b", "ARP", { text: "四", base: second.version })).toThrow(code("note_changed"));
  expect(space.current("notes/ARP.md")).toBeNull();
  expect(kept().toSorted()).toEqual(["三", "二", "四"].toSorted());
});

test("a new page never replaces one that is there", () => {
  const { notes, space } = setup();
  notes.save("b", "网络/ARP", { text: "一", base: null });
  for (const name of ["网络/ARP", "网络/arp"]) expect(() => notes.save("b", name, { text: "二", base: null })).toThrow(code("note_exists"));
  expect(space.read("notes/网络/ARP.md")).toBe("一");
});

test("saving by the learner leaves no old versions behind", () => {
  const { notes, kept } = setup();
  let { version } = notes.save("b", "ARP", { text: "0", base: null });
  for (let i = 1; i <= 20; i++) ({ version } = notes.save("b", "ARP", { text: String(i), base: version }));
  expect(kept()).toEqual([]);
});

test("pages are listed by name with their version; other files are not pages", () => {
  const { notes, space } = setup();
  expect(notes.list("b")).toEqual([]);
  space.write("arp.html", "x");
  space.write("notes/图.svg", "x");
  const { version } = space.write("notes/B.MD", "b");
  const a = notes.save("b", "A", { text: "a", base: null });
  expect(notes.list("b")).toEqual([{ name: "A", version: a.version }, { name: "B", version }]);
  expect(notes.read("b", "B").text).toBe("b");
  expect(notes.save("b", "B", { text: "c", base: version }).text).toBe("c");
  expect(space.list().map(({ name }) => name)).toEqual(["arp.html", "notes/A.md", "notes/B.MD", "notes/图.svg"]);
});

test("a page comes with the files it shows, down to its first and last byte", () => {
  const { notes, space } = setup();
  const file = space.write("arp.html", "x");
  const text = "\uFEFF![过程](arp.html)\r\n[无](none.html)\r\n";
  expect(notes.save("b", "ARP", { text, base: null })).toMatchObject({ text, files: [file] });
  expect(notes.read("b", "ARP").text).toBe(text);
});

test("a page can be renamed and removed", () => {
  const { notes, kept } = setup();
  const { version } = notes.save("b", "ARP", { text: "一", base: null });
  notes.save("b", "TCP", { text: "二", base: null });
  expect(() => notes.rename("b", "ARP", "tcp")).toThrow(code("note_exists"));
  expect(notes.rename("b", "ARP", "arp")).toEqual({ name: "arp", version });
  expect(notes.rename("b", "arp", "网络/ARP 协议").name).toBe("网络/ARP 协议");
  expect(notes.list("b").map(({ name }) => name)).toEqual(["TCP", "网络/ARP 协议"]);
  expect(() => notes.rename("b", "none", "x")).toThrow(code("note_missing"));
  notes.remove("b", "网络/ARP 协议");
  expect(kept()).toEqual(["一"]);
  expect(() => notes.read("b", "网络/ARP 协议")).toThrow(code("note_missing"));
});

test("undoing brings back the page as it was, unless it has changed since", () => {
  const { notes, space } = setup();
  const before = space.write("notes/ARP.md", "\uFEFF我的\r\n").version;
  const after = space.write("notes/ARP.md", "AI 的").version;
  notes.undo("b", "ARP", { before, after });
  expect(notes.read("b", "ARP")).toMatchObject({ text: "\uFEFF我的\r\n", version: before });
  expect(() => notes.undo("b", "ARP", { before, after })).toThrow(code("note_changed"));
  expect(notes.read("b", "ARP").version).toBe(before);
  notes.undo("b", "ARP", { before: null, after: before });
  expect(notes.list("b")).toEqual([]);
  const { version } = notes.save("b", "ARP", { text: "x", base: null });
  expect(() => notes.undo("b", "ARP", { before: "0".repeat(64), after: version })).toThrow(code("not_found"));
  expect(notes.read("b", "ARP").text).toBe("x");
});

test.each(["a:b", "a\\b", "..", "../x", "CON", "x.", "x ", "", "a//b", "/a", "长".repeat(200)])("%j is no name for a page, and the reason fits", (name) => {
  const { notes, space } = setup();
  const { version } = notes.save("b", "ARP", { text: "一", base: null });
  for (const attempt of [() => notes.save("b", name, { text: "x", base: null }), () => notes.rename("b", "ARP", name)]) {
    expect(attempt).toThrow(code("bad_note_name"));
    expect(attempt).not.toThrow(/arp\.html/);
  }
  expect(notes.list("b")).toEqual([{ name: "ARP", version }]);
  expect(space.list()).toHaveLength(1);
});

test("a page that has grown too large is shown, but neither replaced nor removed, because it could not be kept", () => {
  const { notes, space } = setup();
  const { version } = notes.save("b", "ARP", { text: "一", base: null });
  const file = path.join(space.folder, "notes", "ARP.md");
  fs.truncateSync(file, 3 * 1024 * 1024);
  const [listed] = notes.list("b");
  expect(listed?.name).toBe("ARP");
  expect(listed?.version).not.toBe(version);
  for (const attempt of [() => notes.read("b", "ARP"), () => notes.remove("b", "ARP"), () => notes.save("b", "ARP", { text: "二", base: version }),
    () => notes.save("b", "ARP", { text: "二", base: listed?.version ?? "" }),
    () => notes.undo("b", "ARP", { before: null, after: listed?.version ?? "" })]) expect(attempt).toThrow(code("file_too_large"));
  expect(fs.statSync(file).size).toBe(3 * 1024 * 1024);
});

test("a page is found however the case of its name is written", () => {
  const { notes } = setup();
  const { version } = notes.save("b", "ARP", { text: "一", base: null });
  notes.rename("b", "ARP", "arp");
  expect(notes.read("b", "ARP")).toMatchObject({ name: "arp", version });
  expect(notes.save("b", "ARP", { text: "一", base: version }).version).toBe(version);
  notes.undo("b", "ARP", { before: null, after: version });
  expect(notes.list("b")).toEqual([]);
});

test("an undone change can be put back, unless the page has changed since", () => {
  const { notes, space } = setup();
  const before = space.write("notes/ARP.md", "我的").version;
  const after = space.write("notes/ARP.md", "\uFEFFAI 的\r\n").version;
  expect(() => notes.redo("b", "ARP", { before, after })).toThrow(code("note_changed"));   // it was not undone
  notes.undo("b", "ARP", { before, after });
  notes.redo("b", "ARP", { before, after });
  expect(notes.read("b", "ARP")).toMatchObject({ text: "\uFEFFAI 的\r\n", version: after });
  notes.undo("b", "ARP", { before, after });
  notes.save("b", "ARP", { text: "我的，接着写", base: before });
  expect(() => notes.redo("b", "ARP", { before, after })).toThrow(code("note_changed"));
  expect(notes.read("b", "ARP").text).toBe("我的，接着写");
});

test("a page that went away with an undone change can come back, but not over a new one", () => {
  const { notes, space } = setup();
  const after = space.write("notes/网络/ARP.md", "AI 的").version;
  notes.undo("b", "网络/ARP", { before: null, after });
  notes.redo("b", "网络/ARP", { before: null, after });
  expect(notes.read("b", "网络/ARP")).toMatchObject({ text: "AI 的", version: after });
  notes.undo("b", "网络/ARP", { before: null, after });
  notes.save("b", "网络/ARP", { text: "我的", base: null });
  expect(() => notes.redo("b", "网络/ARP", { before: null, after })).toThrow(code("note_changed"));
  expect(notes.read("b", "网络/ARP").text).toBe("我的");
});
