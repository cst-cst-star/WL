// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp, type Deps } from "../server/http/app.ts";
import { api } from "../web/api.ts";
import { Notes } from "../web/notes/Notes.tsx";
import { useNotePages } from "../web/notes/use-note-pages.ts";
import { withFolder } from "./fixtures/folder.ts";
import { editorIn, textIn, type } from "./fixtures/notes.ts";

// These tests read and write real files, which can take more than the usual second on a busy machine.
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => { localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The panel over the real rules and a real folder; only the network is left out. */
async function setup(pages: Record<string, string> = {}, options: { chosen?: boolean } = {}) {
  const all = await withFolder(options);
  for (const [name, text] of Object.entries(pages)) all.page(name, text);
  const app = createApp({ notes: all.notes, folder: all.folder, files: all.workspaces, webDir: all.data, log: () => undefined } as unknown as Deps);
  const asked: string[] = [];
  /** Requests that fail, by a part of "METHOD url". */
  const broken = new Set<string>();
  vi.stubGlobal("fetch", async (url: string, { method, body }: RequestInit) => {
    asked.push(`${method} ${url}`);
    if ([...broken].some((part) => `${method} ${url}`.includes(part))) throw new TypeError("offline");
    return await app.request(url, { method, headers: { host: "127.0.0.1:4870", "content-type": "application/json" }, ...(body === undefined ? {} : { body }) });
  });
  let show: (shown: boolean) => void = () => undefined;
  function Panel() {
    const [shown, setShown] = useState(true);
    show = setShown;
    const { pages: listed, refresh } = useNotePages(api, "b");
    return <Notes api={api} bookId="b" shown={shown} pages={listed} onChanged={refresh} onOpen={() => undefined} onHide={() => undefined} />;
  }
  render(<Panel />);
  await screen.findByRole("button", { name: "全部" });
  return { ...all, asked, broken, show: (shown: boolean) => act(() => { show(shown); }) };
}
const button = (name: string | RegExp) => screen.findByRole("button", { name });
/** Waits until the button can be used, as a person would: a click on a disabled one does nothing, and nothing says so. */
const click = async (name: string | RegExp) => {
  const usable = await waitFor(() => {
    const found = screen.getByRole<HTMLButtonElement>("button", { name });
    expect(found.disabled).toBe(false);
    return found;
  });
  fireEvent.click(usable);
};
const fill = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };
const open = async (page: string) => { await click(page); await waitFor(() => editorIn()); };
const place = async (folder: string, name: string) => {
  await screen.findByLabelText("文件名");
  fill("子文件夹", folder);
  fill("文件名", name);
  await click("写入");
};
/** The page ARP is open and the same as its file. */
async function linked() {
  const all = await setup({ ARP: "一", TCP: "二" });
  await open("ARP");
  await click("写入笔记文件夹");
  await place("网络", "ARP");
  await screen.findByText("网络/ARP.md · 一致");
  return all;
}

test("a folder is asked for first; a wrong one stays in the box with the reason", async () => {
  const { vault, home, disk } = await setup({ ARP: "一" }, { chosen: false });
  await open("ARP");
  await click("写入笔记文件夹");
  await screen.findByLabelText("笔记文件夹的位置");
  fill("笔记文件夹的位置", path.join(home, "没有"));
  await click("保存");
  await screen.findByText("找不到这个文件夹。");
  expect(screen.getByLabelText<HTMLInputElement>("笔记文件夹的位置").value).toBe(path.join(home, "没有"));
  fill("笔记文件夹的位置", vault);
  await click("保存");
  await place("", "ARP");
  await screen.findByText("ARP.md · 一致");
  expect(disk("ARP.md")).toBe("一");
});

test("the first writing asks where, the next goes to the same place, with the words not saved yet", async () => {
  const { disk } = await linked();
  type(editorIn(), "加");
  await click("写入笔记文件夹");
  await waitFor(() => expect(disk("网络/ARP.md")).toBe("一加"));
  expect(screen.queryByLabelText("文件名")).toBeNull();
  await click("全部");
  await open("TCP");
  await click("写入笔记文件夹");
  expect((await screen.findByLabelText<HTMLInputElement>("子文件夹")).value).toBe("网络");
  expect(screen.getByLabelText<HTMLInputElement>("文件名").value).toBe("TCP");
  await waitFor(() => expect(screen.queryByText(/会新建/)).toBeNull());
  fill("子文件夹", "新的");
  await screen.findByText("还没有“新的”这个文件夹，写入时会新建。");
});

test("nothing is written while words cannot be saved", async () => {
  const { disk, broken } = await linked();
  broken.add("PUT");
  type(editorIn(), "加");
  await click("写入笔记文件夹");
  await screen.findByText(/还没存上/);
  expect(disk("网络/ARP.md")).toBe("一");
});

test("a file changed there is shown against the page, and only a choice writes", async () => {
  const { disk, put } = await linked();
  put("网络/ARP.md", "一\n<b>那边</b>");
  await click("写入笔记文件夹");
  const both = await screen.findByRole("region", { name: "两边不一样" });
  await waitFor(() => expect(both.textContent).toContain("<b>那边</b>"));
  expect(both.querySelector("b")).toBeNull();
  await waitFor(() => expect(document.querySelectorAll(".note:not([hidden])")).toHaveLength(1));   // the page waits behind it
  await click("取消");
  expect(textIn(editorIn())).toBe("一");
  expect(disk("网络/ARP.md")).toBe("一\n<b>那边</b>");
  await click(/写入笔记文件夹|对照两边/);
  await click("用 WL 的覆盖");
  await waitFor(() => expect(disk("网络/ARP.md")).toBe("一"));   // the label may still say what it said before the file changed
  await screen.findByText("网络/ARP.md · 一致");
});

test("what changes while the learner looks is shown again before anything is written", async () => {
  const { disk, put, kept } = await linked();
  put("网络/ARP.md", "那边");
  await click("写入笔记文件夹");
  await screen.findByRole("region", { name: "两边不一样" });
  put("网络/ARP.md", "又改了");
  await click("用 WL 的覆盖");
  await screen.findByText(/刚才又变了/);
  expect(disk("网络/ARP.md")).toBe("又改了");
  await waitFor(() => expect(screen.getByRole("region", { name: "两边不一样" }).textContent).toContain("又改了"));
  await click("用那边的替换");
  await waitFor(() => expect(textIn(editorIn())).toBe("又改了"), { timeout: 4000 });
  expect(kept()).toContain("一");
});

test("a file that is gone is written again only when asked", async () => {
  const { disk, vault } = await linked();
  fs.rmSync(path.join(vault, "网络/ARP.md"));
  await click("写入笔记文件夹");
  await screen.findByText(/找不到 网络\/ARP.md/);
  expect(disk("网络/ARP.md")).toBeNull();
  await click("在原处重新建");
  await waitFor(() => expect(disk("网络/ARP.md")).toBe("一"));
  await click("写到别处");
  await place("别处", "A");
  await screen.findByText("别处/A.md · 一致");
});

test("a file is found, taken, and opened again instead of taken twice", async () => {
  const { put, notes } = await setup({ ARP: "我的" });
  put("网络/ARP.md", "旧笔记");
  await click("从笔记文件夹拿一页");
  fill("搜索文件名", "arp");
  await click("网络/ARP.md");
  await waitFor(() => expect(textIn(editorIn())).toBe("旧笔记"));
  await screen.findByText("网络/ARP.md · 一致");
  await click("全部");
  await click("从笔记文件夹拿一页");
  fill("搜索文件名", "arp");
  await click("网络/ARP.md");
  await waitFor(() => expect(textIn(editorIn())).toBe("旧笔记"));
  expect(notes.list("b").map(({ name }) => name).toSorted()).toEqual(["ARP", "ARP 2"]);
});

test("a search says when there is more, and when there is nothing", async () => {
  const { put } = await setup();
  for (let i = 0; i < 51; i++) put(`n${i}.md`, "x");
  await click("从笔记文件夹拿一页");
  await screen.findByText(/没有全部列出/);
  expect(within(screen.getByRole("list", { name: "找到的文件" })).getAllByRole("button")).toHaveLength(50);
  fill("搜索文件名", "zz");
  await screen.findByText("没有找到。");
});

test("every page says how it compares with the folder", async () => {
  const all = await setup({ 只这里: "x", 一样: "x", 这边: "x", 那边: "x", 两边: "x", 没了: "x" });
  for (const page of ["一样", "这边", "那边", "两边", "没了"]) await all.send("b", page, { path: `${page}.md`, base: all.notes.read("b", page).version });
  for (const page of ["这边", "两边"]) all.page(page, "改");
  for (const page of ["那边", "两边"]) all.put(`${page}.md`, "那边改");
  fs.rmSync(path.join(all.vault, "没了.md"));
  fireEvent.focus(window);   // back from the notes app
  for (const label of ["只在 WL", "一样.md · 一致", "这边.md · 有改动没写入", "那边.md · 那边改过", "两边.md · 两边都改过", "没了.md · 找不到了"]) await screen.findByText(label);
  await open("那边");
  await click("对照两边");
  await screen.findByRole("region", { name: "两边不一样" });
});

test("texts that differ only in how the file is written say so", async () => {
  const { put } = await linked();
  put("网络/ARP.md", "\uFEFF一");
  await click("写入笔记文件夹");
  await screen.findByText(/文字相同，只是文件的写法不同。那边：换行 LF，开头有 BOM。WL：换行 LF，开头没有 BOM。/);
});

test("a new page of a removed one's name has no place yet", async () => {
  await linked();
  await click("全部");
  await click("删除 ARP");
  await click("确认删除");
  await waitFor(() => expect(screen.queryByText("网络/ARP.md · 一致")).toBeNull());
  await click("新建一页");
  fireEvent.change(await screen.findByLabelText("页名"), { target: { value: "ARP" } });
  await click("新建");
  await waitFor(() => editorIn());
  await screen.findByText("只在 WL");
});

test("a comparison is not acted on once another folder is chosen", async () => {
  const { put, disk, folder, home } = await linked();
  put("网络/ARP.md", "那边");
  await click("写入笔记文件夹");
  await screen.findByRole("region", { name: "两边不一样" });
  const other = path.join(home, "另一个库");
  fs.mkdirSync(path.join(other, "网络"), { recursive: true });
  fs.writeFileSync(path.join(other, "网络/ARP.md"), "那边");
  await folder.setFolder(other);
  await click("用 WL 的覆盖");
  await screen.findByText(/笔记文件夹刚换过/);
  expect(fs.readFileSync(path.join(other, "网络/ARP.md"), "utf8")).toBe("那边");
  expect(disk("网络/ARP.md")).toBe("那边");
});

test("what was found or typed for one folder is never used in another", async () => {
  const { put, folder, home, notes } = await linked();
  const other = path.join(home, "另一个库");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "旧.md"), "另一篇");
  put("旧.md", "这一篇");
  await click("写到别处");
  await screen.findByLabelText("文件名");
  await folder.setFolder(other);
  fireEvent.focus(window);
  await screen.findByText(/笔记文件夹刚换过/);
  expect(screen.queryByLabelText("文件名")).toBeNull();
  await click("全部");
  await click("从笔记文件夹拿一页");
  await button("旧.md");
  await folder.setFolder(path.dirname(path.join(home, "我的 库", "x")));
  await click("旧.md");   // before the panel has looked again
  await screen.findByText(/笔记文件夹刚换过/);
  expect(notes.list("b").map(({ name }) => name).toSorted()).toEqual(["ARP", "TCP"]);
  await waitFor(() => expect(screen.queryByText(/没有找到|正在查找/)).toBeNull());
  await click("网络/ARP.md");
  await waitFor(() => expect(textIn(editorIn())).toBe("一"));
});

test("a hidden panel does not look into the folder", async () => {
  const { asked, show } = await setup({ ARP: "一" });
  await screen.findByText("只在 WL");
  show(false);
  asked.length = 0;
  fireEvent.focus(window);
  await act(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
  expect(asked.filter((url) => url.includes("note-links"))).toEqual([]);
});

test("without the folder there is a reason, and the page is still saved", async () => {
  const { vault, notes } = await linked();
  fs.rmSync(vault, { recursive: true });
  fireEvent.focus(window);
  await screen.findByText(/打不开笔记文件夹/);
  expect(screen.queryByText(/找不到了/)).toBeNull();
  type(editorIn(), "加");
  await waitFor(() => expect(notes.read("b", "ARP").text).toBe("一加"), { timeout: 3000 });
});

test("the folder can be given up", async () => {
  await linked();
  await click("全部");
  await click("更改");
  await click("不用笔记文件夹");
  await screen.findByText(/还没有设笔记文件夹/);
  expect(screen.queryByText(/一致/)).toBeNull();
});
