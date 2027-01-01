// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { Book, Shelf, ShelfBook } from "../shared/contracts.ts";
import { ApiFailure, type Api } from "../web/api.ts";
import { Library } from "../web/Library.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const book = (id: string, title: string, folderId: string | null = null): ShelfBook =>
  ({ id, title, folderId, path: `D:\\${id}.pdf`, sha256: "", pageCount: 12, kind: "text" });
const MATH = { id: "m", name: "数学" };

const failure = (code: string, message: string) => new ApiFailure(code, message, false);
const gone = () => failure("folder_missing", "这个文件夹已经不在了。");
const CHANGED = "书架已经在别处改过了，这次没有改动。请看过最新的书架再试。";
const changed = () => failure("shelf_changed", CHANGED);

/** A server that keeps its shelf in memory. `held` is what it has now; a test may change it behind the page's back. */
function server(start: Partial<Shelf> = {}) {
  const held: Shelf = structuredClone({ folders: [], books: [], ...start });
  let made = 0;
  const folder = (id: string) => {
    const found = held.folders.find((f) => f.id === id);
    if (!found) throw gone();
    return found;
  };
  const answer = <T,>(work: () => T) => new Promise<T>((resolve) => resolve(work()));
  const api = {
    shelf: vi.fn(() => answer(() => structuredClone(held))),
    addFolder: vi.fn((name: string) => answer(() => {
      if (held.folders.some((f) => f.name === name)) throw failure("folder_name_taken", `已经有叫“${name}”的文件夹了。`);
      const added = { id: `new${++made}`, name };
      held.folders.push(added);
      return added;
    })),
    renameFolder: vi.fn((id: string, name: string, seen: string) => answer(() => {
      if (folder(id).name !== seen) throw changed();
      return Object.assign(folder(id), { name });
    })),
    removeFolder: vi.fn((id: string, seen: { name: string; bookIds: string[] }) => answer(() => {
      const inside = held.books.filter((b) => b.folderId === id).map((b) => b.id);
      if (folder(id).name !== seen.name || inside.sort().join() !== [...seen.bookIds].sort().join()) throw changed();
      held.folders = held.folders.filter((f) => f.id !== id);
      for (const b of held.books) if (b.folderId === id) b.folderId = null;
    })),
    moveBook: vi.fn((bookId: string, folderId: string | null, seen: string | null) => answer(() => {
      if (folderId !== null) folder(folderId);
      if (held.books.some((b) => b.id === bookId && b.folderId !== seen && b.folderId !== folderId)) throw changed();
      for (const b of held.books) if (b.id === bookId) b.folderId = folderId;
    })),
    importBook: vi.fn((path: string, folderId: string | null): Promise<Book> => answer(() => {
      const added = book("i", path, folderId);
      held.books.push(added);
      return added;
    })),
  };
  return { held, api };
}

function open({ api }: ReturnType<typeof server>) {
  const onOpen = vi.fn();
  render(<Library api={api as unknown as Api} onOpen={onOpen} />);
  return { onOpen };
}

const click = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const path = () => screen.getByLabelText<HTMLInputElement>("PDF 的完整路径");
const into = () => screen.getByLabelText<HTMLSelectElement>("放进");
/** The part of the page that shows one folder. */
const folderOf = (name: string) => within(screen.getByRole("region", { name }));
const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const focused = () => document.activeElement;

test("without folders the shelf only offers to make one", async () => {
  open(server({ books: [book("a", "书")] }));
  await screen.findByRole("button", { name: /^书/ });
  expect(screen.getByRole("button", { name: "新建文件夹" })).toBeTruthy();
  expect(screen.queryByLabelText("放进")).toBeNull();
  expect(screen.queryByRole("button", { name: /^改名/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^移动/ })).toBeNull();
});

test("a new folder shows up empty and says how to fill it", async () => {
  open(server());
  await userEvent.click(await screen.findByRole("button", { name: "新建文件夹" }));
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "数学{Enter}");
  expect(await screen.findByRole("button", { name: /数学.*0 本/, expanded: true })).toBeTruthy();
  expect(folderOf("数学").getByText("还没有书。点书旁边的“移到…”放进来。")).toBeTruthy();
  expect(screen.queryByLabelText("新文件夹的名称")).toBeNull();
});

test("a book is moved into a folder and out again", async () => {
  open(server({ folders: [MATH], books: [book("a", "书")] }));
  await userEvent.click(await screen.findByRole("button", { name: "移动 书" }));
  expect(screen.queryByRole("button", { name: "不放文件夹" })).toBeNull();
  await click("数学");
  expect(await folderOf("数学").findByRole("button", { name: /^书/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /数学.*1 本/ })).toBeTruthy();

  await click("移动 书");
  expect(screen.queryByRole("button", { name: "数学" })).toBeNull();
  await click("不放文件夹");
  expect(await screen.findByRole("button", { name: /数学.*0 本/ })).toBeTruthy();
  expect(folderOf("数学").queryByRole("button", { name: /^书/ })).toBeNull();
  expect(screen.getByRole("button", { name: /^书/ })).toBeTruthy();
});

test("a folder made while moving a book gets the book", async () => {
  const s = server({ folders: [{ id: "e", name: "英语" }], books: [book("a", "书")] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "移动 书" }));
  await userEvent.click(within(screen.getByRole("group", { name: "把 书 移到" })).getByRole("button", { name: "新建文件夹" }));
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "数学{Enter}");
  expect(await screen.findByRole("button", { name: /数学.*1 本/ })).toBeTruthy();
  expect(s.api.moveBook).toHaveBeenCalledWith("a", "new1", null);
  expect(screen.queryByRole("group", { name: "把 书 移到" })).toBeNull();
});

test("a folder is renamed in place", async () => {
  open(server({ folders: [MATH] }));
  await userEvent.click(await screen.findByRole("button", { name: "改名 数学" }));
  const name = screen.getByLabelText<HTMLInputElement>("把“数学”改名为");
  expect(name.value).toBe("数学");
  await userEvent.clear(name);
  await userEvent.type(name, "高数{Enter}");
  expect(await screen.findByRole("region", { name: "高数" })).toBeTruthy();
  expect(screen.queryByLabelText(/改名为$/)).toBeNull();
});

test("a refused name shows the reason and keeps the words", async () => {
  open(server({ folders: [MATH, { id: "e", name: "英语" }] }));
  await userEvent.click(await screen.findByRole("button", { name: "新建文件夹" }));
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "数学{Enter}");
  expect(await screen.findByText("已经有叫“数学”的文件夹了。")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("新文件夹的名称").value).toBe("数学");
  await click("取消");
  expect(alerts()).toEqual([]);
});

test("removing says how many books come back out, and nothing is removed before the answer", async () => {
  const s = server({ folders: [MATH, { id: "e", name: "英语" }], books: [book("a", "书", "m"), book("b", "册", "m")] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "删除 数学" }));
  expect(screen.getByText("删除“数学”？里面的 2 本书会回到外面。")).toBeTruthy();
  await click("取消");
  expect(s.api.removeFolder).not.toHaveBeenCalled();

  await click("删除 英语");
  expect(screen.getByText("删除“英语”？")).toBeTruthy();
  await click("删除 数学");
  expect(screen.queryByText("删除“英语”？")).toBeNull();
  await click("删除");
  expect(await screen.findByRole("button", { name: "移动 书" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "数学" })).toBeNull();
  expect(screen.getByRole("button", { name: /^册/ })).toBeTruthy();
});

test("a folded folder is still folded when the shelf opens again, and broken memory folds nothing", async () => {
  const s = server({ folders: [MATH], books: [book("a", "书", "m")] });
  localStorage.setItem("wl:folded-folders", "{");
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: /数学.*1 本/, expanded: true }));
  expect(screen.queryByRole("button", { name: /^书/ })).toBeNull();
  cleanup();

  open(s);
  await userEvent.click(await screen.findByRole("button", { name: /数学.*1 本/, expanded: false }));
  expect(screen.getByRole("button", { name: /^书/ })).toBeTruthy();
  cleanup();

  localStorage.setItem("wl:folded-folders", JSON.stringify({ m: true }));
  open(s);
  expect(await screen.findByRole("button", { name: /^书/ })).toBeTruthy();
});

test("a second click while a change runs does nothing", async () => {
  const s = server({ folders: [MATH], books: [book("a", "书")] });
  s.api.addFolder.mockImplementation(() => new Promise(() => {}));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "新建文件夹" }));
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "数学");
  await userEvent.dblClick(screen.getByRole("button", { name: "保存" }));
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "{Enter}");
  expect(s.api.addFolder).toHaveBeenCalledTimes(1);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "移动 书" }).disabled).toBe(true);
  await userEvent.type(path(), "x.pdf{Enter}");
  expect(s.api.importBook).not.toHaveBeenCalled();
});

test("when a folder is gone the reason is shown and the shelf is read again", async () => {
  const s = server({ folders: [MATH], books: [book("a", "书")] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "移动 书" }));
  s.held.folders = [];   // removed in another tab
  await click("数学");
  expect(await screen.findByText("这个文件夹已经不在了。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "数学" })).toBeNull();
  expect(screen.queryByRole("region", { name: "数学" })).toBeNull();
  expect(screen.getByRole("button", { name: /^书/ })).toBeTruthy();
});

test("an import goes into the chosen folder", async () => {
  const s = server({ folders: [MATH] });
  const { onOpen } = open(s);
  await screen.findByLabelText("放进");
  await userEvent.type(path(), "x.pdf");
  await click("导入");
  expect(s.api.importBook).toHaveBeenLastCalledWith("x.pdf", null);
  await userEvent.selectOptions(into(), "数学");
  await click("导入");
  expect(s.api.importBook).toHaveBeenLastCalledWith("x.pdf", "m");
  expect(onOpen).toHaveBeenCalledTimes(2);
});

test("an import that loses its folder shows the book it added, keeps the path and forgets the folder", async () => {
  const s = server({ folders: [MATH, { id: "e", name: "英语" }] });
  s.api.importBook.mockImplementation(() => {
    s.held.folders = s.held.folders.filter((f) => f.id !== "m");
    s.held.books.push(book("i", "新书"));
    return Promise.reject(gone());
  });
  const { onOpen } = open(s);
  await userEvent.selectOptions(await screen.findByLabelText("放进"), "数学");
  await userEvent.type(path(), "x.pdf");
  await click("导入");
  expect(await screen.findByRole("button", { name: /^新书/ })).toBeTruthy();
  expect(alerts()).toEqual(["这个文件夹已经不在了。"]);
  expect(path().value).toBe("x.pdf");
  expect(into().selectedOptions[0]?.textContent).toBe("不放文件夹");
  expect(onOpen).not.toHaveBeenCalled();
});

test("a shelf that cannot be read says why and can be read again, without losing the first reason", async () => {
  const s = server({ books: [book("a", "书")] });
  const offline = () => Promise.reject(failure("offline", "连不上 WL。"));
  s.api.shelf.mockImplementationOnce(offline);
  open(s);
  expect(await screen.findByText("连不上 WL。")).toBeTruthy();
  expect(screen.queryByText(/还没有教材/)).toBeNull();
  await click("重新读取");
  expect(await screen.findByRole("button", { name: /^书/ })).toBeTruthy();
  expect(alerts()).toEqual([]);

  s.api.addFolder.mockImplementationOnce(() => Promise.reject(failure("timeout", "WL 没有及时回应，请重试。")));
  s.api.shelf.mockImplementationOnce(offline);
  await click("新建文件夹");
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "数学{Enter}");
  expect(await screen.findByText("WL 没有及时回应，请重试。")).toBeTruthy();
  expect(screen.getByText("连不上 WL。")).toBeTruthy();
});

const taken = () => failure("folder_name_taken", "已经有叫“英语”的文件夹了。");

test("a refused rename keeps the words, and cannot be cancelled while it runs", async () => {
  const s = server({ folders: [MATH] });
  let refuse = () => {};
  s.api.renameFolder.mockImplementation(() => new Promise((_, reject) => { refuse = () => reject(taken()); }));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "改名 数学" }));
  await userEvent.clear(screen.getByLabelText("把“数学”改名为"));
  await userEvent.type(screen.getByLabelText("把“数学”改名为"), "英语{Enter}");
  expect(button("取消").disabled).toBe(true);
  refuse();
  expect(await screen.findByText("已经有叫“英语”的文件夹了。")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("把“数学”改名为").value).toBe("英语");
  expect(button("取消").disabled).toBe(false);
});

test("a refused new folder from the move menu shows the reason and keeps the words", async () => {
  const s = server({ folders: [MATH], books: [book("a", "书")] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "移动 书" }));
  await userEvent.click(within(screen.getByRole("group", { name: "把 书 移到" })).getByRole("button", { name: "新建文件夹" }));
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "数学{Enter}");
  expect(await screen.findByText("已经有叫“数学”的文件夹了。")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("新文件夹的名称").value).toBe("数学");
  expect(s.api.moveBook).not.toHaveBeenCalled();
});

test("a failed delete shows the reason and keeps the question", async () => {
  const s = server({ folders: [MATH] });
  s.api.removeFolder.mockImplementation(() => Promise.reject(failure("timeout", "WL 没有及时回应，请重试。")));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "删除 数学" }));
  await click("删除");
  expect(await screen.findByText("WL 没有及时回应，请重试。")).toBeTruthy();
  expect(screen.getByRole("group", { name: "删除“数学”？" })).toBeTruthy();
});

test("two quick clicks on a folder move the book once", async () => {
  const s = server({ folders: [MATH], books: [book("a", "书")] });
  s.api.moveBook.mockImplementation(() => new Promise(() => {}));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "移动 书" }));
  await userEvent.dblClick(button("数学"));
  expect(s.api.moveBook).toHaveBeenCalledTimes(1);
  expect(button("取消").disabled).toBe(true);
});

test.each([["改名 数学", "保存"], ["删除 数学", "删除"]])("%s of a folder that is gone: the reason stays until a later change starts", async (opener, confirm) => {
  const s = server({ folders: [MATH, { id: "e", name: "英语" }] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: opener }));
  s.held.folders = s.held.folders.filter((f) => f.id !== "m");   // removed in another tab
  await click(confirm);
  expect(await screen.findByText("这个文件夹已经不在了。")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "数学" })).toBeNull();
  await click("新建文件夹");
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "物理{Enter}");
  expect(await screen.findByRole("region", { name: "物理" })).toBeTruthy();
  expect(alerts()).toEqual([]);
});

test("a later import clears the reason of a failed change", async () => {
  const s = server({ folders: [MATH] });
  s.api.removeFolder.mockImplementation(() => Promise.reject(gone()));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "删除 数学" }));
  await click("删除");
  expect(await screen.findByText("这个文件夹已经不在了。")).toBeTruthy();
  await userEvent.type(path(), "x.pdf{Enter}");
  expect(await screen.findByRole("button", { name: /^x\.pdf/ })).toBeTruthy();
  expect(alerts()).toEqual([]);
});

test("the delete question starts on 取消, and closing an editor gives the focus back", async () => {
  open(server({ folders: [MATH, { id: "e", name: "英语" }], books: [book("a", "书")] }));
  await userEvent.click(await screen.findByRole("button", { name: "删除 数学" }));
  expect(focused()).toBe(within(screen.getByRole("group", { name: "删除“数学”？" })).getByRole("button", { name: "取消" }));
  await userEvent.keyboard("{Enter}");
  expect(focused()).toBe(button("删除 数学"));

  await click("改名 数学");
  await click("取消");
  expect(focused()).toBe(button("改名 数学"));
  await click("改名 数学");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(focused()).toBe(button("改名 数学")));

  await click("移动 书");
  await click("取消");
  expect(focused()).toBe(button("移动 书"));
  await click("移动 书");
  await click("数学");
  await vi.waitFor(() => expect(focused()).toBe(button("移动 书")));

  await click("新建文件夹");
  await click("取消");
  expect(focused()).toBe(button("新建文件夹"));
  await click("新建文件夹");
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "物理{Enter}");
  await vi.waitFor(() => expect(focused()).toBe(button("新建文件夹")));

  await click("删除 数学");
  await click("删除");
  await vi.waitFor(() => expect(screen.queryByRole("region", { name: "数学" })).toBeNull());
  expect(focused()).not.toBe(document.body);
});

test("when the folder was made but the book could not be moved, the move menu offers it", async () => {
  const s = server({ folders: [{ id: "e", name: "英语" }], books: [book("a", "书")] });
  s.api.moveBook.mockImplementationOnce(() => Promise.reject(failure("offline", "连不上 WL。")));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "移动 书" }));
  await userEvent.click(within(screen.getByRole("group", { name: "把 书 移到" })).getByRole("button", { name: "新建文件夹" }));
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "数学{Enter}");
  expect(await screen.findByText("连不上 WL。")).toBeTruthy();
  expect(screen.queryByLabelText("新文件夹的名称")).toBeNull();
  expect(focused()).toBe(button("移动 书"));
  await userEvent.click(within(screen.getByRole("group", { name: "把 书 移到" })).getByRole("button", { name: "数学" }));
  expect(await folderOf("数学").findByRole("button", { name: /^书/ })).toBeTruthy();
  expect(alerts()).toEqual([]);
});

/** What a browser does when the focused button is disabled; jsdom leaves the focus on it. */
const loseFocus = () => (document.activeElement as HTMLElement).blur();

test("a refused change gives the focus back to the button that was pressed", async () => {
  const s = server({ folders: [MATH, { id: "e", name: "英语" }], books: [book("a", "书")] });
  const refuse = () => { loseFocus(); return Promise.reject(failure("timeout", "WL 没有及时回应，请重试。")); };
  s.api.removeFolder.mockImplementation(refuse);
  s.api.moveBook.mockImplementation(refuse);
  s.api.addFolder.mockImplementation(refuse);
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "删除 数学" }));
  await click("删除");
  await vi.waitFor(() => expect(focused()).toBe(button("删除")));
  await click("取消");

  await click("移动 书");
  await click("英语");
  await vi.waitFor(() => expect(focused()).toBe(button("英语")));
  await click("取消");

  await click("新建文件夹");
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "物理");
  await click("保存");
  await vi.waitFor(() => expect(focused()).toBe(button("保存")));
});

test("when the pressed button went with its folder, the focus goes to the list", async () => {
  const s = server({ folders: [MATH], books: [book("a", "书")] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "删除 数学" }));
  s.held.folders = [];   // removed in another tab
  await click("删除");
  expect(await screen.findByText("这个文件夹已经不在了。")).toBeTruthy();
  expect(focused()?.className).toBe("shelf");
});

test("a change that ends does not take the focus from where the learner went meanwhile", async () => {
  const s = server({ folders: [MATH] });
  let refuse = () => {};
  s.api.removeFolder.mockImplementation(() => new Promise((_, reject) => { refuse = () => reject(gone()); }));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "删除 数学" }));
  await click("删除");
  await userEvent.click(path());
  refuse();
  expect(await screen.findByText("这个文件夹已经不在了。")).toBeTruthy();
  expect(focused()).toBe(path());
});

test("a delete from an outdated question is refused; the question then tells the new number and removes", async () => {
  const s = server({ folders: [MATH], books: [book("a", "书", "m"), book("b", "册")] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "删除 数学" }));
  expect(screen.getByText("删除“数学”？里面的 1 本书会回到外面。")).toBeTruthy();
  s.held.books[1]!.folderId = "m";   // moved in from another tab
  await click("删除");
  expect(await screen.findByText(CHANGED)).toBeTruthy();
  expect(screen.getByText("删除“数学”？里面的 2 本书会回到外面。")).toBeTruthy();
  expect(s.held.folders).toEqual([MATH]);

  await click("删除");
  await vi.waitFor(() => expect(screen.queryByRole("region", { name: "数学" })).toBeNull());
  expect(s.api.removeFolder).toHaveBeenLastCalledWith("m", { name: "数学", bookIds: ["a", "b"] });
  expect(alerts()).toEqual([]);
});

test("a move of a book that was moved elsewhere is refused; the menu then shows where it is and moves it", async () => {
  const s = server({ folders: [MATH, { id: "e", name: "英语" }], books: [book("a", "书")] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "移动 书" }));
  s.held.books[0]!.folderId = "e";   // moved from another tab
  await click("数学");
  expect(await screen.findByText(CHANGED)).toBeTruthy();
  expect(s.held.books[0]!.folderId).toBe("e");
  expect(folderOf("英语").getByRole("group", { name: "把 书 移到" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "英语" })).toBeNull();

  await click("数学");
  expect(await folderOf("数学").findByRole("button", { name: /^书/ })).toBeTruthy();
  expect(s.api.moveBook).toHaveBeenLastCalledWith("a", "m", "e");
  expect(alerts()).toEqual([]);
});

test("a rename of a folder renamed elsewhere is refused and keeps the words; saving again renames it", async () => {
  const s = server({ folders: [MATH] });
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "改名 数学" }));
  await userEvent.clear(screen.getByLabelText("把“数学”改名为"));
  await userEvent.type(screen.getByLabelText("把“数学”改名为"), "线代");
  s.held.folders[0]!.name = "高数";   // renamed from another tab
  await click("保存");
  expect(await screen.findByText(CHANGED)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("把“高数”改名为").value).toBe("线代");
  expect(s.held.folders[0]!.name).toBe("高数");

  await click("保存");
  expect(await screen.findByRole("region", { name: "线代" })).toBeTruthy();
  expect(s.api.renameFolder).toHaveBeenLastCalledWith("m", "线代", "高数");
});

test("an editor that closes after a change leaves the focus where the learner went meanwhile", async () => {
  const s = server({ folders: [MATH] });
  let finish = () => {};
  const later = <T,>(result: T) => new Promise<T>((resolve) => { finish = () => resolve(result); });
  s.api.renameFolder.mockImplementation(() => later(MATH));
  s.api.addFolder.mockImplementation(() => later({ id: "p", name: "物理" }));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "改名 数学" }));
  await click("保存");
  await userEvent.click(path());
  finish();
  await vi.waitFor(() => expect(screen.queryByLabelText(/改名为$/)).toBeNull());
  expect(focused()).toBe(path());

  await click("新建文件夹");
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "物理{Enter}");
  await userEvent.click(path());
  finish();
  await vi.waitFor(() => expect(screen.queryByLabelText("新文件夹的名称")).toBeNull());
  expect(focused()).toBe(path());
});

test("the form in the header does not take the focus from the list", async () => {
  const s = server({ folders: [MATH] });
  let finish = () => {};
  s.api.addFolder.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ id: "p", name: "物理" }); }));
  open(s);
  await userEvent.click(await screen.findByRole("button", { name: "新建文件夹" }));
  await userEvent.type(screen.getByLabelText("新文件夹的名称"), "物理{Enter}");
  await click(/数学.*0 本/);
  finish();
  await vi.waitFor(() => expect(screen.queryByLabelText("新文件夹的名称")).toBeNull());
  expect(focused()).toBe(button(/数学.*0 本/));
});
