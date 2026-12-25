import { expect, test } from "vitest";
import type { BBox, Block, BlockType } from "../shared/contracts.ts";
import { blockAt, blocksInside, pickBlock, pickRegion, pickText } from "../web/selection.ts";

const block = (id: string, bbox: BBox, type: BlockType = "text", text = id): Block =>
  ({ id, bookId: "b", page: 3, order: 0, type, bbox, text, parser: "fake" });

test("a block counts as inside when at least half of it is covered", () => {
  const blocks = [block("whole", [0.1, 0.1, 0.3, 0.2]), block("half", [0.1, 0.2, 0.3, 0.4]), block("less", [0.1, 0.21, 0.3, 0.41]), block("outside", [0.8, 0.8, 0.9, 0.9])];
  expect(blocksInside(blocks, [0.0, 0.0, 0.5, 0.3]).map((b) => b.id)).toEqual(["whole", "half"]);
});

test("a point picks the smallest block under it, never a margin", () => {
  const blocks = [block("big", [0, 0, 1, 1]), block("small", [0.4, 0.4, 0.6, 0.6]), block("header", [0, 0, 1, 0.05], "margin")];
  expect(blockAt(blocks, 0.5, 0.5)?.id).toBe("small");
  expect(blockAt(blocks, 0.1, 0.02)?.id).toBe("big");
  expect(blockAt([blocks[2]!], 0.1, 0.02)).toBeNull();
});

test("a picked block gives its text and id; formulas, tables and figures also need the picture", () => {
  expect(pickBlock(block("a", [0, 0, 1, 1], "text", "正文"))).toEqual({ page: 3, bbox: [0, 0, 1, 1], blockIds: ["a"], text: "正文", needsImage: false });
  expect(pickBlock(block("a", [0, 0, 1, 1], "title")).needsImage).toBe(false);
  for (const type of ["equation", "table", "figure"] as const) expect(pickBlock(block("a", [0, 0, 1, 1], type)).needsImage).toBe(true);
});

test("a region always needs the picture and carries the text of the blocks inside it", () => {
  const blocks = [block("a", [0, 0, 1, 0.1]), block("page-number", [0, 0.15, 1, 0.2], "margin"), block("b", [0, 0.2, 1, 0.3])];
  expect(pickRegion(3, [0, 0, 1, 0.5], blocks)).toEqual({ page: 3, bbox: [0, 0, 1, 0.5], blockIds: ["a", "b"], text: "a\n\nb", needsImage: true });
  expect(pickRegion(3, [0, 0, 1, 0.5], [])).toMatchObject({ blockIds: [], text: "", needsImage: true });
});

test("marked text keeps the exact words and refers to every block it touches", () => {
  const blocks = [block("a", [0, 0, 1, 0.1]), block("b", [0, 0.2, 1, 0.3]), block("c", [0, 0.4, 1, 0.5])];
  expect(pickText(3, " reads twice ", [0.2, 0.05, 0.5, 0.22], blocks)).toEqual(
    { page: 3, bbox: [0.2, 0.05, 0.5, 0.22], blockIds: ["a", "b"], text: "reads twice", needsImage: false });
});

test("a formula's text is marked as a formula", () => {
  expect(pickBlock(block("a", [0, 0, 1, 1], "equation", "x^2")).text).toBe("$$\nx^2\n$$");
});
