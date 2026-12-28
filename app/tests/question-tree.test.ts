import { expect, test } from "vitest";
import type { QuestionRow } from "../shared/contracts.ts";
import { sidesOf, treeOf, type QuestionNode } from "../shared/question-tree.ts";

const row = (messageId: string, order: number, from: string | null = null, over: Partial<QuestionRow> = {}): QuestionRow =>
  ({ threadId: from === null ? "main" : `t-${messageId}`, kind: from === null ? "main" : "side", messageId, order, text: messageId, about: null, from, answers: [`${messageId}-a`], followUps: 0, status: "done", ...over });
type Shape = string | [string, Shape[]];
const shape = (nodes: QuestionNode[]): Shape[] => nodes.map(({ messageId, children }) => children.length ? [messageId, shape(children)] : messageId);

const ROWS = [
  row("怎么工作", 0), row("广播", 2, "怎么工作-a", { answers: ["广播-a", "广播-b"] }), row("教材", 4, null, { threadId: "t", kind: "side", about: { page: 159, text: "高速缓存" } }),
  row("交换机", 6, "广播-b"), row("过期", 8), row("又一个", 10, "怎么工作-a"),
  row("帧", 12, "交换机-a"), row("没选", 14, null, { threadId: "n", kind: "side" }),
];

test("every question hangs where it came from, in the order of asking", () => {
  const expected = [["怎么工作", [["广播", [["交换机", ["帧"]]]], "又一个"]], "教材", "过期", "没选"];
  expect(shape(treeOf(ROWS))).toEqual(expected);
  expect(shape(treeOf(ROWS.toReversed()))).toEqual(expected);
  const [first] = treeOf(ROWS);
  expect([first?.parent, first?.children[0]?.parent, first?.children[0]?.children[0]?.parent]).toEqual([null, "怎么工作", "广播"]);
});

test("a question whose beginning cannot be found, or that would hang from itself, is still shown once", () => {
  expect(shape(treeOf([row("一", 0), row("丢了", 2, "没有")]))).toEqual(["一", "丢了"]);
  expect(shape(treeOf([row("甲", 0, "乙-a"), row("乙", 2, "甲-a"), row("己", 4, "己-a")]))).toEqual([["甲", ["乙"]], "己"]);
});

test("the side questions of one answer are those that start there", () => {
  expect(sidesOf(ROWS, "怎么工作-a").map(({ messageId }) => messageId)).toEqual(["广播", "又一个"]);
  expect(sidesOf(ROWS, "广播-a")).toEqual([]);
});
