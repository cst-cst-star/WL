// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Message, QuestionRow, Section, SelectionInput, StudyEvent, Thread } from "../shared/contracts.ts";
import { ApiFailure, type Api, type Attached } from "../web/api.ts";
import { Chat } from "../web/Chat.tsx";
import { quoteOf } from "../web/Conversation.tsx";
import { Drafts } from "../web/drafts.ts";
import { Markdown } from "../web/Markdown.tsx";

const SECTION: Section = { id: "s", bookId: "b", title: "4.2 寻址方式", level: 1, order: 0, startPage: 2, endPage: 3, source: "outline" };
const MAIN: Thread = { id: "main", sectionId: "s", kind: "main", origin: null };
const PICKED: SelectionInput = { page: 2, bbox: [0, 0, 1, 1], blockIds: ["x"], text: "间接寻址", image: null };
const SIDE: Thread = { id: "side", sectionId: "s", kind: "side", origin: { selection: { id: "sel", page: 2, text: "间接寻址", hasImage: false } } };
const message = (threadId: string, order: number, text: string, over: Partial<Message> = {}): Message => ({
  id: `${threadId}-${order}`, threadId, order, role: order % 2 ? "assistant" : "user", text, selection: null, quote: null, status: "done", error: null, citations: [], steps: [], sources: [], files: [], usage: null, ...over,
});

function setup({ talk = {}, attached = null, rows = [], shown = false, drafts = new Drafts(), ...replace }: { talk?: Record<string, Message[]>; attached?: Attached | null; rows?: QuestionRow[]; shown?: boolean; drafts?: Drafts } & Partial<Api> = {}) {
  const listeners = new Map<string, (event: StudyEvent) => void>();
  const api = {
    threads: vi.fn(() => Promise.resolve({ main: MAIN })),
    events: (id: string, listener: (event: StudyEvent) => void) => {
      listeners.set(id, listener);
      queueMicrotask(() => act(() => listener({ type: "snapshot", messages: talk[id] ?? [] })));
      return () => { listeners.delete(id); };
    },
    ask: vi.fn(() => Promise.resolve(undefined)), stop: vi.fn(() => Promise.resolve(undefined)), retryAnswer: vi.fn(() => Promise.resolve(undefined)),
    openSide: vi.fn(() => Promise.resolve(SIDE)), questions: vi.fn(() => Promise.resolve(rows)),
    thread: vi.fn((id: string) => {
      const { from = null, about = null } = rows.find(({ threadId }) => threadId === id) ?? {};
      return Promise.resolve<Thread>({ ...SIDE, id, origin: from !== null && about && "quote" in about ? { messageId: from, quote: about.quote } : null });
    }), selectionImageUrl: (id: string) => `/api/selections/${id}/image`,
    auth: () => Promise.resolve({ connected: false, provider: "openai", model: "m", signingIn: false, problem: null }),
    ...replace,
  };
  const onAttach = vi.fn();
  const onPage = vi.fn();
  const onRecord = vi.fn(() => Promise.resolve(true));
  const onQuestions = vi.fn();
  const view = (now: Attached | null) => <Chat api={api as unknown as Api} section={SECTION} page={7} note="ARP" attached={now} onAttach={onAttach} onPage={onPage} onRecord={onRecord} drafts={drafts} questions={shown} onQuestions={onQuestions} />;
  const { rerender, unmount } = render(view(attached));
  return { api, onAttach, onPage, onRecord, onQuestions, drafts, unmount, attach: (now: Attached | null) => rerender(view(now)), tell: (id: string, event: StudyEvent) => act(() => listeners.get(id)?.(event)), listeners };
}
const box = () => screen.findByLabelText<HTMLTextAreaElement>("你的问题");

beforeEach(() => { Element.prototype.scrollTo = () => {}; });
afterEach(cleanup);

test("formulas are typeset, also in the notation models prefer", () => {
  const { container } = render(<Markdown text={"由 $x^2$ 与 \\(y\\) 得\n\\[\nz\n\\]"} files={[]} />);
  expect(container.querySelectorAll(".katex")).toHaveLength(3);
  expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
});

test("HTML and pictures in an answer stay words, and links are harmless", () => {
  const { container } = render(<Markdown text={"<img src=x onerror=alert(1)> 类型 vector<int> <b>粗</b>\n\n<script>alert(1)</script>\n\n![图](https://evil.example/p.png) [点](javascript:alert(1)) **结论：**对"} files={[]} />);
  expect(container.querySelector("img, script, b, iframe")).toBeNull();
  expect(container.textContent).toContain("vector<int>");
  expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  expect([...container.querySelectorAll("a")].filter((a) => /javascript/i.test(a.href))).toEqual([]);
  expect(container.querySelector("strong, [data-streamdown=strong]")?.textContent).toBe("结论");
});

test("an empty conversation only says what can be done; an answer grows as it arrives and can be stopped", async () => {
  const { api, tell } = setup();
  await screen.findByText(/直接提问/);
  expect(screen.queryByRole("button", { name: /开始讲|继续讲/ })).toBeNull();
  tell("main", { type: "message", message: message("main", 0, "讲") });
  tell("main", { type: "message", message: message("main", 1, "", { status: "streaming" }) });
  await userEvent.click(screen.getByRole("button", { name: "停止" }));
  expect(api.stop).toHaveBeenCalledWith("main");
  tell("main", { type: "delta", messageId: "main-1", text: "间接" });
  tell("main", { type: "delta", messageId: "main-1", text: "寻址" });
  await screen.findByText("间接寻址");
});

test("what the AI did is shown before it has said anything, and pages lead to the book", async () => {
  const { onPage, tell } = setup();
  await screen.findByText(/直接提问/);   // the snapshot is there, and will not replace what is told next
  tell("main", { type: "message", message: message("main", 0, "讲") });
  const version = "a".repeat(64);
  tell("main", { type: "message", message: message("main", 1, "", { status: "streaming", files: [{ name: "arp.html", version }], steps: [
    { kind: "contents", failed: false }, { kind: "pages", from: 159, to: 160, failed: false }, { kind: "pages", from: 3, to: 3, failed: true }, { kind: "book", words: "广播", failed: false },
    { kind: "web", query: "ARP 协议", url: null, failed: false }, { kind: "web", query: null, url: "https://example.org/arp", failed: false },
    { kind: "history", words: null, failed: false }, { kind: "write", name: "arp.html", failed: false }, { kind: "write", name: "../x", failed: true }] }) });
  const list = screen.getByRole("list", { name: "AI 做了什么" });
  expect([...list.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
    "看了目录", "翻了第 159–160 页", "翻了第 3 页（没成功）", "在书里找“广播”", "搜了网页：ARP 协议", "打开了网页 example.org", "查了学习记录", "写了文件 arp.html", "写了文件 ../x（没成功）"]);
  await userEvent.click(within(list).getByRole("button", { name: "第 159–160 页" }));
  expect(onPage).toHaveBeenCalledWith(159);
  expect(within(list).getByRole<HTMLAnchorElement>("link", { name: "arp.html" }).getAttribute("href")).toBe(`/api/files/${version}/arp.html`);
});

test.each([[{ input: 9000, cached: 4600, output: 400 }, "约 1.4 万 token"], [{ input: 9000, cached: 400, output: 420 }, "约 9,800 token"]])("sources can be opened, and %j is shown as %s", async (usage, words) => {
  setup({ talk: { main: [message("main", 0, "一"), message("main", 1, "答", { usage, sources: [{ url: "https://example.org/arp", title: "ARP 详解" }] })] } });
  const link = await screen.findByRole<HTMLAnchorElement>("link", { name: "ARP 详解" });
  expect([link.href, link.target, link.rel]).toEqual(["https://example.org/arp", "_blank", "noopener noreferrer"]);
  expect(screen.getByText(words)).toBeTruthy();
});

test("files an answer points to open as they were then; others stay words", () => {
  const files = [{ name: "图/arp.html", version: "b".repeat(64) }];
  const text = "![过程](图/arp.html)\n\n[打开](sandbox:/mnt/data/%E5%9B%BE/arp.html)\n\n[没有](none.html) [网页](https://example.org/)";
  const { rerender, container } = render(<Markdown text={text} files={[]} />);
  expect(container.querySelectorAll("a")).toHaveLength(1);
  expect(container.textContent).toContain("没有");
  rerender(<Markdown text={text} files={files} />);
  const links = [...container.querySelectorAll<HTMLAnchorElement>("a:not(.demo a)")];
  expect(links.map((link) => link.textContent)).toEqual(["打开", "网页"]);
  expect(screen.getAllByRole("button", { name: "运行" })).toHaveLength(1);
  expect(new URL(links[0]?.href ?? "").pathname).toBe(`/api/files/${"b".repeat(64)}/${encodeURIComponent("图/arp.html")}`);
  for (const link of links) expect([link.target, link.rel]).toEqual(["_blank", expect.stringContaining("noopener")]);
  expect(container.querySelector("img, iframe")).toBeNull();
});

test("an SVG the AI wrote is shown where the answer puts it", () => {
  const svg = { name: "tcp.svg", version: "c".repeat(64) };
  const files = [svg, { name: "arp.html", version: "b".repeat(64) }];
  const { container } = render(<Markdown text={"![三次握手](tcp.svg)\n\n[打开](tcp.svg) ![过程](arp.html) ![没有](none.svg)"} files={files} />);
  const pictures = [...container.querySelectorAll("img")];
  expect(pictures.map((picture) => [picture.alt, new URL(picture.src).pathname])).toEqual([["三次握手", `/api/files/${svg.version}/tcp.svg/content`]]);
  expect([...container.querySelectorAll<HTMLAnchorElement>("a:not(.demo a)")].map((link) => [link.textContent, new URL(link.href).pathname])).toEqual([
    ["打开", `/api/files/${svg.version}/tcp.svg`]]);
  expect(screen.getByRole("button", { name: "运行" })).toBeTruthy();
  expect(container.textContent).toContain("没有");
});

test.each(["https://evil.example/p.svg", "http://127.0.0.1:4870/api/books", `${location.origin}/api/books`, `/api/files/${"c".repeat(64)}/a.svg/content`])("%s is not fetched as a picture", (address) => {
  const { container } = render(<Markdown text={`![图](${address})`} files={[{ name: "tcp.svg", version: "c".repeat(64) }]} />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("图");
});

test("an SVG that cannot be shown leads to its file", () => {
  render(<Markdown text="前文 ![三次握手](tcp.svg)" files={[{ name: "tcp.svg", version: "c".repeat(64) }]} />);
  fireEvent.error(screen.getByRole("img", { name: "三次握手" }));
  expect(screen.getByText(/这张图显示不出来/)).toBeTruthy();
  const link = screen.getByRole<HTMLAnchorElement>("link", { name: "三次握手" });
  expect([new URL(link.href).pathname, link.target, link.rel]).toEqual([`/api/files/${"c".repeat(64)}/tcp.svg`, "_blank", "noopener noreferrer"]);
  expect(screen.queryByRole("img")).toBeNull();
});

test("Enter sends, Shift+Enter does not, and neither does Enter that confirms a Chinese word", async () => {
  const { api } = setup();
  const input = await box();
  await userEvent.type(input, "为什么{Shift>}{Enter}{/Shift}呢");
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(api.ask).not.toHaveBeenCalled();
  await userEvent.type(input, "{Enter}");
  expect(api.ask).toHaveBeenCalledWith("main", "为什么\n呢", null, 7, "ARP");
  await waitFor(() => expect(input.value).toBe(""));
});

test("a question that was refused stays in the box, with the reason", async () => {
  setup({ ask: () => Promise.reject(new ApiFailure("thread_busy", "上一个问题还在回答，等它答完或先停止。", false)) });
  const input = await box();
  await userEvent.type(input, "为什么{Enter}");
  expect((await screen.findByRole("alert")).textContent).toContain("上一个问题还在回答");
  expect(input.value).toBe("为什么");
});

test("a selection can go to the main conversation or become a side question, also without typing anything", async () => {
  const { api, onAttach } = setup({ attached: { selection: PICKED } });
  await box();
  expect(screen.getByText("间接寻址")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "问主对话" }));
  expect(api.ask).toHaveBeenCalledWith("main", "讲解选中的内容", { selection: PICKED }, 7, "ARP");
  await waitFor(() => expect(onAttach).toHaveBeenCalledWith(null));
  await userEvent.type(await box(), "它是什么");
  await userEvent.click(screen.getByRole("button", { name: "侧问" }));
  expect(api.openSide).toHaveBeenCalledWith("s", { selection: PICKED });
  await waitFor(() => expect(api.ask).toHaveBeenLastCalledWith("side", "它是什么", null, 7, "ARP"));
  await screen.findByRole("dialog", { name: "侧问" });
});

test("a side question that could not be sent is not opened twice when sent again", async () => {
  const ask = vi.fn<Api["ask"]>().mockRejectedValueOnce(new ApiFailure("offline", "连不上 WL。", true)).mockResolvedValue(undefined);
  const { api } = setup({ attached: { selection: PICKED }, ask });
  await userEvent.type(await box(), "它是什么");
  await userEvent.click(screen.getByRole("button", { name: "侧问" }));
  await screen.findByText("连不上 WL。");
  const dialog = await screen.findByRole("dialog", { name: "侧问" });
  expect(within(dialog).getByLabelText<HTMLTextAreaElement>("追问").value).toBe("它是什么");
  await userEvent.click(within(dialog).getByRole("button", { name: "发送" }));
  expect(ask).toHaveBeenLastCalledWith("side", "它是什么", null, 7, "ARP");
  expect(api.openSide).toHaveBeenCalledTimes(1);
});

test("words of an answer can go to the main conversation or start a side question", async () => {
  const { api, onAttach, attach } = setup({ talk: { main: [message("main", 0, "讲"), message("main", 1, "间接寻址需要两次访存")] } });
  const answer = await screen.findByText("间接寻址需要两次访存");
  const range = document.createRange();
  range.setStart(answer.firstChild ?? answer, 6);
  range.setEnd(answer.firstChild ?? answer, 10);
  getSelection()?.removeAllRanges();
  getSelection()?.addRange(range);
  fireEvent.mouseUp(answer);
  const quote = { messageId: "main-1", quote: "两次访存" };
  expect(onAttach).toHaveBeenCalledWith(quote);
  attach(quote);
  await userEvent.click(screen.getByRole("button", { name: "问主对话" }));
  expect(api.ask).toHaveBeenCalledWith("main", "讲解选中的内容", quote, 7, "ARP");
  await userEvent.click(screen.getByRole("button", { name: "侧问" }));
  expect(api.openSide).toHaveBeenCalledWith("s", quote);
});

test("words marked across a page leave its buttons out", () => {
  const { container } = render(<div data-answer="m"><Markdown text={"前文\n\n![过程](arp.html)\n\n后文"} files={[{ name: "arp.html", version: "b".repeat(64) }]} /></div>);
  expect(screen.getByRole("button", { name: "运行" })).toBeTruthy();
  const selected = getSelection();
  selected?.selectAllChildren(container.firstElementChild!);
  expect(quoteOf(selected)?.quote.replace(/\s+/g, " ").replace("前文后文", "前文 后文")).toBe("前文 后文");
});

test("a paragraph marked with three clicks counts, although the mark then ends where the next thing begins", () => {
  const { container } = render(<div><div data-answer="m"><p>前文</p><p>最后一段</p></div><p id="next">约 100 token</p></div>);
  const range = document.createRange();
  range.setStart(container.querySelectorAll("p")[1]!.firstChild!, 0);
  range.setEnd(container.querySelector("#next")!, 0);
  const selected = getSelection();
  selected?.removeAllRanges();
  selected?.addRange(range);
  expect(quoteOf(selected)).toEqual({ messageId: "m", quote: "最后一段" });
  range.setEnd(container.querySelector("#next")!.firstChild!, 2);
  expect(quoteOf(selected)).toBeNull();
});

test("without anything picked, a question can go either way too, but has to be typed", async () => {
  const { api } = setup({ openSide: vi.fn(() => Promise.resolve({ ...SIDE, origin: null })) });
  const input = await box();
  const names = ["侧问", "问主对话"];
  for (const name of names) expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
  await userEvent.type(input, "随便问问");
  await userEvent.click(screen.getByRole("button", { name: "侧问" }));
  const dialog = await screen.findByRole("dialog", { name: "侧问" });
  expect(api.openSide).toHaveBeenCalledWith("s", null);
  expect(api.ask).toHaveBeenLastCalledWith("side", "随便问问", null, 7, "ARP");
  expect(dialog.querySelector(".side-origin")).toBeNull();
  await userEvent.type(input, "主线{Enter}");
  expect(api.ask).toHaveBeenLastCalledWith("main", "主线", null, 7, "ARP");
});

test("a side question can be asked while the main answer is being written, with nothing picked", async () => {
  const { api } = setup({ talk: { main: [message("main", 0, "讲"), message("main", 1, "一段", { status: "streaming" })] } });
  await screen.findByText("一段");
  await userEvent.type(await box(), "随便问问");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "问主对话" }).disabled).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "侧问" }));
  await waitFor(() => expect(api.openSide).toHaveBeenCalledWith("s", null));
});

test("a question shows the words of an answer it was about", async () => {
  setup({ talk: { main: [message("main", 0, "为什么", { quote: { messageId: "x", quote: "两次访存" } })] } });
  expect((await screen.findByText("两次访存")).closest("blockquote")).toBeTruthy();
});

test.each([["failed", ""], ["interrupted", "一半"]] as const)("an answer that %s says why and can be tried again; an earlier one cannot", async (status, text) => {
  const error = { code: "stream_interrupted", message: "回答到一半断开了，请重试。", retryable: true };
  const { api } = setup({ talk: { main: [message("main", 0, "一"), message("main", 1, "旧", { status, error }), message("main", 2, "二"), message("main", 3, text, { status, error })] } });
  expect(await screen.findAllByText("回答到一半断开了，请重试。")).toHaveLength(2);
  const again = screen.getAllByRole("button", { name: "重试" });
  expect(again).toHaveLength(1);
  if (again[0]) await userEvent.click(again[0]);
  expect(api.retryAnswer).toHaveBeenCalledWith("main-3");
});

test("an answer that failed because nobody is signed in offers to sign in right there", async () => {
  setup({ talk: { main: [message("main", 0, "一"), message("main", 1, "", { status: "failed", error: { code: "not_connected", message: "还没有登录 ChatGPT。", retryable: false } })] } });
  await screen.findByText("还没有登录 ChatGPT。");
  await screen.findByRole("button", { name: "登录 ChatGPT" });
});

test("the pages an answer relies on lead back to the book", async () => {
  const { onPage } = setup({ talk: { main: [message("main", 0, "一"), message("main", 1, "因为（p.3）", { citations: [{ ref: "b1", page: 3 }, { ref: "b2", page: 3 }, { ref: "b4", page: 2 }] })] } });
  expect(await screen.findAllByRole("button", { name: /^第 \d+ 页$/ })).toHaveLength(2);
  await userEvent.click(screen.getByRole("button", { name: "第 3 页" }));
  expect(onPage).toHaveBeenCalledWith(3);
});

test("a question shows what it was about", async () => {
  setup({ talk: { main: [message("main", 0, "图里是什么", { selection: { id: "sel", page: 2, text: "", hasImage: true } })] } });
  expect((await screen.findByAltText<HTMLImageElement>("第 2 页的截图")).getAttribute("src")).toBe("/api/selections/sel/image");
});

test("a conversation that cannot be loaded says so and can be loaded again", async () => {
  const threads = vi.fn<Api["threads"]>().mockRejectedValueOnce(new ApiFailure("offline", "连不上 WL。", true)).mockResolvedValue({ main: MAIN });
  setup({ threads });
  await screen.findByText("连不上 WL。");
  await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
  await box();
});

/** Asks a side question about the selection and waits for its window. */
async function openSide() {
  await userEvent.type(await box(), "它是什么");
  await userEvent.click(screen.getByRole("button", { name: "侧问" }));
  return screen.findByRole("dialog", { name: "侧问" });
}
const ANSWERING = [message("side", 0, "它是什么"), message("side", 1, "侧面", { status: "streaming" })];

test("a side question lies over the main conversation, which goes on underneath without moving", async () => {
  const { tell, api } = setup({ attached: { selection: PICKED }, talk: { main: [message("main", 0, "讲"), message("main", 1, "一段", { status: "streaming" })], side: ANSWERING } });
  const list = (await screen.findByText("一段")).closest<HTMLElement>(".talk");
  if (!list) throw new Error("no scrolling list");
  vi.spyOn(list, "scrollHeight", "get").mockReturnValue(500);
  const dialog = await openSide();
  await within(dialog).findByText("侧面");
  list.scrollTop = 460;
  tell("main", { type: "delta", messageId: "main-1", text: "乙" });
  expect(list.isConnected).toBe(true);
  expect(list.scrollTop).toBe(460);
  tell("side", { type: "message", message: message("side", 1, "侧面回答") });
  await userEvent.type(within(dialog).getByLabelText("追问"), "再说说{Enter}");
  expect(api.ask).toHaveBeenLastCalledWith("side", "再说说", null, 7, "ARP");
  await userEvent.click(within(dialog).getByRole("button", { name: "关闭侧问" }));
  tell("main", { type: "delta", messageId: "main-1", text: "丙" });
  expect(list.scrollTop).toBe(460);
});

const row = (threadId: string, messageId: string, order: number, over: Partial<QuestionRow> = {}): QuestionRow =>
  ({ threadId, kind: threadId === "main" ? "main" : "side", messageId, order, text: `问${messageId}`, about: null, from: null, answers: [`${threadId}-1`], followUps: 0, status: "done", ...over });
const DEEP = [row("main", "main-0", 0), row("one", "one-0", 2, { from: "main-1", about: { quote: "一段" } }), row("two", "two-0", 4, { from: "one-1", about: { quote: "第一层" } })];
const DEEP_TALK = {
  main: [message("main", 0, "主线问题"), message("main", 1, "主线的一段")],
  one: [message("one", 0, "问一"), message("one", 1, "第一层的回答")], two: [message("two", 0, "问二"), message("two", 1, "第二层的回答")],
};
const inDialog = async () => within(await screen.findByRole("dialog", { name: "侧问" }));
/** Marks all the words of an answer, as with the mouse. */
function mark(words: HTMLElement) {
  getSelection()?.selectAllChildren(words);
  fireEvent.mouseUp(words);
}

test.each([["the button", "click"], ["Esc", "key"]])("closing with %s only puts the side question away; what was typed is there again", async (_name, way) => {
  const { api } = setup({ rows: DEEP, shown: true, talk: { ...DEEP_TALK, one: ANSWERING } });
  await userEvent.click(await screen.findByText("问one-0"));
  const dialog = await inDialog();
  await dialog.findByText("侧面");
  await userEvent.type(dialog.getByLabelText("追问"), "写了一半");
  if (way === "click") await userEvent.click(dialog.getByRole("button", { name: "关闭侧问" }));
  else await userEvent.type(dialog.getByLabelText("追问"), "{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(await box());
  await userEvent.click(screen.getByText("问two-0"));
  await (await inDialog()).findByText("第二层的回答");
  expect((await inDialog()).getByLabelText<HTMLTextAreaElement>("追问").value).toBe("");
  await userEvent.click(screen.getByText("问one-0"));
  await (await inDialog()).findByText("侧面");
  const field = (await inDialog()).getByLabelText<HTMLTextAreaElement>("追问");
  expect(field.value).toBe("写了一半");
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(api.stop).not.toHaveBeenCalled();
  await userEvent.click((await inDialog()).getByRole("button", { name: "停止" }));
  expect(api.stop).toHaveBeenCalledExactlyOnceWith("one");
});

test("leaving the section stops nothing and keeps what was typed", async () => {
  const drafts = new Drafts();
  const first = setup({ rows: DEEP, shown: true, talk: DEEP_TALK, drafts });
  await userEvent.type(await box(), "主线草稿");
  await userEvent.click(await screen.findByText("问one-0"));
  await userEvent.type((await inDialog()).getByLabelText("追问"), "侧问草稿");
  first.unmount();
  expect(first.api.stop).not.toHaveBeenCalled();
  setup({ rows: DEEP, shown: true, talk: DEEP_TALK, drafts });
  expect((await box()).value).toBe("主线草稿");
  await userEvent.click(await screen.findByText("问one-0"));
  const field = (await inDialog()).getByLabelText<HTMLTextAreaElement>("追问");
  expect(field.value).toBe("侧问草稿");
  await userEvent.type(field, "{Enter}");
  await waitFor(() => expect(field.value).toBe(""));
});

test("words that could not be sent are there again, also when the window was closed meanwhile", async () => {
  let refuse = (_error: Error) => {};
  setup({ rows: DEEP, shown: true, talk: DEEP_TALK, ask: () => new Promise((_resolve, reject) => { refuse = reject; }) });
  await userEvent.click(await screen.findByText("问one-0"));
  await userEvent.type((await inDialog()).getByLabelText("追问"), "再说说{Enter}");
  await userEvent.click((await inDialog()).getByRole("button", { name: "关闭侧问" }));
  act(() => refuse(new ApiFailure("offline", "连不上 WL。", true)));
  await userEvent.click(screen.getByText("问one-0"));
  const dialog = await inDialog();
  expect(dialog.getByLabelText<HTMLTextAreaElement>("追问").value).toBe("再说说");
  expect(dialog.getByText("连不上 WL。")).toBeTruthy();
});

test("a side question that never got sent gives its words back when it is closed, since no list shows it", async () => {
  setup({ attached: { selection: PICKED }, ask: () => Promise.reject(new ApiFailure("offline", "连不上 WL。", true)) });
  await openSide();
  await userEvent.click((await inDialog()).getByRole("button", { name: "关闭侧问" }));
  expect((await box()).value).toBe("它是什么");
});

const failing = () => {
  const refuse = new Map<string, () => void>();
  const ask = vi.fn<Api["ask"]>((id) => new Promise((_resolve, reject) => { refuse.set(id, () => reject(new ApiFailure("offline", "连不上 WL。", true))); }));
  const fail = (id: string) => act(async () => { refuse.get(id)?.(); await Promise.resolve(); });
  return { ask, fail };
};

test("a side question that fails late does not push away the one chosen since, and its words go back to where they were typed", async () => {
  const { ask, fail } = failing();
  setup({ rows: DEEP, shown: true, talk: DEEP_TALK, ask });
  await userEvent.click(await screen.findByText("问one-0"));
  mark(await (await inDialog()).findByText("第一层的回答"));
  await userEvent.type((await inDialog()).getByLabelText("追问"), "它呢");
  await userEvent.click((await inDialog()).getByRole("button", { name: "再开侧问" }));
  await userEvent.click(screen.getByText("问two-0"));
  await (await inDialog()).findByText("第二层的回答");
  await fail("side");
  expect((await inDialog()).getByText("第二层的回答")).toBeTruthy();
  await userEvent.click(screen.getByText("问one-0"));
  await (await inDialog()).findByText("第一层的回答");
  expect((await inDialog()).getByLabelText<HTMLTextAreaElement>("追问").value).toBe("它呢");
});

test.each(["before", "after"])("the words of a side question that never got sent survive leaving the section %s it fails", async (when) => {
  const { ask, fail } = failing();
  const drafts = new Drafts();
  const { unmount } = setup({ ask, drafts });
  await userEvent.type(await box(), "它是什么");
  await userEvent.click(screen.getByRole("button", { name: "侧问" }));
  if (when === "after") { await fail("side"); await inDialog(); }
  unmount();
  if (when === "before") await fail("side");
  setup({ drafts });
  expect((await box()).value).toBe("它是什么");
});

test("the same when it was sent again and the window closed before that failed too", async () => {
  const { ask, fail } = failing();
  setup({ ask });
  await userEvent.type(await box(), "它是什么");
  await userEvent.click(screen.getByRole("button", { name: "侧问" }));
  await fail("side");
  await userEvent.click((await inDialog()).getByRole("button", { name: "发送" }));
  await userEvent.click((await inDialog()).getByRole("button", { name: "关闭侧问" }));
  await fail("side");
  expect((await box()).value).toBe("它是什么");
  expect(screen.getByText("连不上 WL。")).toBeTruthy();
});

test("going back up does not stop the answer being written", async () => {
  const { api } = setup({ rows: DEEP, shown: true, talk: { ...DEEP_TALK, two: [message("two", 0, "问二"), message("two", 1, "还在写", { status: "streaming" })] } });
  await userEvent.click(await screen.findByText("问two-0"));
  await (await inDialog()).findByText("还在写");
  await userEvent.click((await inDialog()).getByRole("button", { name: "返回上一层" }));
  await (await inDialog()).findByText("第一层的回答");
  expect(api.stop).not.toHaveBeenCalled();
});

test("a side question about the answer to a follow-up says so", async () => {
  const rows = [DEEP[0]!, { ...DEEP[1]!, answers: ["one-1", "one-3"], followUps: 1 }, { ...DEEP[2]!, from: "one-3" }];
  setup({ rows, shown: true, talk: DEEP_TALK });
  await userEvent.click(await screen.findByText("问two-0"));
  expect(await (await inDialog()).findByText("从「问one-0」追问 1 的回答里问的")).toBeTruthy();
});

test("a side question says where it came from and leads back up, level by level", async () => {
  setup({ rows: DEEP, shown: true, talk: DEEP_TALK });
  await userEvent.click(await screen.findByText("问two-0"));
  await (await inDialog()).findByText("第二层的回答");
  expect((await inDialog()).getByText(/从「问one-0」的回答/)).toBeTruthy();
  await userEvent.click((await inDialog()).getByRole("button", { name: "返回上一层" }));
  await (await inDialog()).findByText("第一层的回答");
  expect((await inDialog()).getByText(/从「问main-0」的回答/)).toBeTruthy();
  expect((await inDialog()).queryByRole("button", { name: "返回上一层" })).toBeNull();
});

test("only the question chosen last is shown", async () => {
  const arrive = new Map<string, () => void>();
  setup({ rows: DEEP, shown: true, talk: DEEP_TALK, thread: (id) => new Promise((resolve) => { arrive.set(id, () => resolve({ ...SIDE, id, origin: null })); }) });
  await userEvent.click(await screen.findByText("问one-0"));
  await userEvent.click(screen.getByText("问two-0"));
  await act(async () => { arrive.get("two")?.(); await Promise.resolve(); });
  await act(async () => { arrive.get("one")?.(); await Promise.resolve(); });
  await (await inDialog()).findByText("第二层的回答");
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

test("a question of the main conversation is scrolled to, and the tree and the window make way", async () => {
  const { onQuestions } = setup({ rows: DEEP, shown: true, talk: DEEP_TALK });
  await userEvent.click(await screen.findByText("问one-0"));
  await inDialog();
  const asked = screen.getByText("主线问题").closest<HTMLElement>(".asked");
  const list = asked?.closest<HTMLElement>(".talk");
  if (!asked || !list) throw new Error("no list");
  vi.spyOn(asked, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 340, 10, 10));
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 10, 10));
  list.scrollTop = 500;
  await userEvent.click(screen.getByText("问main-0"));
  expect(list.scrollTop).toBe(800);
  expect(asked.className).toContain("shown");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onQuestions).toHaveBeenCalledWith(false);
});

test("a question chosen before the conversation has arrived is scrolled to once it has", async () => {
  const { tell } = setup({ rows: DEEP, shown: true });
  await userEvent.click(await screen.findByText("问main-0"));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return new DOMRect(0, this.matches("[data-question]") ? 340 : 40, 10, 10); });
  try {
    tell("main", { type: "snapshot", messages: DEEP_TALK.main });
    const list = screen.getByText("主线问题").closest(".talk");
    expect(list?.scrollTop).toBe(300);
    tell("main", { type: "delta", messageId: "main-1", text: "又" });
    expect(list?.scrollTop).toBe(300);   // only once
  } finally {
    vi.restoreAllMocks();
  }
});

test("an answer shows its side questions: one opens at once, several can be chosen from, also in the window", async () => {
  const more = row("three", "three-0", 6, { from: "main-1" });
  const { api } = setup({ rows: DEEP, talk: DEEP_TALK });
  await userEvent.click(await screen.findByRole("button", { name: "侧问 1" }));
  await (await inDialog()).findByText("第一层的回答");
  await userEvent.click((await inDialog()).getByRole("button", { name: "侧问 1" }));
  await (await inDialog()).findByText("第二层的回答");
  expect((await inDialog()).queryByRole("button", { name: /^侧问 \d/ })).toBeNull();
  cleanup();
  setup({ rows: [...DEEP, more], talk: DEEP_TALK });
  await userEvent.click(await screen.findByRole("button", { name: "侧问 2" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /问three-0/ }));
  await inDialog();
  expect(api.stop).not.toHaveBeenCalled();
});

test("words marked in the window can be followed up, start another side question or go to the notes", async () => {
  const { api, onRecord } = setup({ rows: DEEP, shown: true, talk: { ...DEEP_TALK, side: [message("side", 0, "新的")] } });
  await userEvent.click(await screen.findByText("问one-0"));
  const quote = { messageId: "one-1", quote: "第一层的回答" };
  mark(await (await inDialog()).findByText("第一层的回答"));
  await userEvent.click((await inDialog()).getByRole("button", { name: "发送" }));
  expect(api.ask).toHaveBeenLastCalledWith("one", "解释一下选中的内容", quote, 7, "ARP");
  await waitFor(() => expect(screen.queryByText("选中了讲解里的一段")).toBeNull());
  mark((await inDialog()).getByText("第一层的回答"));
  await userEvent.click((await inDialog()).getByRole("button", { name: "记到笔记" }));
  expect(onRecord).toHaveBeenLastCalledWith("第一层的回答", "side");
  mark((await inDialog()).getByText("第一层的回答"));
  await userEvent.type((await inDialog()).getByLabelText("追问"), "它呢");
  const looks = vi.mocked(api.questions).mock.calls.length;
  await userEvent.click((await inDialog()).getByRole("button", { name: "再开侧问" }));
  expect(api.openSide).toHaveBeenCalledWith("s", quote);
  await waitFor(() => expect(api.ask).toHaveBeenLastCalledWith("side", "它呢", null, 7, "ARP"));
  await (await inDialog()).findByText("新的");
  expect(vi.mocked(api.questions).mock.calls.length).toBeGreaterThan(looks);   // at once, not two seconds later
});

test("the tree is looked up again while it is shown, and left alone otherwise", async () => {
  vi.useFakeTimers();
  try {
    for (const [shown, times] of [[true, 3], [false, 1]] as const) {
      const { api } = setup({ rows: DEEP, shown, talk: DEEP_TALK });
      await act(() => vi.advanceTimersByTimeAsync(0));   // the section has been read, and the first look is made
      expect(api.questions).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(4500));
      expect(api.questions).toHaveBeenCalledTimes(times);
      cleanup();
    }
  } finally {
    vi.useRealTimers();
  }
});

test("a look that fails after a good one is said, what was read stays, and the next good look clears it", async () => {
  const questions = vi.fn<Api["questions"]>().mockResolvedValueOnce([]).mockResolvedValueOnce(DEEP)
    .mockRejectedValueOnce(new ApiFailure("offline", "连不上 WL。", true)).mockResolvedValue(DEEP);
  vi.useFakeTimers();
  try {
    setup({ shown: true, talk: DEEP_TALK, questions });
    await act(() => vi.advanceTimersByTimeAsync(0));   // the conversation is there, and asks for the questions
    await act(() => vi.advanceTimersByTimeAsync(0));   // which have come
    expect(screen.getByText(/还没有问过/)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getAllByRole("treeitem")).toHaveLength(3);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByRole("alert").textContent).toContain("连不上 WL。");
    expect(screen.getAllByRole("treeitem")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("the tree not being there does not touch the conversation", async () => {
  setup({ shown: true, talk: DEEP_TALK, questions: () => Promise.reject(new ApiFailure("offline", "连不上 WL。", true)) });
  await screen.findByText("主线的一段");
  expect(await screen.findByRole("button", { name: "重新读取" })).toBeTruthy();
  expect(await box()).toBeTruthy();
});

test("what is typed while a question is on its way is not lost", async () => {
  let arrived = () => {};
  setup({ ask: () => new Promise((resolve) => { arrived = () => resolve(undefined); }) });
  const input = await box();
  await userEvent.type(input, "第一问{Enter}");
  await userEvent.type(input, "第二问");
  expect(input.value).toBe("第二问");
  arrived();
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "问主对话" }).disabled).toBe(false));
  expect(input.value).toBe("第二问");
});

test("a picture that arrives late keeps the end in view, but only for someone who is there", async () => {
  setup({ talk: { main: [message("main", 0, "讲"), message("main", 1, "看图")] } });
  await screen.findByText("看图");
  const list = document.querySelector<HTMLElement>(".talk") as HTMLElement;
  let height = 1000;
  Object.defineProperties(list, { scrollHeight: { get: () => height }, clientHeight: { value: 400 } });
  const picture = list.querySelector(".answer")?.appendChild(document.createElement("img")) as HTMLImageElement;
  list.scrollTop = 600;
  fireEvent.scroll(list);
  height = 1500;
  fireEvent.scroll(list);   // the browser tells of the last scrolling only after the picture has made the text longer
  fireEvent.load(picture);
  expect(list.scrollTop).toBe(1500);
  list.scrollTop = 850;   // moved up from there before the browser has told of the scrolling to the end
  fireEvent.scroll(list);
  height = 1700;
  fireEvent.load(picture);
  expect(list.scrollTop).toBe(850);
  list.scrollTop = 300;
  fireEvent.scroll(list);
  height = 1900;
  fireEvent.load(picture);
  expect(list.scrollTop).toBe(300);
});

test("what is marked in the book or in an answer can go into the notes, and is unmarked once it is there", async () => {
  const { attach, onAttach, onRecord } = setup({ attached: { selection: PICKED } });
  await box();
  onRecord.mockResolvedValueOnce(false);
  await userEvent.click(screen.getByRole("button", { name: "记到笔记" }));
  expect(onRecord).toHaveBeenLastCalledWith(PICKED.text, { page: PICKED.page });
  expect(onAttach).not.toHaveBeenCalled();   // it did not get there
  await userEvent.click(screen.getByRole("button", { name: "记到笔记" }));
  await waitFor(() => expect(onAttach).toHaveBeenCalledWith(null));
  attach({ messageId: "main-1", quote: "两次访存" });
  await userEvent.click(screen.getByRole("button", { name: "记到笔记" }));
  expect(onRecord).toHaveBeenLastCalledWith("两次访存", "main");
});

test("a picture without words cannot go into the notes, and the reason is there", async () => {
  setup({ attached: { selection: { ...PICKED, text: "", image: "data:image/png;base64,AAAA" } } });
  await box();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "记到笔记" }).disabled).toBe(true);
  expect(screen.getByText(/这里没有识别出文字/)).toBeTruthy();
});

test("words marked in a side answer can go into the notes without touching what is marked below", async () => {
  const { onRecord, onAttach } = setup({ attached: { selection: PICKED }, talk: { side: [message("side", 0, "它是什么"), message("side", 1, "侧面回答")] } });
  const dialog = await openSide();
  const answer = await within(dialog).findByText("侧面回答");
  onAttach.mockClear();
  getSelection()?.selectAllChildren(answer);
  fireEvent.mouseUp(answer);
  await userEvent.click(within(dialog).getByRole("button", { name: "记到笔记" }));
  expect(onRecord).toHaveBeenLastCalledWith("侧面回答", "side");
  await waitFor(() => expect(within(dialog).queryByRole("button", { name: "记到笔记" })).toBeNull());
  expect(onAttach).not.toHaveBeenCalled();
});
