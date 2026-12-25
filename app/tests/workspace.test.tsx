// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Book, ParseProgress, Section } from "../shared/contracts.ts";
import type { Api } from "../web/api.ts";
import type { PdfSource } from "../web/pdf.ts";
import { Workspace } from "../web/Workspace.tsx";

const pdf: PdfSource = {
  pageCount: 3, size: () => Promise.resolve({ width: 600, height: 800 }), render: () => Promise.resolve(), textLayer: () => Promise.resolve(),
  capture: () => Promise.resolve("data:image/png;base64,AAAA"), close: () => Promise.resolve(),
};
vi.mock("../web/pdf.ts", () => ({ openPdf: () => Promise.resolve(pdf) }));

const BOOK: Book = { id: "b", title: "书", path: "/x.pdf", sha256: "", pageCount: 3, kind: "scanned" };
const SECTION: Section = { id: "s", bookId: "b", title: "4.2 寻址方式", level: 1, order: 0, startPage: 2, endPage: 3, source: "outline" };

function setup(change: Partial<ParseProgress> = {}) {
  const progress: ParseProgress = { done: 3, failed: 0, total: 3, running: false, problem: null, pages: ["done", "done", "done"], ...change };
  const calls = { openSection: vi.fn(() => Promise.resolve(undefined)), resume: vi.fn(() => Promise.resolve(undefined)) };
  const api = {
    ...calls, fileUrl: () => "", progress: () => Promise.resolve(progress), sections: () => Promise.resolve([SECTION]), blocks: () => Promise.resolve([]),
  } as unknown as Api;
  render(<Workspace api={api} book={BOOK} onLeave={() => {}} />);
  return calls;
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
