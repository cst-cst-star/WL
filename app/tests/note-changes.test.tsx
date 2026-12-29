// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Book, Message, Section, Step, StudyEvent } from "../shared/contracts.ts";
import { ApiFailure, type Api } from "../web/api.ts";
import { changesOf, stateOf } from "../web/notes/changes.ts";
import { Drafts } from "../web/drafts.ts";
import { Workspace } from "../web/Workspace.tsx";
import { editorIn, fakeNotes, textIn, type } from "./fixtures/notes.ts";

const step = (name: string, before: string | null, after: string, failed = false): Step => ({ kind: "write", name: `notes/${name}.md`, failed, change: { before, after } });

test("changes of a page that follow each other are one; the learner's own in between part them", () => {
  expect(changesOf([step("ARP", "a", "b"), step("TCP", null, "x"), step("arp", "b", "c")])).toEqual([{ page: "ARP", before: "a", after: "c" }, { page: "TCP", before: null, after: "x" }]);
  expect(changesOf([step("ARP", "a", "b"), step("ARP", "x", "c")])).toEqual([{ page: "ARP", before: "a", after: "b" }, { page: "ARP", before: "x", after: "c" }]);
  expect(changesOf([step("ARP", null, "b"), step("ARP", "b", "c")])).toEqual([{ page: "ARP", before: null, after: "c" }]);
  expect(changesOf([step("ARP", "a", "b"), step("ARP", "b", "a"), step("TCP", "a", "b", true), { kind: "write", name: "arp.html", failed: false }])).toEqual([]);
});

test("a change can be undone only while the page is as it left it", () => {
  const change = { page: "ARP", before: "a", after: "b" };
  const now = (version: string) => [{ name: "arp", version }];
  expect([now("b"), now("a"), now("c"), []].map((pages) => stateOf(change, pages))).toEqual(["undoable", "undone", "changed_since", "changed_since"]);
  expect([now("b"), [], now("c")].map((pages) => stateOf({ ...change, before: null }, pages))).toEqual(["undoable", "undone", "changed_since"]);
});

vi.mock("../web/pdf.ts", () => ({ openPdf: () => new Promise(() => undefined) }));
const BOOK: Book = { id: "b", title: "书", path: "/x.pdf", sha256: "", pageCount: 3, kind: "scanned" };
const SECTION: Section = { id: "s", bookId: "b", title: "第一节", level: 1, order: 0, startPage: 1, endPage: 3, source: "outline" };
beforeEach(() => { localStorage.clear(); localStorage.setItem("section:b", "s"); localStorage.setItem("wl:section:b", "s"); Element.prototype.scrollTo = () => {}; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** An answer that changed the page ARP from `old` to `now`; with null it made the page. */
async function setup(old: string | null, now: string, status: Message["status"] = "done") {
  const server = fakeNotes();
  const texts = new Map<string, string>();
  const write = (text: string) => { const note = server.write("ARP", text); texts.set(note.version, text); return note.version; };
  const before = old === null ? null : write(old);
  const after = write(now);
  const answer: Message = { id: "a", threadId: "t", order: 1, role: "assistant", text: "改好了", selection: null, quote: null, status, error: null, citations: [],
    steps: [{ kind: "write", name: "notes/ARP.md", failed: false, change: { before, after } }], sources: [], files: [], usage: null };
  server.api.undoNote.mockImplementation((_book: string, name: string, change?: { before: string | null; after: string }) => {
    if (server.kept.get(name)?.version !== change?.after) return Promise.reject(new ApiFailure("note_changed", "这一页刚被改过。", false));
    if (change?.before) server.kept.set(name, { name, version: change.before, text: texts.get(change.before) ?? "", files: [] });
    else server.kept.delete(name);
    return Promise.resolve(undefined);
  });
  server.api.redoNote.mockImplementation((_book?: string, name = "", change?: { before: string | null; after: string }) => {
    if ((server.kept.get(name)?.version ?? null) !== change?.before) return Promise.reject(new ApiFailure("note_changed", "这一页刚被改过。", false));
    server.kept.set(name, { name, version: change.after, text: texts.get(change.after) ?? "", files: [] });
    return Promise.resolve(undefined);
  });
  const versionText = vi.fn(({ version }: { version: string }) => Promise.resolve(texts.get(version) ?? ""));
  const api = {
    ...server.api, versionText, fileUrl: () => "", blocks: () => Promise.resolve([]), sections: () => Promise.resolve([SECTION]),
    progress: () => Promise.resolve({ done: 3, failed: 0, total: 3, running: false, problem: null, failure: null, pages: ["done", "done", "done"] }),
    threads: () => Promise.resolve({ main: { id: "t", sectionId: "s", kind: "main", origin: null } }),
    events: (_id: string, listener: (event: StudyEvent) => void) => { queueMicrotask(() => act(() => listener({ type: "snapshot", messages: [answer] }))); return () => {}; },
  } as unknown as Api;
  render(<Workspace api={api} book={BOOK} drafts={new Drafts()} onLeave={() => {}} />);
  await screen.findByText("改好了");
  return { ...server, versionText, before, after };
}
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); await Promise.resolve(); });

test("a change is named in the answer and can be taken back", async () => {
  const { kept } = await setup("旧", "新");
  expect(await screen.findByText(/改了笔记 ARP/)).toBeTruthy();
  await screen.findByRole("button", { name: "撤销" });
  await click("撤销");
  await screen.findByText("已撤销");
  expect(kept.get("ARP")?.text).toBe("旧");
  expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
});

test("a page the AI has made goes away again", async () => {
  const { kept } = await setup(null, "新");
  expect(await screen.findByText(/新建了笔记 ARP/)).toBeTruthy();
  await screen.findByRole("button", { name: "撤销" });
  await click("撤销");
  await screen.findByText("已撤销");
  expect(kept.size).toBe(0);
});

test("nothing can be taken back while the answer is still being written", async () => {
  await setup("旧", "新", "streaming");
  await screen.findByRole("button", { name: "看改动" });
  expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
});

test("words typed since are saved first, and then what was there before is only shown", async () => {
  const { kept } = await setup("旧的内容", "新");
  await click("笔记");
  await screen.findByRole("list", { name: "全部笔记" });
  await click("ARP");
  await waitFor(() => editorIn());
  type(editorIn(), "我接着写的");
  await screen.findByRole("button", { name: "撤销" });
  await click("撤销");
  await screen.findByRole("button", { name: "看改之前的内容" });
  expect(kept.get("ARP")?.text).toBe("新我接着写的");
  expect(textIn(editorIn())).toBe("新我接着写的");
  expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
  await click("看改之前的内容");
  const shown = await screen.findByRole("region", { name: "ARP 改之前的内容" });
  await within(shown).findByText("旧的内容");
});

test("the difference shows in the notes what went and what came, and HTML only as text", async () => {
  await setup("第一行\n旧的一行\n", "第一行\n<img src=x onerror=alert(1)>\n");
  await click("看改动");
  const shown = await screen.findByRole("region", { name: "ARP 的改动" });
  await waitFor(() => expect(shown.querySelector(".cm-deletedChunk")?.textContent).toContain("旧的一行"));
  expect(shown.querySelector(".cm-content")?.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(shown.querySelector("img")).toBeNull();
  expect(shown.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
  await act(async () => { fireEvent.click(within(shown).getByRole("button", { name: "关闭" })); await Promise.resolve(); });
  expect(screen.queryByRole("region", { name: "ARP 的改动" })).toBeNull();
});

test("a version that is gone says so", async () => {
  const { versionText } = await setup("旧", "新");
  versionText.mockRejectedValue(new ApiFailure("not_found", "找不到这个文件。", false));
  await click("看改动");
  await screen.findByText("找不到这个文件。");
});

test.each([["a change", "旧"], ["a page the AI has made", null]])("%s that was undone can be put back, and undone again", async (_name, old) => {
  const { kept } = await setup(old, "新");
  await screen.findByRole("button", { name: "撤销" });
  await click("撤销");
  await screen.findByRole("button", { name: "取消撤销" });
  await click("取消撤销");
  await screen.findByRole("button", { name: "撤销" });
  expect(kept.get("ARP")?.text).toBe("新");
  expect(screen.queryByText("已撤销")).toBeNull();
});

test("words typed since undoing are kept instead of putting the change back", async () => {
  const { kept } = await setup("旧", "新");
  await screen.findByRole("button", { name: "撤销" });
  await click("撤销");
  await screen.findByRole("button", { name: "取消撤销" });
  await click("笔记");
  await screen.findByRole("list", { name: "全部笔记" });
  await click("ARP");
  await waitFor(() => editorIn());
  type(editorIn(), "我接着写的");
  await click("取消撤销");
  await screen.findByText(/之后又改过/);
  expect(kept.get("ARP")?.text).toBe("旧我接着写的");
  expect(screen.queryByRole("button", { name: "取消撤销" })).toBeNull();
});

test("the button that shows a change also puts it away, wherever it was closed", async () => {
  await setup("旧", "新");
  await click("看改动");
  await screen.findByRole("region", { name: "ARP 的改动" });
  expect(screen.queryByRole("button", { name: "看改动" })).toBeNull();
  await click("取消看改动");
  expect(screen.queryByRole("region", { name: "ARP 的改动" })).toBeNull();
  await click("看改动");
  await click("关闭");
  expect(screen.getByRole("button", { name: "看改动" })).toBeTruthy();
  await click("看改动");
  await click("收起");   // nothing is shown while the notes are hidden
  await click("看改动");
  await screen.findByRole("region", { name: "ARP 的改动" });
  await click("全部");
  expect(screen.getByRole("button", { name: "看改动" })).toBeTruthy();
});

test("the page as it was before can be put away the same way", async () => {
  const { write } = await setup("旧", "新");
  write("ARP", "又改过");
  await screen.findByRole("button", { name: "看改之前的内容" }, { timeout: 4000 });
  await click("看改之前的内容");
  await screen.findByRole("region", { name: "ARP 改之前的内容" });
  expect(screen.getByRole("button", { name: "看改动" })).toBeTruthy();
  await click("取消看改之前的内容");
  expect(screen.queryByRole("region", { name: "ARP 改之前的内容" })).toBeNull();
});
