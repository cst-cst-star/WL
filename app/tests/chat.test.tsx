// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Message, Section, SelectionInput, StudyEvent, Thread } from "../shared/contracts.ts";
import { ApiFailure, type Api, type Attached } from "../web/api.ts";
import { Chat } from "../web/Chat.tsx";
import { quoteOf } from "../web/Conversation.tsx";
import { Markdown } from "../web/Markdown.tsx";

const SECTION: Section = { id: "s", bookId: "b", title: "4.2 寻址方式", level: 1, order: 0, startPage: 2, endPage: 3, source: "outline" };
const MAIN: Thread = { id: "main", sectionId: "s", kind: "main", origin: null };
const PICKED: SelectionInput = { page: 2, bbox: [0, 0, 1, 1], blockIds: ["x"], text: "间接寻址", image: null };
const SIDE: Thread = { id: "side", sectionId: "s", kind: "side", origin: { selection: { id: "sel", page: 2, text: "间接寻址", hasImage: false } } };
const message = (threadId: string, order: number, text: string, over: Partial<Message> = {}): Message => ({
  id: `${threadId}-${order}`, threadId, order, role: order % 2 ? "assistant" : "user", text, selection: null, quote: null, status: "done", error: null, citations: [], steps: [], sources: [], files: [], usage: null, ...over,
});

function setup({ talk = {}, attached = null, ...replace }: { talk?: Record<string, Message[]>; attached?: Attached | null } & Partial<Api> = {}) {
  const listeners = new Map<string, (event: StudyEvent) => void>();
  const api = {
    threads: vi.fn(() => Promise.resolve({ main: MAIN })),
    events: (id: string, listener: (event: StudyEvent) => void) => {
      listeners.set(id, listener);
      queueMicrotask(() => act(() => listener({ type: "snapshot", messages: talk[id] ?? [] })));
      return () => { listeners.delete(id); };
    },
    ask: vi.fn(() => Promise.resolve(undefined)), stop: vi.fn(() => Promise.resolve(undefined)), retryAnswer: vi.fn(() => Promise.resolve(undefined)),
    openSide: vi.fn(() => Promise.resolve(SIDE)), selectionImageUrl: (id: string) => `/api/selections/${id}/image`,
    auth: () => Promise.resolve({ connected: false, provider: "openai", model: "m", signingIn: false, problem: null }),
    ...replace,
  };
  const onAttach = vi.fn();
  const onPage = vi.fn();
  const onRecord = vi.fn(() => Promise.resolve(true));
  const view = (now: Attached | null) => <Chat api={api as unknown as Api} section={SECTION} page={7} note="ARP" attached={now} onAttach={onAttach} onPage={onPage} onRecord={onRecord} />;
  const { rerender } = render(view(attached));
  return { api, onAttach, onPage, onRecord, attach: (now: Attached | null) => rerender(view(now)), tell: (id: string, event: StudyEvent) => act(() => listeners.get(id)?.(event)), listeners };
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

test.each([["the button", "click"], ["Esc", "key"]])("closing with %s stops the answer, and nothing leads back to it", async (_name, way) => {
  const stop = vi.fn<Api["stop"]>().mockRejectedValue(new ApiFailure("offline", "连不上 WL。", true));
  setup({ attached: { selection: PICKED }, talk: { side: ANSWERING }, stop });
  const dialog = await openSide();
  await within(dialog).findByText("侧面");
  if (way === "click") await userEvent.click(within(dialog).getByRole("button", { name: "关闭侧问" }));
  else await userEvent.type(within(dialog).getByLabelText("追问"), "{Escape}");
  expect(stop).toHaveBeenCalledWith("side");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("侧面")).toBeNull();
  expect(screen.queryByRole("button", { name: /侧问记录|全部侧问/ })).toBeNull();
  expect(document.activeElement).toBe(await box());
});

test("a second side question takes the place of the first, which is stopped", async () => {
  const openings = vi.fn<Api["openSide"]>().mockResolvedValueOnce(SIDE).mockResolvedValueOnce({ ...SIDE, id: "side2" });
  const { api } = setup({ attached: { selection: PICKED }, talk: { side: ANSWERING, side2: [message("side2", 0, "第二个")] }, openSide: openings });
  await within(await openSide()).findByText("侧面");
  await openSide();
  await screen.findByText("第二个");
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(api.stop).toHaveBeenCalledWith("side");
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
  expect(onRecord).toHaveBeenLastCalledWith(PICKED.text, PICKED.page);
  expect(onAttach).not.toHaveBeenCalled();   // it did not get there
  await userEvent.click(screen.getByRole("button", { name: "记到笔记" }));
  await waitFor(() => expect(onAttach).toHaveBeenCalledWith(null));
  attach({ messageId: "main-1", quote: "两次访存" });
  await userEvent.click(screen.getByRole("button", { name: "记到笔记" }));
  expect(onRecord).toHaveBeenLastCalledWith("两次访存", null);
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
  expect(onRecord).toHaveBeenLastCalledWith("侧面回答", null);
  await waitFor(() => expect(within(dialog).queryByRole("button", { name: "记到笔记" })).toBeNull());
  expect(onAttach).not.toHaveBeenCalled();
});
