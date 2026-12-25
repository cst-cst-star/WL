import { expect, test } from "vitest";
import type { BBox, PositionedLine } from "../shared/contracts.ts";
import { convertMineru } from "../server/parsing/mineru-convert.ts";
import { blocksFromLines } from "../server/parsing/native-text.ts";

const BOX: BBox = [0.1, 0.2, 0.5, 0.3];
const text = (content: string) => ({ type: "text", content });
const doc = (pages: unknown[], extra = {}) => ({ schema: "docvortex.middle", schema_version: "2.0", pages, ...extra });
const onePage = (...blocks: object[]) => doc([{ page_idx: 0, blocks: blocks.map((b, index) => ({ index, bbox: BOX, ...b })) }]);
const convert = (...blocks: object[]) => convertMineru(onePage(...blocks), { first: 1, last: 1 });

test("each MinerU type becomes one of WL's", () => {
  const blocks = convert(
    { type: "doc_title", content: [text("书名")] },
    { type: "paragraph_title", content: [text("4.2 寻址方式")] },
    { type: "text", content: [text("正文")] },
    { type: "equation", content: "EA = (A)" },
    { type: "image", content: [{ type: "image_body", content: "" }] },
    { type: "header", content: [text("页眉")] },
    { type: "footer", content: [text("页脚")] },
    { type: "page_number", content: [text("140")] },
    { type: "something_new", content: [text("未知类型也保留")] });
  expect(blocks.map((b) => [b.type, b.text])).toEqual([
    ["title", "书名"], ["title", "4.2 寻址方式"], ["text", "正文"], ["equation", "EA = (A)"], ["figure", ""],
    ["margin", "页眉"], ["margin", "页脚"], ["margin", "140"], ["text", "未知类型也保留"]]);
  expect(blocks.map((b) => b.order)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  expect(blocks[2]).toMatchObject({ page: 1, bbox: BOX, parser: "mineru" });
});

test("inline formulas are wrapped in dollar signs", () => {
  const [block] = convert({ type: "text", content: [text("设 "), { type: "equation_inline", content: " f(x) " }, text(" 连续")] });
  expect(block!.text).toBe("设 $f(x)$ 连续");
});

test("a figure keeps its caption", () => {
  const [block] = convert({ type: "image", content: [{ type: "image_body", content: "" }, { type: "image_caption", content: [text("图4.5 间接寻址")] }] });
  expect(block).toMatchObject({ type: "figure", text: "图4.5 间接寻址" });
});

test("a table becomes Markdown, with entities decoded and merged cells kept in their columns", () => {
  const html = "<table><tr><td colspan=\"2\">寻址</td><td>次数</td></tr>"
    + "<tr><td rowspan=\"2\">间接</td><td>a &lt; b</td><td>1|2</td></tr><tr><td><b>多次</b></td><td>&#x27;n&#x27;</td></tr></table>";
  const [block] = convert({ type: "table", content: [{ type: "table_caption", content: [text("表4.1")] }, { type: "table_body", content: html }] });
  expect(block).toMatchObject({ type: "table" });
  expect(block!.text).toBe("表4.1\n\n| 寻址 |  | 次数 |\n| --- | --- | --- |\n| 间接 | a < b | 1\\|2 |\n|  | 多次 | 'n' |");
});

test("blocks follow MinerU's own index, blank ones are dropped, and positions stay on the page", () => {
  const blocks = convert(
    { type: "text", index: 5, content: [text("后")] },
    { type: "text", index: 2, content: [text("前")], bbox: [-0.01, 0.2, 0.5, 1.02] },
    { type: "text", index: 3, content: [text("  ")] });
  expect(blocks.map((b) => [b.text, b.order])).toEqual([["前", 0], ["后", 1]]);
  expect(blocks[0]!.bbox).toEqual([0, 0.2, 0.5, 1]);
});

test.each([
  ["another schema", { schema: "other" }], ["another major version", { schema_version: "3.0" }],
  ["no pages", { pages: undefined }], ["a block without a position", { pages: [{ page_idx: 0, blocks: [{ type: "text", content: [] }] }] }],
])("%s is refused", (_name, extra) => {
  expect(() => convertMineru(doc([{ page_idx: 0, blocks: [] }], extra), { first: 1, last: 1 }))
    .toThrow(expect.objectContaining({ code: "mineru_schema" }));
});

test("a newer minor version is accepted", () => {
  expect(convertMineru(doc([{ page_idx: 0, blocks: [] }], { schema_version: "2.7" }), { first: 1, last: 1 })).toEqual([]);
});

const pages = (idx: number[]) => doc(idx.map((page_idx) => ({ page_idx, blocks: [] })));
test.each([[[10, 11]], [[0, 1]], [[1, 0]]])("page numbers may be absolute or relative: %j", (idx) => {
  expect(() => convertMineru(pages(idx), { first: 11, last: 12 })).not.toThrow();
});
test.each([[[0]], [[0, 0]], [[11, 12]], [[]]])("a page set matching neither reading is refused: %j", (idx) => {
  expect(() => convertMineru(pages(idx), { first: 11, last: 12 })).toThrow(/页/);
});

test("pages are numbered as in the book under both readings, and sorted", () => {
  const block = (content: string) => [{ type: "text", index: 0, bbox: BOX, content: [text(content)] }];
  for (const offset of [0, 10]) {
    const result = convertMineru(doc([{ page_idx: offset + 1, blocks: block("b") }, { page_idx: offset, blocks: block("a") }]), { first: 11, last: 12 });
    expect(result.map((b) => [b.page, b.text])).toEqual([[11, "a"], [12, "b"]]);
  }
});

const line = (content: string, y: number, x: [number, number] = [0.1, 0.5], height = 0.02): PositionedLine =>
  ({ text: content, bbox: [x[0], y, x[1], y + height] });

test("lines are joined into paragraphs, and a gap over 1.5 line heights starts a new one", () => {
  const blocks = blocksFromLines([line("Indirect addressing", 0.1), line("reads twice.", 0.125), line("Next paragraph", 0.2)], 7);
  expect(blocks.map((b) => b.text)).toEqual(["Indirect addressing reads twice.", "Next paragraph"]);
  expect(blocks[0]).toMatchObject({ page: 7, order: 0, type: "text", parser: "pdf-text" });
  expect(blocks[0]!.bbox[1]).toBe(0.1);
  expect(blocks[0]!.bbox[3]).toBeCloseTo(0.145);
});

test("Chinese lines are joined without a space", () => {
  expect(blocksFromLines([line("间接寻", 0.1), line("址，再访", 0.125), line("a 次", 0.15)], 1)[0]!.text).toBe("间接寻址，再访 a 次");
});

test("another column and a much larger heading start new blocks", () => {
  const blocks = blocksFromLines([line("Heading", 0.1, [0.1, 0.5], 0.04), line("left", 0.15), line("right", 0.15, [0.6, 0.9]), line("right two", 0.175, [0.6, 0.9])], 1);
  expect(blocks.map((b) => b.text)).toEqual(["Heading", "left", "right right two"]);
});

test("a bare page number at the edge of the page is margin", () => {
  expect(blocksFromLines([line("12", 0.95), line("12", 0.5)], 1).map((b) => b.type)).toEqual(["margin", "text"]);
});

test("labels read out of a drawing are not passed off as its caption", () => {
  const [block] = convert({ type: "image", content: [{ type: "image_body", content: "CPU 主存 EA" }, { type: "image_caption", content: [text("图4.5")] }] });
  expect(block!.text).toBe("图4.5");
});
