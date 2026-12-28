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
  const workspace = new Workspaces(path.join(dir, "w"), path.join(dir, "v")).of("b");
  const steps: Step[] = [];
  const files: FileRef[] = [];
  const environment: Environment = {
    book, sections: [section("第一章", 1, 4), section("1.1 ARP", 1, 2, 2)], viewing: { section: "1.1 ARP", page: 2 }, workspace,
    blocks: (first, last) => BLOCKS.filter(({ page }) => page >= first && page <= last), ...over,
  };
  const tools = toolbox(environment, { step: (step) => steps.push(step), file: (file) => files.push(file) }, limits);
  const run = (name: string, input: unknown = {}) => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    return tool.run(input);
  };
  return { run, tools, steps, files, workspace, dir };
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
  { title: "1.1 ARP", kind: "main", messages: [{ role: "user", text: "什么是 ARP？" }, { role: "assistant", text: "地址解析协议" }] },
  { title: "1.1 ARP", kind: "side", messages: [{ role: "user", text: "广播是什么？" }, { role: "assistant", text: "发给所有主机" }] },
];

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
  expect(setup().tools.map((tool) => tool.name)).toEqual(["list_contents", "read_pages", "search_book", "list_files", "read_file", "write_file"]);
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
  const { run, workspace } = setup({ history: () => [{ title: "1.1 ARP", kind: "main", messages: [{ role: "assistant", text: long }] }] });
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
