// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Book, ParseProgress, Section, StudyEvent } from "../shared/contracts.ts";
import { ApiFailure, type Api } from "../web/api.ts";
import type { PdfSource } from "../web/pdf.ts";
import { Drafts } from "../web/drafts.ts";
import { Workspace } from "../web/Workspace.tsx";
import { editorIn, fakeNotes, textIn, type } from "./fixtures/notes.ts";

const pdf: PdfSource = {
  pageCount: 3, size: () => Promise.resolve({ width: 600, height: 800 }), render: () => Promise.resolve(), textLayer: () => Promise.resolve(),
  capture: () => Promise.resolve("data:image/png;base64,AAAA"), close: () => Promise.resolve(),
};
vi.mock("../web/pdf.ts", () => ({ openPdf: () => Promise.resolve(pdf) }));

const BOOK: Book = { id: "b", title: "书", path: "/x.pdf", sha256: "", pageCount: 3, kind: "scanned" };
const SECTION: Section = { id: "s", bookId: "b", title: "4.2 寻址方式", level: 1, order: 0, startPage: 2, endPage: 3, source: "outline" };

function setup(change: Partial<ParseProgress> = {}, replace: Partial<Api> = {}) {
  const progress: ParseProgress = { done: 3, failed: 0, total: 3, running: false, problem: null, failure: null, pages: ["done", "done", "done"], ...change };
  const calls = { openSection: vi.fn(() => Promise.resolve(undefined)), resume: vi.fn(() => Promise.resolve(undefined)) };
  const onLeave = vi.fn();
  const api = {
    ...calls, notes: () => Promise.resolve([]), folderView: () => Promise.resolve({ folder: null, problem: null, links: [], lastFolder: "" }), fileUrl: () => "", progress: () => Promise.resolve(progress), sections: () => Promise.resolve([SECTION]), blocks: () => Promise.resolve([]),
    threads: () => Promise.resolve({ main: { id: "t", sectionId: "s", kind: "main", origin: null } }),
    events: (_id: string, listener: (event: StudyEvent) => void) => { queueMicrotask(() => act(() => listener({ type: "snapshot", messages: [] }))); return () => {}; },
    ...replace,
  } as unknown as Api;
  render(<Workspace api={api} book={BOOK} drafts={new Drafts()} onLeave={onLeave} />);
  return { ...calls, onLeave };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 1000));
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.scrollTo = () => {};
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test("selecting something shows it, even when the contents were open", async () => {
  setup();
  const page = await screen.findByRole("group", { name: "第 1 页" });
  expect(screen.getByRole("navigation", { name: "目录" })).toBeTruthy();
  const at = (x: number, y: number) => ({ clientX: x, clientY: y, button: 0, pointerId: 1, isPrimary: true });
  fireEvent.pointerDown(page, at(100, 100));
  fireEvent.pointerMove(page, at(500, 500));
  fireEvent.pointerUp(page, at(500, 500));
  await screen.findByAltText("选中部分的截图");
  expect(screen.queryByRole("navigation", { name: "目录" })).toBeNull();
});

test("opening a section asks for it to be parsed first and is remembered", async () => {
  const { openSection } = setup();
  fireEvent.click(await screen.findByRole("button", { name: /4\.2 寻址方式/ }));
  expect(openSection).toHaveBeenCalledWith("s");
  await screen.findByRole("heading", { name: "4.2 寻址方式" });
  cleanup();
  setup();
  await screen.findByRole("heading", { name: "4.2 寻址方式" });
});

test("a paused book says why and can be continued", async () => {
  const { resume } = setup({ done: 0, problem: "没有找到 MinerU", pages: ["pending", "pending", "pending"] });
  await screen.findByText(/没有找到 MinerU/);
  fireEvent.click(screen.getByRole("button", { name: "继续解析" }));
  await waitFor(() => expect(resume).toHaveBeenCalledWith("b"));
});

test("sections that could not be loaded are not shown as none, and cannot be edited until they are", async () => {
  const sections = vi.fn<Api["sections"]>().mockRejectedValueOnce(new ApiFailure("offline", "连不上 WL。", true)).mockResolvedValue([SECTION]);
  setup({}, { sections });
  await screen.findByText("连不上 WL。");
  expect(screen.queryByRole("button", { name: "添加一节" })).toBeNull();
  expect(screen.queryByText(/没有书签目录/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新读取目录" }));
  await screen.findByRole("button", { name: /4\.2 寻址方式/ });
  expect(screen.getByRole("button", { name: "添加一节" })).toBeTruthy();
});

test("progress stops asking after an error that will not go away, and says so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const progress = vi.fn(() => Promise.reject(new ApiFailure("book_missing", "找不到这本书。", false)));
  setup({}, { progress });
  await screen.findByText(/找不到这本书/);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(progress).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

test("progress keeps asking through a short interruption", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const progress = vi.fn<Api["progress"]>().mockRejectedValueOnce(new ApiFailure("offline", "连不上 WL。", true))
    .mockResolvedValue({ done: 1, failed: 0, total: 3, running: true, problem: null, failure: null, pages: ["done", "running", "pending"] });
  setup({}, { progress });
  await vi.advanceTimersByTimeAsync(2_500);
  await screen.findByText(/已解析 1 \/ 3 页/);
  vi.useRealTimers();
});

test("when WL stays unreachable, progress stops asking and offers to connect again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const progress = vi.fn<Api["progress"]>().mockRejectedValue(new ApiFailure("offline", "连不上 WL。", true));
  setup({}, { progress });
  await vi.advanceTimersByTimeAsync(120_000);
  const asked = progress.mock.calls.length;
  expect(asked).toBeLessThanOrEqual(10);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(progress).toHaveBeenCalledTimes(asked);
  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  expect(progress).toHaveBeenCalledTimes(asked + 1);
  vi.useRealTimers();
});

test("a half-typed question is still there after looking at the contents", async () => {
  setup();
  fireEvent.click(await screen.findByRole("button", { name: /4\.2 寻址方式/ }));
  fireEvent.change(await screen.findByLabelText("你的问题"), { target: { value: "为什么要" } });
  fireEvent.click(screen.getByRole("button", { name: "目录" }));
  await screen.findByRole("navigation", { name: "目录" });
  fireEvent.click(screen.getByRole("button", { name: "目录" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("你的问题").value).toBe("为什么要");
});

test("the setting of the book opens over the conversation and goes away once saved", async () => {
  const saveSetting = vi.fn(() => Promise.resolve(undefined));
  setup({}, { saveSetting, setting: () => Promise.resolve({ text: "多举例", webSearch: true, folder: "/w" }), auth: () => Promise.reject(new ApiFailure("offline", "", true)) });
  fireEvent.click(await screen.findByRole("button", { name: "设定" }));
  await screen.findByDisplayValue("多举例");
  fireEvent.click(screen.getByRole("button", { name: "保存设定" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "保存设定" })).toBeNull());
  expect(saveSetting).toHaveBeenCalledWith("b", { text: "多举例", webSearch: true });
});

test("a setting that is not saved yet stays when the panel is closed for a moment", async () => {
  setup({}, { setting: () => Promise.resolve({ text: "多举例", webSearch: true, folder: "/w" }), auth: () => Promise.reject(new ApiFailure("offline", "", true)) });
  const button = await screen.findByRole("button", { name: "设定" });
  fireEvent.click(button);
  fireEvent.change(await screen.findByDisplayValue("多举例"), { target: { value: "写到一半" } });
  fireEvent.click(button);
  expect(screen.queryByRole("button", { name: "保存设定" })).toBeNull();
  fireEvent.click(button);
  expect(screen.getByDisplayValue("写到一半")).toBeTruthy();
});

test("a setting nobody has edited is read again each time the panel opens", async () => {
  const setting = vi.fn().mockResolvedValueOnce({ text: "旧", webSearch: true, folder: "/w" }).mockResolvedValue({ text: "新", webSearch: false, folder: "/w" });
  setup({}, { setting, saveSetting: () => Promise.resolve(undefined), auth: () => Promise.reject(new ApiFailure("offline", "", true)) });
  const button = await screen.findByRole("button", { name: "设定" });
  fireEvent.click(button);
  await screen.findByDisplayValue("旧");
  fireEvent.click(button);
  fireEvent.click(button);
  fireEvent.change(await screen.findByDisplayValue("新"), { target: { value: "改过" } });
  fireEvent.click(screen.getByRole("button", { name: "保存设定" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "保存设定" })).toBeNull());
  fireEvent.click(button);
  await screen.findByDisplayValue("新");
  expect(setting).toHaveBeenCalledTimes(3);
});

test("words marked in an answer do not come along to another section", async () => {
  const other = { ...SECTION, id: "s2", title: "4.3 指令", order: 1 };
  const answer = { id: "m", threadId: "t", order: 0, role: "assistant", text: "间接寻址", status: "done", error: null, selection: null, quote: null, citations: [], steps: [], sources: [], files: [], usage: null, createdAt: "" };
  setup({}, { sections: () => Promise.resolve([SECTION, other]),
    events: (_id: string, listener: (event: StudyEvent) => void) => { queueMicrotask(() => act(() => listener({ type: "snapshot", messages: [answer] } as unknown as StudyEvent))); return () => {}; } });
  fireEvent.click(await screen.findByRole("button", { name: /4\.2 寻址方式/ }));
  const words = await screen.findByText("间接寻址");
  getSelection()?.selectAllChildren(words);
  fireEvent.mouseUp(words);
  await screen.findByRole("button", { name: "取消选中" });
  fireEvent.click(screen.getByRole("button", { name: "目录" }));
  fireEvent.click(await screen.findByRole("button", { name: /4\.3 指令/ }));
  await screen.findByRole("heading", { name: "4.3 指令" });
  expect(screen.queryByRole("button", { name: "取消选中" })).toBeNull();
});

test("opening and closing the notes leaves the book and the conversation as they are", async () => {
  const ask = vi.fn(() => Promise.resolve(undefined));
  setup({}, { ...fakeNotes({ ARP: "一" }).api, ask });
  fireEvent.click(await screen.findByRole("button", { name: /4\.2 寻址方式/ }));
  const box = await screen.findByLabelText<HTMLTextAreaElement>("你的问题");
  const page = await screen.findByRole("group", { name: "第 1 页" });
  fireEvent.change(box, { target: { value: "打了一半" } });
  fireEvent.click(screen.getByRole("button", { name: "笔记" }));
  fireEvent.click(await screen.findByRole("button", { name: "ARP" }));
  await waitFor(() => editorIn());
  expect(screen.getByLabelText("你的问题")).toBe(box);
  expect(screen.getByRole("group", { name: "第 1 页" })).toBe(page);
  const askNow = async () => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: "问主对话" })); await Promise.resolve(); }); };
  await askNow();
  expect(ask).toHaveBeenLastCalledWith("t", "打了一半", null, expect.any(Number), "ARP");
  fireEvent.click(screen.getByRole("button", { name: "收起" }));
  expect(screen.getByLabelText("你的问题")).toBe(box);
  fireEvent.change(box, { target: { value: "再问" } });
  await askNow();
  expect(ask).toHaveBeenLastCalledWith("t", "再问", null, expect.any(Number), null);
});

test("going back to the shelf waits until the notes are saved, and stays when they cannot be", async () => {
  const { api, kept } = fakeNotes({ ARP: "一" });
  const { onLeave } = setup({}, api);
  fireEvent.click(await screen.findByRole("button", { name: "笔记" }));
  fireEvent.click(await screen.findByRole("button", { name: "ARP" }));
  await waitFor(() => editorIn());
  api.saveNote.mockImplementationOnce(() => Promise.reject(new ApiFailure("offline", "连不上 WL。", true)));
  type(editorIn(), "加");
  fireEvent.click(screen.getByRole("button", { name: "书架" }));
  await screen.findByText("连不上 WL。");
  expect(onLeave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "书架" }));
  await waitFor(() => expect(onLeave).toHaveBeenCalled());
  expect(kept.get("ARP")?.text).toBe("一加");
});

test("a passage from the book says which page it is from, and opens the notes", async () => {
  const { api, kept } = fakeNotes();
  const blocks = vi.fn<Api["blocks"]>(() => Promise.resolve([{ id: "x", bookId: "b", page: 1, order: 0, type: "text", text: "ARP 用于解析。", bbox: [0.1, 0.1, 0.5, 0.5], parser: "p" }]));
  setup({}, { ...api, blocks });
  const page = await screen.findByRole("group", { name: "第 1 页" });
  await waitFor(() => expect(page.querySelector(".block")).toBeTruthy());   // the words of the page have come
  const at = (x: number, y: number) => ({ clientX: x, clientY: y, button: 0, pointerId: 1, isPrimary: true });
  fireEvent.pointerDown(page, at(50, 50));
  fireEvent.pointerMove(page, at(700, 700));
  fireEvent.pointerUp(page, at(700, 700));
  await screen.findByText("ARP 用于解析。");
  fireEvent.click(screen.getByRole("button", { name: "记到笔记" }));
  await waitFor(() => expect(textIn(editorIn())).toBe("> ARP 用于解析。\n> （《书》第 1 页）\n\n"));
  expect([...kept.keys()]).toEqual(["书"]);
  await waitFor(() => expect(screen.queryByText(/选中了第 1 页的内容/)).toBeNull());
});

test("the width chosen before there were notes still holds", async () => {
  localStorage.setItem("wl:split", "40");
  setup();
  expect((await screen.findByRole("separator", { name: "调整两栏宽度" })).getAttribute("aria-valuenow")).toBe("40");
});

test("the questions of the open section can be shown and hidden, also from the contents", async () => {
  const row = { threadId: "t", kind: "main", messageId: "q", order: 1, text: "怎么工作", about: null, from: null, answers: [], followUps: 0, status: "done" } as const;
  setup({}, { questions: () => Promise.resolve([{ ...row, answers: [] }]) });
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "问题" });
  expect(button.disabled).toBe(true);   // no section is open
  fireEvent.click(await screen.findByRole("button", { name: /4\.2 寻址方式/ }));
  await screen.findByLabelText("你的问题");
  expect(screen.queryByRole("tree")).toBeNull();
  fireEvent.click(button);
  await screen.findByRole("tree", { name: "4.2 寻址方式的问题" });
  fireEvent.click(screen.getByRole("button", { name: "目录" }));
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(screen.queryByRole("navigation", { name: "目录" })).toBeNull();
  await screen.findByRole("tree");
  fireEvent.click(button);
  expect(screen.queryByRole("tree")).toBeNull();
});
