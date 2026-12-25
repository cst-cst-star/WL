// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BBox, Block, Book, PageStatus, ParseProgress } from "../shared/contracts.ts";
import type { PdfSource } from "../web/pdf.ts";
import { Reader } from "../web/Reader.tsx";

const PNG = "data:image/png;base64,AAAA";
const BOOK: Book = { id: "b", title: "书", path: "/x.pdf", sha256: "", pageCount: 40, kind: "scanned" };
const BLOCKS: Block[] = [
  { id: "t", bookId: "b", page: 1, order: 0, type: "text", bbox: [0.1, 0.1, 0.9, 0.2], text: "间接寻址", parser: "f" },
  { id: "e", bookId: "b", page: 1, order: 1, type: "equation", bbox: [0.1, 0.3, 0.9, 0.4], text: "EA=(A)", parser: "f" },
  { id: "h", bookId: "b", page: 1, order: 2, type: "margin", bbox: [0.1, 0.0, 0.9, 0.05], text: "页眉", parser: "f" },
];

const progress = (status: PageStatus = "done"): ParseProgress =>
  ({ done: 0, failed: 0, total: 40, running: false, problem: null, failure: null, pages: Array.from({ length: 40 }, () => status) });

function setup(status: PageStatus = "done", kind: Book["kind"] = "scanned") {
  const pdf: PdfSource = {
    pageCount: 40, size: () => Promise.resolve({ width: 600, height: 800 }),
    render: vi.fn(() => Promise.resolve()), textLayer: vi.fn(() => Promise.resolve()),
    capture: vi.fn((_page: number, _box: BBox) => Promise.resolve(PNG)), close: () => Promise.resolve(),
  };
  const onSelect = vi.fn();
  const onRetry = vi.fn();
  const loadBlocks = vi.fn((page: number) => Promise.resolve(page === 1 ? BLOCKS : []));
  const view = render(<Reader book={{ ...BOOK, kind }} pdf={pdf} progress={progress(status)} selection={null} target={{ page: 1 }}
    loadBlocks={loadBlocks} onSelect={onSelect} onPageChange={() => {}} onRetry={onRetry} />);
  const page = () => screen.getByRole("group", { name: "第 1 页" });
  // Each page is 1000 × 1000 px at the origin, so 0.5 on the page is 500 px.
  const at = (x: number, y: number) => ({ clientX: x * 1000, clientY: y * 1000, button: 0, pointerId: 1, isPrimary: true });
  const click = (x: number, y: number) => { fireEvent.pointerDown(page(), at(x, y)); fireEvent.pointerUp(page(), at(x, y)); };
  const drag = (from: [number, number], to: [number, number]) => {
    fireEvent.pointerDown(page(), at(...from));
    fireEvent.pointerMove(page(), at(...to));
    fireEvent.pointerUp(page(), at(...to));
  };
  return { pdf, onSelect, onRetry, loadBlocks, view, page, click, drag };
}

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 1000));
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.scrollTo = () => {};
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const ready = () => waitFor(() => expect(document.querySelectorAll("[data-block]")).toHaveLength(2));

test("clicking a paragraph selects its text and id, without a picture", async () => {
  const { click, onSelect } = setup();
  await ready();
  click(0.5, 0.15);
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith({ page: 1, bbox: [0.1, 0.1, 0.9, 0.2], blockIds: ["t"], text: "间接寻址", image: null }));
});

test("clicking a formula also takes its picture", async () => {
  const { click, onSelect, pdf } = setup();
  await ready();
  click(0.5, 0.35);
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ blockIds: ["e"], image: PNG })));
  expect(pdf.capture).toHaveBeenCalledWith(1, [0.1, 0.3, 0.9, 0.4]);
});

test("a running header cannot be selected; clicking it, like an empty spot, clears the selection", async () => {
  const { click, onSelect } = setup();
  await ready();
  click(0.5, 0.02);
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith(null));
  expect(onSelect).toHaveBeenCalledTimes(1);
});

test("dragging a box takes a picture and the text inside, in any drag direction", async () => {
  const { drag, onSelect } = setup();
  await ready();
  drag([0.95, 0.45], [0.05, 0.05]);
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith(
    { page: 1, bbox: [0.05, 0.05, 0.95, 0.45], blockIds: ["t", "e"], text: "间接寻址\n\n$$\nEA=(A)\n$$", image: PNG }));
});

test("a page that is not parsed yet can still be boxed, and its blocks are not asked for", async () => {
  const { drag, onSelect, loadBlocks } = setup("pending");
  drag([0.1, 0.1], [0.5, 0.5]);
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith({ page: 1, bbox: [0.1, 0.1, 0.5, 0.5], blockIds: [], text: "", image: PNG }));
  expect(loadBlocks).not.toHaveBeenCalled();
});

test("a slow picture does not replace a newer selection", async () => {
  const { click, drag, onSelect, pdf } = setup();
  await ready();
  let finish = (_png: string) => {};
  vi.mocked(pdf.capture).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  drag([0.1, 0.1], [0.5, 0.5]);
  click(0.5, 0.15);
  await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
  finish(PNG);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ blockIds: ["t"] }));
});

test("Escape clears the selection", () => {
  const { onSelect } = setup();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onSelect).toHaveBeenCalledWith(null);
});

test("only pages near the visible one are drawn", async () => {
  const { pdf } = setup();
  await waitFor(() => expect(pdf.render).toHaveBeenCalled());
  const drawn = new Set(vi.mocked(pdf.render).mock.calls.map(([page]) => page));
  expect(Math.max(...drawn)).toBeLessThanOrEqual(4);
});

test("a failed page offers a retry", () => {
  const { onRetry } = setup("failed");
  fireEvent.click(screen.getAllByRole("button", { name: "重新解析这一页" })[0]!);
  expect(onRetry).toHaveBeenCalledWith(1);
});

test("every page in view is drawn, however many fit", async () => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(3000);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(328);   // 300 px wide pages, 400 px high
  const { pdf } = setup();
  await waitFor(() => {
    const drawn = new Set(vi.mocked(pdf.render).mock.calls.map(([page]) => page));
    expect([...drawn].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

test("when a page's paragraphs cannot be loaded, it says so and can try again", async () => {
  const { loadBlocks } = setup();
  await ready();
  cleanup();
  loadBlocks.mockClear();
  const failing = vi.fn(() => Promise.reject(new Error("offline")));
  const pdf = { pageCount: 1, size: () => Promise.resolve({ width: 600, height: 800 }), render: () => Promise.resolve(), textLayer: () => Promise.resolve(), capture: () => Promise.resolve(PNG), close: () => Promise.resolve() };
  render(<Reader book={{ ...BOOK, pageCount: 1 }} pdf={pdf} progress={progress()} selection={null} target={{ page: 1 }}
    loadBlocks={failing} onSelect={() => {}} onPageChange={() => {}} onRetry={() => {}} />);
  const again = await screen.findByRole("button", { name: "重新读取这一页的文字" });
  failing.mockImplementation(() => Promise.resolve(BLOCKS) as never);
  fireEvent.click(again);
  await ready();
  expect(screen.queryByRole("button", { name: "重新读取这一页的文字" })).toBeNull();
});

test("in a PDF with embedded text, dragging marks words, and the switch turns dragging into boxing", async () => {
  const { drag, onSelect, pdf } = setup("done", "text");
  await ready();
  const layer = document.querySelector(".textLayer")!;
  layer.append(Object.assign(document.createElement("span"), { textContent: "reads memory twice" }));
  const words = document.createRange();
  words.setStart(layer.firstChild!.firstChild!, 6);
  words.setEnd(layer.firstChild!.firstChild!, 12);
  Range.prototype.getClientRects = () => [new DOMRect(200, 120, 300, 40)] as unknown as DOMRectList;
  window.getSelection()!.addRange(words);
  drag([0.2, 0.14], [0.5, 0.14]);
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith({ page: 1, bbox: [0.2, 0.12, 0.5, 0.16], blockIds: ["t"], text: "memory", image: null }));
  expect(pdf.capture).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: "框选" }));
  drag([0.05, 0.05], [0.95, 0.25]);
  await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ blockIds: ["t"], image: PNG })));
});
