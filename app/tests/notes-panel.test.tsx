// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiFailure, type Api } from "../web/api.ts";
import { Notes, type NotesHandle } from "../web/notes/Notes.tsx";
import { useNotePages } from "../web/notes/use-note-pages.ts";
import { editorIn, fakeNotes, textIn, type } from "./fixtures/notes.ts";

beforeEach(() => { localStorage.clear(); vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

function setup(pages: Record<string, string> = {}, files = [] as { name: string; version: string }[]) {
  const server = fakeNotes(pages, files);
  const onOpen = vi.fn();
  let hide: (now: boolean) => void = () => undefined;
  let handle = (): NotesHandle | null => null;
  function Panel() {
    const [hidden, setHidden] = useState(false);
    const ref = useRef<NotesHandle>(null);
    hide = setHidden;
    handle = () => ref.current;
    const api = server.api as unknown as Api;
    const { pages: listed, refresh } = useNotePages(api, "b");
    return <Notes ref={ref} api={api} bookId="b" shown={!hidden} pages={listed} onChanged={refresh} onOpen={onOpen} onHide={() => setHidden(true)} />;
  }
  render(<Panel />);
  /** Not awaited inside `act`, which would hold back the page this waits for, and must not overlap with another one. */
  const record = async (passage: string, page: string) => {
    let recording: Promise<void> | undefined;
    act(() => { hide(false); });
    act(() => { recording = handle()?.record(passage, page); });
    await recording;
  };
  const flush = () => handle()?.flush() ?? Promise.resolve(false);
  return { ...server, onOpen, record, flush, hide: (now: boolean) => act(() => hide(now)) };
}
const click = (name: string | RegExp, place = screen as Pick<typeof screen, "getByRole">) => act(async () => { fireEvent.click(place.getByRole("button", { name })); await Promise.resolve(); });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const tabs = () => screen.queryAllByRole("tab").map((tab) => tab.textContent);
const name = async (text: string) => {
  fireEvent.change(screen.getByLabelText("页名"), { target: { value: text } });
  await act(async () => { fireEvent.submit(screen.getByLabelText("页名")); await Promise.resolve(); });
};
const open = async (page: string) => { await screen.findByRole("list", { name: "全部笔记" }); await click(page); await waitFor(() => editorIn()); };

test("a new page is made, written and saved without a button", async () => {
  const { kept, onOpen } = setup();
  await screen.findByText(/还没有笔记/);
  await click("新建一页");
  await name(" ARP ");
  await waitFor(() => expect(tabs()).toEqual(["ARP"]));
  expect(onOpen).toHaveBeenLastCalledWith("ARP");
  await waitFor(() => editorIn());
  type(editorIn(), "我写的");
  await pass(1100);
  expect(kept.get("ARP")?.text).toBe("我写的");
  expect(screen.getByText("已保存")).toBeTruthy();
});

test("a name that cannot be used stays in the box with the reason", async () => {
  setup();
  await click("新建一页");
  await name("a:b");
  await screen.findByText("这个页名不能用。");
  expect(screen.getByLabelText<HTMLInputElement>("页名").value).toBe("a:b");
});

test("several pages are open at once; each keeps its text, and leaving one saves it", async () => {
  const { kept, onOpen } = setup({ ARP: "一", TCP: "二" });
  await open("ARP");
  type(editorIn(), "加");
  await click("全部");
  await open("TCP");
  expect(tabs()).toEqual(["ARP", "TCP"]);
  expect(textIn(editorIn())).toBe("二");
  await waitFor(() => expect(kept.get("ARP")?.text).toBe("一加"));   // sooner than a second
  fireEvent.click(screen.getByRole("tab", { name: "ARP" }));
  expect(textIn(editorIn())).toBe("一加");
  expect(onOpen).toHaveBeenLastCalledWith("ARP");
  await click("关闭 ARP");
  await waitFor(() => expect(tabs()).toEqual(["TCP"]));
});

test("a page with words that cannot be saved does not close, and leaving the site is warned about", async () => {
  const { api } = setup({ ARP: "一" });
  await open("ARP");
  api.saveNote.mockImplementation(() => Promise.reject(new ApiFailure("offline", "连不上 WL。", true)));
  type(editorIn(), "加");
  await click("关闭 ARP");
  await screen.findByText("连不上 WL。");
  expect(tabs()).toEqual(["ARP"]);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  await pass(0);   // leaving tried to save once more
  api.saveNote.mockImplementation((_book, page, { text }) => Promise.resolve({ name: page, text, version: "9".repeat(64), files: [] }));
  await click("重试");
  await screen.findByText("已保存");
  const again = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(again);
  expect(again.defaultPrevented).toBe(false);
});

test("a page can be renamed while it is open, and goes on being saved", async () => {
  const { kept } = setup({ ARP: "一" });
  await open("ARP");
  type(editorIn(), "加");
  await click("全部");
  await click("改名 ARP");
  await name("ARP 协议");
  await waitFor(() => expect(tabs()).toEqual(["ARP 协议"]));
  fireEvent.click(screen.getByRole("tab", { name: "ARP 协议" }));
  type(editorIn(), "再加");
  await pass(1100);
  expect([...kept].map(([page, { text }]) => [page, text])).toEqual([["ARP 协议", "一加再加"]]);
});

test("removing a page asks first and closes it", async () => {
  const { api, kept } = setup({ ARP: "一", TCP: "二" });
  await open("ARP");
  await click("全部");
  await click("删除 ARP");
  expect(api.removeNote).not.toHaveBeenCalled();
  await click("不删");
  await click("删除 ARP");
  await click("确认删除");
  await waitFor(() => expect(tabs()).toEqual([]));
  expect([...kept.keys()]).toEqual(["TCP"]);
});

test("what the AI writes appears within two seconds; a page that is gone closes", async () => {
  const { write, kept } = setup({ ARP: "一" });
  await open("ARP");
  write("ARP", "一，AI 补的");
  await pass(2100);
  expect(textIn(editorIn())).toBe("一，AI 补的");
  kept.delete("ARP");
  await pass(2100);
  expect(tabs()).toEqual([]);
});

test("nothing is asked while the page of WL is out of sight", async () => {
  const { api } = setup({ ARP: "一" });
  await screen.findByRole("list", { name: "全部笔记" });
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await pass(2100);
  api.notes.mockClear();
  await pass(10_000);
  expect(api.notes).not.toHaveBeenCalled();
  visible.mockReturnValue("visible");
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); });
  expect(api.notes).toHaveBeenCalledTimes(1);
});

test("the preview shows formulas and the files of the page as last saved", async () => {
  const { api } = setup({ ARP: "由 $x^2$ 得\n\n![过程](arp.html)" }, [{ name: "arp.html", version: "a".repeat(64) }]);
  await open("ARP");
  type(editorIn(), "\n\n新的");
  await click("预览");
  const shown = await screen.findByRole("region", { name: "预览" });
  expect(shown.querySelectorAll(".katex")).toHaveLength(1);
  expect(within(shown).getByRole("button", { name: "运行" })).toBeTruthy();
  expect(shown.textContent).toContain("新的");
  expect(api.saveNote).toHaveBeenCalledTimes(1);
  await click("编辑");
  expect(textIn(editorIn())).toContain("新的");
});

test.each([["留我的", "一我写的"], ["用另一份", "AI 写的"]])("when both changed a page, both texts are shown and the learner chooses: %s", async (choice, result) => {
  const { write, kept } = setup({ ARP: "一" });
  await open("ARP");
  type(editorIn(), "我写的");
  write("ARP", "AI 写的");
  await pass(1100);
  const conflict = await screen.findByRole("alert");
  expect(conflict.textContent).toContain("这一页刚被改过");
  for (const text of ["一我写的", "AI 写的"]) expect(within(conflict).getByText(text)).toBeTruthy();
  expect(() => editorIn()).toThrow();   // nothing can be typed that would get lost
  await click(choice);
  await waitFor(() => expect(textIn(editorIn())).toBe(result));
  expect(kept.get("ARP")?.text).toBe(result);
});

test("the open pages are remembered; one that is gone since is left out", async () => {
  const pages = { ARP: "一", TCP: "二" };
  const first = setup(pages);
  await open("ARP");
  await click("全部");
  await open("TCP");
  cleanup();
  first.kept.delete("ARP");
  setup({ TCP: "二" });
  await waitFor(() => expect(tabs()).toEqual(["TCP"]));
  await waitFor(() => expect(textIn(editorIn())).toBe("二"));
});

test("hiding the panel saves, tells that no page is open, and keeps the cursor", async () => {
  const { kept, onOpen, hide } = setup({ ARP: "一" });
  await open("ARP");
  type(editorIn(), "加");
  hide(true);
  expect(onOpen).toHaveBeenLastCalledWith(null);
  await waitFor(() => expect(kept.get("ARP")?.text).toBe("一加"));
  hide(false);
  expect(onOpen).toHaveBeenLastCalledWith("ARP");
  expect(editorIn().state.selection.main.head).toBe(2);
});

test("a passage goes into the page in view, also while the panel is hidden or shows the preview", async () => {
  const { record, hide } = setup({ ARP: "一" });
  await open("ARP");
  await click("预览");
  await screen.findByRole("region", { name: "预览" });
  hide(true);
  await record("> 引用", "别的");
  expect(textIn(editorIn())).toBe("一\n\n> 引用\n\n");
  expect(tabs()).toEqual(["ARP"]);
});

test("without an open page, a passage goes into the page named after the section, which is made when there is none", async () => {
  const { record, kept } = setup({ "arp": "一" });
  await screen.findByRole("list", { name: "全部笔记" });
  await record("> 甲", "ARP");
  await waitFor(() => expect(textIn(editorIn())).toBe("一\n\n> 甲\n\n"));
  expect(tabs()).toEqual(["arp"]);
  await click("全部");
  await record("> 乙", "4.2 寻址方式");
  await waitFor(() => expect(textIn(editorIn())).toBe("> 乙\n\n"));
  await pass(1100);
  expect(kept.get("4.2 寻址方式")?.text).toBe("> 乙\n\n");
});

test("nothing goes into a page whose two texts wait for a choice", async () => {
  const { record, write } = setup({ ARP: "一" });
  await open("ARP");
  type(editorIn(), "我写的");
  write("ARP", "AI 写的");
  await pass(1100);
  await screen.findByRole("alert");
  await expect(record("> 引用", "ARP")).rejects.toThrow("先选好留哪一份");
});

test("words marked in a page can go into another one, with the page they are from", async () => {
  setup({ ARP: "一二三", TCP: "四" });
  await open("ARP");
  expect(screen.queryByRole("button", { name: "记到另一页" })).toBeNull();
  act(() => { editorIn().dispatch({ selection: { anchor: 1, head: 2 } }); });
  await click("记到另一页");
  expect(within(screen.getByRole("list", { name: "记到哪一页" })).getAllByRole("button").map((button) => button.textContent)).toEqual(["TCP"]);
  await click("TCP");
  await waitFor(() => expect(tabs()).toEqual(["ARP", "TCP"]));
  await waitFor(() => expect(textIn(editorIn())).toBe("四\n\n> 二\n> （笔记：ARP）\n\n"));
});

test("a page whose words cannot be saved is not removed", async () => {
  const { api } = setup({ ARP: "一" });
  await open("ARP");
  api.saveNote.mockImplementation(() => Promise.reject(new ApiFailure("file_too_large", "太大了。", false)));
  type(editorIn(), "加");
  await click("全部");
  await click("删除 ARP");
  await click("确认删除");
  await screen.findByText(/还有没存上的字/);
  expect(api.removeNote).not.toHaveBeenCalled();
  expect(tabs()).toEqual(["ARP"]);
});

test("a passage counts as recorded only once it is in the page", async () => {
  const { api, record } = setup({ ARP: "一" });
  await screen.findByRole("list", { name: "全部笔记" });
  api.note.mockImplementation(() => Promise.reject(new ApiFailure("offline", "连不上 WL。", true)));
  await expect(record("> 引用", "ARP")).rejects.toThrow("连不上 WL。");
  await expect(record("> 引用", "ARP")).rejects.toThrow("连不上 WL。");   // the page is open now, but still not read

  const load = fakeNotes({ ARP: "一" }).api.note;
  let arrive: () => void = () => undefined;
  api.note.mockImplementation(async (...args) => { await new Promise<void>((resolve) => { arrive = resolve; }); return load(...args); });
  await screen.findByRole("button", { name: "重新读取" });
  await click("重新读取");
  let done = false;
  const recording = record("> 引用", "ARP").then(() => { done = true; });
  await pass(100);
  expect(done).toBe(false);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  arrive();
  await recording;
  expect(textIn(editorIn())).toBe("一\n\n> 引用\n\n");
});

test("leaving waits for a passage whose page is still being made", async () => {
  const { api, record, flush } = setup();
  await screen.findByText(/还没有笔记/);
  const save = api.saveNote.getMockImplementation()!;
  let arrive: () => void = () => undefined;
  api.saveNote.mockImplementationOnce(async (...args) => { await new Promise<void>((resolve) => { arrive = resolve; }); return save(...args); });
  const recording = record("> 引用", "ARP");
  await pass(10);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  let left = false;
  const going = flush().then((saved) => { left = true; return saved; });
  await pass(10);
  expect(left).toBe(false);
  arrive();
  await recording;
  expect(await going).toBe(true);
  expect(api.saveNote).toHaveBeenLastCalledWith("b", "ARP", expect.objectContaining({ text: "> 引用\n\n" }));
});

test("leaving is called off when a passage on its way does not arrive", async () => {
  const { api, record, flush } = setup({ ARP: "一" });
  await screen.findByRole("list", { name: "全部笔记" });
  let fail: () => void = () => undefined;
  api.note.mockImplementation(() => new Promise((_resolve, reject) => { fail = () => reject(new ApiFailure("offline", "连不上 WL。", true)); }));
  const recording = record("> 引用", "ARP");
  const refused = expect(recording).rejects.toThrow("连不上 WL。");
  await pass(10);
  const going = flush();
  fail();
  await refused;
  expect(await going).toBe(false);
  expect(await flush()).toBe(true);   // the reason has been shown: leaving is up to the learner now
});
