// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { QuestionRow } from "../shared/contracts.ts";
import { Questions } from "../web/Questions.tsx";

const row = (messageId: string, order: number, over: Partial<QuestionRow> = {}): QuestionRow =>
  ({ threadId: "main", kind: "main", messageId, order, text: messageId, about: null, from: null, answers: [`${messageId}-a`], followUps: 0, status: "done", ...over });
const side = (id: string, order: number, from: string | null, over: Partial<QuestionRow> = {}) => row(id, order, { threadId: `t-${id}`, kind: "side", from, ...over });
const ROWS = [
  row("怎么工作", 0),
  side("是什么", 2, "怎么工作-a", { about: { quote: "广播" }, followUps: 2 }),
  side("有什么区别", 4, "是什么-a", { about: { quote: "交换机" }, status: "answering" }),
  side("解释一下", 6, null, { about: { page: 159, text: "ARP 高速缓存" }, status: "unfinished" }),
  side("这张图", 8, null, { about: { page: 160, text: " " } }),
  row("过期", 10),
];

function setup(rows: QuestionRow[] | null = ROWS, over: Partial<Parameters<typeof Questions>[0]> = {}) {
  const on = { onRetry: vi.fn(), onMain: vi.fn(), onSide: vi.fn() };
  render(<Questions title="ARP 协议" rows={rows} open={null} problem={null} {...on} {...over} />);
  return on;
}
const items = () => screen.getAllByRole("treeitem");
const item = (text: string) => { const found = items().find((each) => each.textContent.includes(text)); if (!found) throw new Error(`no ${text}`); return found; };
afterEach(cleanup);

test("every question is a line under the one it came from, with what it was about and how far it is", () => {
  setup(ROWS, { open: "t-有什么区别" });
  expect(screen.getByRole("tree", { name: "ARP 协议的问题" })).toBeTruthy();
  expect(items().map((each) => each.getAttribute("aria-level"))).toEqual(["1", "2", "3", "1", "1", "1"]);
  expect(item("是什么").textContent).toMatch(/「广播」.*是什么.*追问 2/);
  expect(item("有什么区别").textContent).toMatch(/正在回答.*正在看/);
  expect(item("解释一下").textContent).toMatch(/第 159 页「ARP 高速缓存」.*没答完/);
  expect(item("这张图").textContent).toMatch(/第 160 页 图/);
  expect(item("过期").textContent).not.toMatch(/追问|正在|没答完/);
});

test("words stay words, long ones are cut short and shown whole on hover", () => {
  const long = `${"长".repeat(500)}\n<img src=x onerror=alert(1)>`;
  setup([row("<b>粗</b> **x**", 0), side("二", 2, null, { text: long, about: { page: 1, text: long } })]);
  expect(document.querySelector("img, b, strong")).toBeNull();
  expect(items()[0]?.textContent).toContain("<b>粗</b> **x**");
  expect(items()[1]?.title).toContain(long);
  expect(items()[1]?.querySelector(".about")?.textContent.length).toBeLessThan(60);
});

test("a click on a question leads to it, and a part can be folded away", async () => {
  const { onMain, onSide } = setup();
  await userEvent.click(within(item("过期")).getByText("过期"));
  expect(onMain).toHaveBeenCalledExactlyOnceWith("过期");
  await userEvent.click(within(item("是什么")).getByText("是什么"));
  expect(onSide).toHaveBeenCalledExactlyOnceWith("t-是什么");
  const fold = item("怎么工作").querySelector(".fold");
  if (!fold) throw new Error("no way to fold");
  await userEvent.click(fold);
  expect(items()).toHaveLength(4);
  expect(item("怎么工作").getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(fold);
  expect(items()).toHaveLength(6);
  expect(onMain).toHaveBeenCalledTimes(1);
});

test("the keyboard moves through the tree, folds it and opens a question", async () => {
  const { onSide } = setup();
  const at = () => document.activeElement?.textContent ?? "";
  await userEvent.tab();
  expect(at()).toContain("怎么工作");
  await userEvent.keyboard("{ArrowRight}");
  expect(at()).toContain("是什么");
  await userEvent.keyboard("{ArrowDown}");
  expect(at()).toContain("有什么区别");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");   // to the question above, then fold it
  expect(at()).toContain("是什么");
  expect(items()).toHaveLength(5);
  await userEvent.keyboard("{ArrowRight}");
  expect(items()).toHaveLength(6);
  await userEvent.keyboard("{End}");
  expect(at()).toContain("过期");
  await userEvent.keyboard("{ArrowUp}{Home}{ArrowDown}{Enter}");
  expect(onSide).toHaveBeenCalledExactlyOnceWith("t-是什么");
  expect(items().filter((each) => each.tabIndex === 0)).toHaveLength(1);
});

test("every level stands further in than the one above, however deep", () => {
  const rows = Array.from({ length: 14 }, (_, i) => i ? side(`q${i}`, i * 2, `q${i - 1}-a`) : row("q0", 0));
  setup(rows);
  const indents = items().map((each) => parseFloat(each.style.paddingInlineStart));
  expect(indents).toHaveLength(14);
  indents.slice(1).forEach((indent, i) => expect(indent).toBeGreaterThan(indents[i] ?? Infinity));
});

test("a tree that could not be read says why and can be asked for again", async () => {
  const { onRetry } = setup(null, { problem: "连不上 WL。" });
  expect(screen.getByRole("alert").textContent).toContain("连不上 WL。");
  await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
  expect(onRetry).toHaveBeenCalled();
  cleanup();
  setup(ROWS, { problem: "连不上 WL。" });   // read before, but not now: what is shown may be old
  expect(items()).toHaveLength(6);
  expect(screen.getByRole("alert").textContent).toContain("连不上 WL。");
  expect(screen.getByRole("button", { name: "重新读取" })).toBeTruthy();
  cleanup();
  setup([]);
  expect(screen.getByText(/还没有问过/)).toBeTruthy();
});
