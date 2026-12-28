import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import type { Block, Book, FileRef, Section, Step } from "../shared/contracts.ts";
import { Workspaces } from "../server/adapters/workspace.ts";
import { toolbox, type Environment } from "../server/tutor/tools.ts";
import { tempDir } from "./fixtures/temp.ts";

const book: Book = { id: "b", title: "计算机网络", path: "/secret/b.pdf", sha256: "x", pageCount: 9, kind: "scanned" };
const section = (title: string, startPage: number, endPage: number, level = 1): Section =>
  ({ id: title, bookId: "b", title, level, order: startPage, startPage, endPage, source: "outline" });
const block = (page: number, order: number, text: string, type: Block["type"] = "text"): Block =>
  ({ id: `${page}-${order}`, bookId: "b", page, order, type, bbox: [0, 0, 1, 1], text, parser: "fake" });
const BLOCKS = [block(1, 0, "ARP 协议把 IP 地址解析成 MAC 地址"), block(1, 1, "x^2", "equation"), block(1, 2, "第 1 页", "margin"),
  block(2, 0, "arp 缓存"), block(3, 0, "路由"), block(7, 0, "MAC 地址")];

function setup(over: Partial<Environment> = {}, limits = {}) {
  const dir = tempDir();
  const workspaces = new Workspaces(path.join(dir, "w"), path.join(dir, "v"));
  const workspace = workspaces.of("b");
  const steps: Step[] = [];
  const files: FileRef[] = [];
  const environment: Environment = {
    book, sections: [section("第一章", 1, 4), section("1.1 ARP", 1, 2, 2)], viewing: { section: "1.1 ARP", page: 2, note: null }, workspace,
    blocks: (first, last) => BLOCKS.filter(({ page }) => page >= first && page <= last), ...over,
  };
  const tools = toolbox(environment, { step: (step) => steps.push(step), file: (file) => files.push(file) }, limits);
  const run = (name: string, input: unknown = {}) => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    return tool.run(input);
  };
  return { run, tools, steps, files, workspace, workspaces, dir };
}

test("the contents say what there is and where the learner is", () => {
  const { run, steps } = setup();
  const { text, failed } = run("list_contents");
  expect(failed).toBe(false);
  expect(text).toContain("计算机网络");
  expect(text).toContain("9 pages");
  expect(text).toContain("1-3, 7");
  expect(text).toContain("第一章 (p.1-4)\n  1.1 ARP (p.1-2)");
  expect(text).toMatch(/1\.1 ARP.*page 2/);
  expect(text).not.toContain("/secret");
  expect(steps).toEqual([{ kind: "contents", failed: false }]);
});

test("pages are read with their numbers, formulas marked, and unparsed ones named", () => {
  const { run, steps } = setup();
  const { text } = run("read_pages", { from: 1, to: 4 });
  expect(text).toContain("[p.1]\nARP 协议把 IP 地址解析成 MAC 地址\n$$\nx^2\n$$");
  expect(text).not.toContain("第 1 页");
  expect(text).toContain("[p.4]\n(no text: this page has not been parsed)");
  expect(run("read_pages", { from: 3, to: 2 })).toMatchObject({ failed: true });
  expect(run("read_pages", { from: 8, to: 10 }).text).toContain("9");
  expect(steps.map((step) => step.failed)).toEqual([false, true, true]);
  expect(steps[0]).toEqual({ kind: "pages", from: 1, to: 4, failed: false });
});

test("the book is searched for paragraphs that hold every word, whatever their case", () => {
  const { run, steps } = setup();
  expect(run("search_book", { words: "ARP" }).text).toMatch(/2 paragraphs[\s\S]*\[p\.1\][\s\S]*\[p\.2\] arp 缓存/);
  expect(run("search_book", { words: "mac arp" }).text).toMatch(/^1 paragraph[\s\S]*\[p\.1\]/);
  expect(run("search_book", { words: "量子" })).toEqual({ text: "Nothing found.", failed: false });
  expect(steps[0]).toEqual({ kind: "book", words: "ARP", failed: false });
  const many = setup({ blocks: () => Array.from({ length: 50 }, (_, i) => block(1, i, `路由 ${i}`)) });
  const { text } = many.run("search_book", { words: "路由" });
  expect(text).toMatch(/50 paragraphs.*first 40/);
  expect(text.match(/\[p\.1\]/g)).toHaveLength(40);
});

const PAST: NonNullable<Environment["history"]> = () => [
  { id: "m", title: "1.1 ARP", kind: "main", origin: null, messages: [{ role: "user", text: "什么是 ARP？" }, { role: "assistant", text: "地址解析协议" }] },
  { id: "s", title: "1.1 ARP", kind: "side", origin: { quote: "用广播问", conversation: "m", question: "什么是 ARP？" }, messages: [{ role: "user", text: "广播是什么？" }, { role: "assistant", text: "发给所有主机" }] },
  { id: "p", title: "第一章", kind: "side", origin: { page: 159, text: "ARP 高速缓存" }, messages: [{ role: "user", text: "多久过期？" }, { role: "assistant", text: "几分钟" }] },
];

test("side questions tell where they started, and one section can be asked for alone", () => {
  const { run } = setup({ history: PAST });
  const all = run("search_history", {}).text;
  expect(all).toMatch(/\[c2\] side question, section "1\.1 ARP", about "用广播问" in the answer to "什么是 ARP？" in c1: 广播是什么？/);
  expect(all).toMatch(/\[c3\] side question, section "第一章", about "ARP 高速缓存" on page 159: 多久过期？/);
  const one = run("search_history", { section: " 第一章 " }).text;
  expect(one).toContain("[c3]");   // the number stays the same
  expect(one).not.toContain("[c1]");
  expect(run("search_history", { section: "第一章", words: "主机" }).text).toBe("Nothing found.");
  expect(run("search_history", { section: "1.1" })).toMatchObject({ failed: true, text: expect.stringContaining("list_contents") as string });
  expect(run("search_history", { section: "  " })).toMatchObject({ failed: true, text: expect.stringContaining("list_contents") as string });   // not the whole book
  expect(run("read_history", { conversation: "c3" }).text).toMatch(/^\[c3\] .*on page 159/);
});

test("sections of the same name are looked through together, and one without conversations is no mistake", () => {
  const { run } = setup({ history: () => [...PAST(), { id: "x", title: "1.1 ARP", kind: "main", origin: null, messages: [{ role: "user", text: "同名的另一节" }] }], sections: [section("1.1 ARP", 1, 2), section("1.1 ARP", 5, 6), section("空的", 7, 8)] });
  expect(run("search_history", { section: "1.1 ARP" }).text.match(/\[c\d\]/g)).toEqual(["[c1]", "[c2]", "[c4]"]);
  expect(run("search_history", { section: "空的" })).toMatchObject({ failed: false, text: "There are none." });
});

test("a long beginning is cut short, and a picture without words is called one", () => {
  const { run } = setup({ history: () => [{ ...PAST()[1]!, origin: { quote: "长".repeat(5000), conversation: null, question: null } }, { ...PAST()[2]!, origin: { page: 3, text: "" } }] });
  const { text } = run("search_history", {});
  expect(text.length).toBeLessThan(1500);
  expect(text).toContain("about a picture on page 3");
});

test("the AI is told what is meant when the learner does not say", () => {
  const about = setup({ history: PAST }).tools.find(({ name }) => name === "search_history")?.description ?? "";
  expect(about).toMatch(/section in view/);
  expect(about).toMatch(/note that is open/);
  expect(about).toMatch(/ask.*or make a new/);
});

test("earlier conversations can be listed, searched and read under temporary numbers", () => {
  const { run, steps } = setup({ history: PAST });
  expect(run("search_history", {}).text).toMatch(/\[c1\].*1\.1 ARP.*什么是 ARP？\n\[c2\].*side.*广播是什么？/);
  const found = run("search_history", { words: "所有主机" }).text;
  expect(found).toContain("[c2]");
  expect(found).toContain("发给所有主机");
  expect(found).not.toContain("[c1]");
  expect(run("read_history", { conversation: "c2" }).text).toContain("广播是什么？");
  expect(run("read_history", { conversation: "c9" })).toMatchObject({ failed: true });
  expect(steps).toEqual([{ kind: "history", words: null, failed: false }, { kind: "history", words: "所有主机", failed: false },
    { kind: "history", words: null, failed: false }, { kind: "history", words: null, failed: true }]);
});

test("a side question has no way to earlier conversations", () => {
  expect(setup().tools.map((tool) => tool.name)).toEqual(["list_contents", "read_pages", "search_book", "list_files", "read_file", "write_file", "edit_file"]);
  expect(setup({ history: PAST }).tools.map((tool) => tool.name)).toContain("search_history");
});

test("files are written and read in the workspace only", () => {
  const { run, steps, files, workspace, tools } = setup();
  expect(run("list_files").text).toBe("The workspace is empty.");
  expect(run("write_file", { name: "arp.html", content: "<p>1</p>" }).failed).toBe(false);
  expect(files).toEqual([workspace.freeze("arp.html")]);
  expect(run("read_file", { name: "arp.html" }).text).toBe("<p>1</p>");
  expect(run("list_files").text).toContain("arp.html");
  const refused = run("write_file", { name: "../x.html", content: "x" });
  expect(refused.failed).toBe(true);
  expect(refused.text).toContain("相对路径");
  expect(files).toHaveLength(1);
  expect(steps.slice(1, 3)).toEqual([{ kind: "write", name: "arp.html", failed: false }, { kind: "read", name: "arp.html", failed: false }]);
  const description = tools.find((tool) => tool.name === "write_file")?.description;
  expect(description).toContain("![");
  expect(description).toMatch(/single file/);
  expect(description).toMatch(/network/);
  expect(description).toContain("mermaid");
  expect(description).toContain("416 pixels");
});

test("input that does not fit is refused with the reason, and is not a step", () => {
  const { run, steps } = setup();
  expect(run("read_pages", { from: "x" })).toMatchObject({ failed: true });
  expect(run("read_pages", { from: "x" }).text).toContain("from");
  expect(steps).toEqual([]);
});

test("an unforeseen failure tells the model nothing about this computer", () => {
  const { run, steps, dir } = setup();
  vi.spyOn(fs, "writeFileSync").mockImplementation(() => { throw new Error(`EACCES: ${dir}/w/b/a.md`); });
  try {
    const { text, failed } = run("write_file", { name: "a.md", content: "a" });
    expect(failed).toBe(true);
    expect(text).not.toContain(dir);
    expect(steps).toEqual([{ kind: "write", name: "a.md", failed: true }]);
  } finally { vi.restoreAllMocks(); }
  const broken = setup({ blocks: () => { throw new Error("SQL in /home/me/wl.db"); } });
  expect(broken.run("read_pages", { from: 1, to: 1 })).toEqual({ text: "This tool failed for a reason inside WL. Go on without it.", failed: true });
});

test("results are cut at one limit, and refused after another", () => {
  const { run } = setup({ blocks: () => [block(1, 0, "长".repeat(100))] }, { resultChars: 80, totalChars: 200 });
  const first = run("read_pages", { from: 1, to: 1 });
  expect(first.text).toMatch(/^\[p\.1\]\n长+\n\[cut: .*ask for less/);
  expect(first.text).toHaveLength(80);
  expect(run("read_pages", { from: 1, to: 1 }).text).toHaveLength(80);
  expect(run("read_pages", { from: 1, to: 1 }).text).toHaveLength(40);   // all that is left
  expect(run("read_pages", { from: 1, to: 1 })).toEqual({ text: "Enough has been read for one question. Answer with what you have.", failed: true });
});

test("what is too long for one result can be read to its end, part by part", () => {
  const long = `${"甲".repeat(70_000)}中间${"乙".repeat(50_000)}结尾`;
  const { run, workspace } = setup({ history: () => [{ id: "m", title: "1.1 ARP", kind: "main", origin: null, messages: [{ role: "assistant", text: long }] }] });
  workspace.write("a.txt", long);
  for (const [name, input] of [["read_history", { conversation: "c1" }], ["read_file", { name: "a.txt" }]] as const) {
    const first = run(name, input).text;
    expect(first).toMatch(/\[part 1 of 3\]$/);
    expect(run(name, { ...input, part: 2 }).text).toContain("中间");
    expect(run(name, { ...input, part: 3 }).text).toContain("结尾");
  }
  expect(run("read_file", { name: "a.txt", part: 4 })).toMatchObject({ failed: true, text: expect.stringContaining("3") as string });
});

test("a part never ends in the middle of a character", () => {
  const { run, workspace } = setup();
  workspace.write("a.txt", `${"x".repeat(49_999)}😀${"y".repeat(10)}`);
  expect(run("read_file", { name: "a.txt" }).text).toMatch(/x😀\n\[part 1 of 2\]$/);
});

test("a text of emoji only can also be read to its end", () => {
  const { run, workspace } = setup();
  const whole = `x${"😀".repeat(35_000)}结论`;
  workspace.write("a.txt", whole);
  const parts = [1, 2].map((part) => run("read_file", { name: "a.txt", part }).text.replace(/\n\[part \d of 2\]$/, ""));
  expect(parts.join("") === whole).toBe(true);
});

test("one place of a file is changed, and the rest stays", () => {
  const { run, workspace, files, steps } = setup();
  workspace.write("a.md", "甲乙丙乙");
  const edit = (old_text: string, new_text: string) => run("edit_file", { name: "a.md", old_text, new_text });
  for (const [old_text, reason] of [["乙", /more than once/], ["丁", /not in/], ["", /old_text/]] as const) {
    const refused = edit(old_text, "x");
    expect(refused.failed).toBe(true);
    expect(refused.text).toMatch(reason);
  }
  expect(workspace.read("a.md")).toBe("甲乙丙乙");
  workspace.write("b.md", "aaa");
  expect(run("edit_file", { name: "b.md", old_text: "aa", new_text: "X" })).toMatchObject({ failed: true });   // it begins at two places
  expect(edit("甲乙", "$&$1").failed).toBe(false);
  expect(workspace.read("a.md")).toBe("$&$1丙乙");
  expect(files).toEqual([workspace.freeze("a.md")]);
  expect(steps.at(-1)).toEqual({ kind: "write", name: "a.md", failed: false });
  expect(run("edit_file", { name: "none.md", old_text: "a", new_text: "b" })).toMatchObject({ failed: true });
});

test("a note from Windows keeps its beginning and its line ends", () => {
  const { run, workspace } = setup();
  workspace.save("notes/ARP.md", "\uFEFF一\r\n二\r\n三\r\n");
  expect(run("read_file", { name: "notes/ARP.md" }).text).toBe("一\n二\n三\n");
  expect(run("edit_file", { name: "notes/ARP.md", old_text: "一\n二", new_text: "一\n新\n二" }).failed).toBe(false);
  expect(workspace.current("notes/ARP.md")?.text).toBe("\uFEFF一\r\n新\r\n二\r\n三\r\n");
  expect(run("edit_file", { name: "notes/ARP.md", old_text: "二\r\n三", new_text: "四\r\n三" }).failed).toBe(false);
  expect(workspace.current("notes/ARP.md")?.text).toBe("\uFEFF一\r\n新\r\n四\r\n三\r\n");
  run("write_file", { name: "notes/ARP.md", content: "甲\n乙" });
  expect(workspace.current("notes/ARP.md")?.text).toBe("\uFEFF甲\r\n乙");
});

test.each(["notes/ARP.md", ".\\notes\\ARP.md"])("a note has to be read before it is changed: %s", (name) => {
  const { run, workspace } = setup();
  workspace.save("notes/ARP.md", "一");
  const write = () => run("write_file", { name, content: "AI" });
  const edit = (old_text: string) => run("edit_file", { name, old_text, new_text: "二" });
  for (const refused of [write(), edit("一")]) {
    expect(refused.failed).toBe(true);
    expect(refused.text).toContain("read_file");
  }
  expect(workspace.read("notes/ARP.md")).toBe("一");
  run("read_file", { name });
  expect(edit("一").failed).toBe(false);
  expect(write().failed).toBe(false);   // it knows what it wrote itself
  workspace.save("notes/ARP.md", "我改了 AI");
  for (const refused of [write(), edit("AI")]) expect(refused).toMatchObject({ failed: true });
  expect(workspace.read("notes/ARP.md")).toBe("我改了 AI");
  run("read_file", { name });
  expect(write().failed).toBe(false);
});

test("a new note and files that are no notes need no reading", () => {
  const { run, workspace } = setup();
  workspace.write("arp.html", "一");
  expect(run("write_file", { name: "arp.html", content: "二" }).failed).toBe(false);
  expect(run("write_file", { name: "notes/TCP.md", content: "新" }).failed).toBe(false);
  expect(run("edit_file", { name: "notes/TCP.md", old_text: "新", new_text: "旧" }).failed).toBe(false);
});

test("a long note has to be read to its end before it is written anew", () => {
  const long = `${"甲".repeat(60_000)}尾`;
  const { run, workspace } = setup();
  workspace.save("notes/ARP.md", long);
  const write = () => run("write_file", { name: "notes/ARP.md", content: "短" });
  run("read_file", { name: "notes/ARP.md", part: 1 });
  expect(write().text).toMatch(/part 2/);
  expect(run("edit_file", { name: "notes/ARP.md", old_text: "尾", new_text: "末" }).failed).toBe(false);
  expect(write()).toMatchObject({ failed: true });   // one change does not mean that it has seen the rest
  run("read_file", { name: "notes/ARP.md", part: 1 });
  run("read_file", { name: "notes/ARP.md", part: 2 });
  expect(write().failed).toBe(false);
  expect(workspace.read("notes/ARP.md")).toBe("短");
});

test("a note whose text was cut on the way to the model does not count as read", () => {
  const { run, workspace } = setup({}, { resultChars: 40 });
  workspace.save("notes/ARP.md", "长".repeat(100));
  run("read_file", { name: "notes/ARP.md" });
  expect(run("write_file", { name: "notes/ARP.md", content: "短" })).toMatchObject({ failed: true });
  expect(workspace.read("notes/ARP.md")).toHaveLength(100);
});

test("a change of a note can be traced", () => {
  const { run, workspace, workspaces, steps } = setup();
  workspace.save("notes/ARP.md", "我的");
  run("read_file", { name: "notes/ARP.md" });
  run("edit_file", { name: "notes/ARP.md", old_text: "我", new_text: "你" });
  run("write_file", { name: "notes/新.md", content: "新" });
  const changes = steps.flatMap((step) => step.kind === "write" ? [step.change] : []);
  const words = (version: string | null | undefined) => version && workspaces.version(version)?.toString();
  expect(changes.map((change) => [words(change?.before), words(change?.after)])).toEqual([["我的", "你的"], [null, "新"]]);
});

test("the note that is open is marked, and what notes are is said without how to write them", () => {
  const { run, workspace, tools } = setup({ viewing: { section: "1.1 ARP", page: 2, note: "ARP" } });
  workspace.save("notes/ARP.md", "一");
  workspace.save("notes/TCP.md", "二");
  expect(run("list_files").text).toBe("notes/ARP.md (3 bytes, open beside the conversation)\nnotes/TCP.md (3 bytes)");
  const said = (name: string) => tools.find((tool) => tool.name === name)?.description;
  expect(said("list_files")).toContain("notes/ holds the learner's notes");
  for (const name of ["write_file", "edit_file"]) expect(said(name)).toContain("read first");
});

test("there is one page for a name, however its case or ending is written", () => {
  const { run, workspace } = setup();
  workspace.save("notes/ARP.md", "一");
  for (const name of ["notes/ARP.MD", "notes/arp.md"]) expect(run("write_file", { name, content: "二" })).toMatchObject({ failed: true, text: expect.stringMatching(/notes\/ARP\.md/i) as string });
  expect(workspace.list().map(({ name }) => name)).toEqual(["notes/ARP.md"]);
  expect(workspace.read("notes/ARP.md")).toBe("一");
});

test("a page that is gone since it was read is not made again by mistake", () => {
  const { run, workspace } = setup();
  workspace.save("notes/ARP.md", "一");
  run("read_file", { name: "notes/ARP.md" });
  workspace.rename("notes/ARP.md", "notes/TCP.md");
  expect(run("write_file", { name: "notes/arp.md", content: "二" })).toMatchObject({ failed: true, text: expect.stringMatching(/removed or renamed/) as string });
  expect(workspace.list().map(({ name }) => name)).toEqual(["notes/TCP.md"]);
  expect(run("write_file", { name: "notes/ARP.md", content: "二" })).toMatchObject({ failed: false });   // now it means to
});

test("no tool leads to the notes folder of the learner", () => {
  const { run, dir, workspace, tools } = setup();
  const vault = path.join(dir, "库");
  fs.mkdirSync(vault);
  fs.writeFileSync(path.join(vault, "a.md"), "我的");
  for (const name of [path.join(vault, "a.md"), "../../库/a.md", "notes/../../../库/a.md", "..\\..\\库\\a.md"]) {
    expect(run("read_file", { name }).failed, name).toBe(true);
    expect(run("write_file", { name, content: "x" }).failed, name).toBe(true);
    expect(run("edit_file", { name, old_text: "我的", new_text: "x" }).failed, name).toBe(true);
  }
  expect(fs.readFileSync(path.join(vault, "a.md"), "utf8")).toBe("我的");
  expect(workspace.list()).toEqual([]);
  expect(JSON.stringify(tools.map(({ name, description }) => [name, description]))).not.toMatch(/obsidian|notes folder|vault/i);
});
