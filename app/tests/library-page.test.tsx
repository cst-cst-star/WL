// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { Book, Section } from "../shared/contracts.ts";
import { ApiFailure, type Api } from "../web/api.ts";
import { Contents } from "../web/Contents.tsx";
import { Library } from "../web/Library.tsx";

const BOOK: Book = { id: "b", title: "计算机组成原理", path: "D:\\书.pdf", sha256: "", pageCount: 40, kind: "scanned" };
const shelf = (...books: Book[]) => () => Promise.resolve({ folders: [], books: books.map((book) => ({ ...book, folderId: null })) });
const section = (id: string, title: string, startPage: number, endPage: number, source: Section["source"]): Section =>
  ({ id, bookId: "b", title, level: 1, order: 0, startPage, endPage, source });
afterEach(cleanup);

test("an empty shelf explains how to add a book, and an added book is opened", async () => {
  const importBook = vi.fn(() => Promise.resolve(BOOK));
  const onOpen = vi.fn();
  render(<Library api={{ shelf: shelf(), importBook } as unknown as Api} onOpen={onOpen} />);
  await screen.findByText(/还没有教材/);
  await userEvent.type(screen.getByLabelText("PDF 的完整路径"), "D:\\书.pdf");
  await userEvent.click(screen.getByRole("button", { name: "导入" }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(BOOK));
  expect(importBook).toHaveBeenCalledWith("D:\\书.pdf", null);
});

test("a refused import shows the reason and keeps the path", async () => {
  const importBook = () => Promise.reject(new ApiFailure("not_pdf", "这不是 PDF 文件。", false));
  render(<Library api={{ shelf: shelf(BOOK), importBook } as unknown as Api} onOpen={() => {}} />);
  await screen.findByRole("button", { name: /^计算机组成原理/ });
  await userEvent.type(screen.getByLabelText("PDF 的完整路径"), "x.txt");
  await userEvent.click(screen.getByRole("button", { name: "导入" }));
  expect((await screen.findByRole("alert")).textContent).toBe("这不是 PDF 文件。");
  expect(screen.getByLabelText<HTMLInputElement>("PDF 的完整路径").value).toBe("x.txt");
});

test("sections can be opened; the user's own ones can be added starting at the page being read", async () => {
  const own = section("m1", "第1讲", 1, 9, "manual");
  const onOpen = vi.fn();
  const onSave = vi.fn(() => Promise.resolve());
  render(<Contents book={BOOK} sections={[section("o", "4.2 寻址方式", 10, 14, "outline"), own]} openId={null} page={12} onOpen={onOpen} onSave={onSave} />);
  await userEvent.click(screen.getByRole("button", { name: /4\.2 寻址方式/ }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "o" }));
  await userEvent.click(screen.getByRole("button", { name: "添加一节" }));
  expect(screen.getByLabelText<HTMLInputElement>("起始页").value).toBe("12");
  await userEvent.type(screen.getByLabelText("标题"), "第2讲");
  await userEvent.clear(screen.getByLabelText("结束页"));
  await userEvent.type(screen.getByLabelText("结束页"), "20");
  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(onSave).toHaveBeenCalledWith([{ id: "m1", title: "第1讲", startPage: 1, endPage: 9 }], [{ id: "m1", title: "第1讲", startPage: 1, endPage: 9 }, { title: "第2讲", startPage: 12, endPage: 20 }]);
});

test("an existing section of the user's is edited in place, and a refused change is explained", async () => {
  const onSave = vi.fn(() => Promise.reject(new ApiFailure("bad_section", "页码不对", false)));
  render(<Contents book={BOOK} sections={[section("m1", "第1讲", 1, 9, "manual")]} openId="m1" page={1} onOpen={() => {}} onSave={onSave} />);
  await userEvent.click(screen.getByRole("button", { name: "修改 第1讲" }));
  await userEvent.type(screen.getByLabelText("标题"), " 函数");
  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(onSave).toHaveBeenCalledWith([{ id: "m1", title: "第1讲", startPage: 1, endPage: 9 }], [{ id: "m1", title: "第1讲 函数", startPage: 1, endPage: 9 }]);
  expect((await screen.findByRole("alert")).textContent).toBe("页码不对");
  expect(screen.getByLabelText<HTMLInputElement>("标题").value).toBe("第1讲 函数");
});
