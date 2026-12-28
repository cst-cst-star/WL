// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, test, vi } from "vitest";
import { awayFrom, insertPassage, mergeIn, noteState, placeFor } from "../web/notes/editor.ts";

const views: EditorView[] = [];
function open(text: string, at?: number) {
  const onChange = vi.fn();
  const view = new EditorView({ state: noteState(text, onChange), parent: document.body });
  views.push(view);
  if (at !== undefined) view.dispatch({ selection: { anchor: at } });
  return { view, onChange };
}
afterEach(() => { views.splice(0).forEach((view) => view.destroy()); });
const textOf = (view: EditorView) => view.state.doc.toString();

test("typing is reported with the whole text", () => {
  const { view, onChange } = open("甲");
  view.dispatch({ changes: { from: 1, insert: "乙" } });
  expect(onChange).toHaveBeenCalledWith("甲乙");
});

test("merging keeps the cursor at its place, and is not undone with the learner's own typing", () => {
  const { view } = open("第一段\n\n第二段\n", 8);
  view.dispatch({ changes: { from: 8, insert: "我" }, selection: { anchor: 9 } });
  mergeIn(view, "AI 加的\n\n第一段\n\n第二段我\n");
  expect(textOf(view)).toBe("AI 加的\n\n第一段\n\n第二段我\n");
  expect(view.state.sliceDoc(view.state.selection.main.head - 4, view.state.selection.main.head)).toBe("第二段我");
  undo(view);
  expect(textOf(view)).toBe("AI 加的\n\n第一段\n\n第二段\n");
});

test("text pasted from Windows leaves no stray line ends, while a file of mixed ones keeps them", () => {
  const { view } = open("");
  view.dispatch(view.state.replaceSelection(view.state.toText("a\r\nb")));
  expect(textOf(view)).toBe("a\nb");
  expect(textOf(open("a\r\nb\nc").view)).toBe("a\r\nb\nc");
});

const PASSAGE = "> 引用\n> （出处）";
const at = (text: string) => ({ text: text.replace("¦", ""), cursor: text.indexOf("¦") });
/** The text up to where a passage would go. */
const before = (marked: string) => {
  const { text, cursor } = at(marked);
  const { view } = open(text, cursor);
  return text.slice(0, placeFor(view.state));
};

test.each([
  ["in a paragraph", "一段¦话\n还是它\n\n下一段", "一段话\n还是它"],
  ["at the end of a paragraph", "一段话¦\n\n下一段", "一段话"],
  ["in a heading", "# 标¦题\n正文", "# 标题"],
  ["in a code block", "```c\nint a;¦\n\nint b;\n```\n\n后", "```c\nint a;\n\nint b;\n```"],
  ["on an empty line of a code block", "```c\nint a;\n¦\nint b;\n```\n\n后", "```c\nint a;\n\nint b;\n```"],
  ["in a table", "| a | b |\n|---|---|\n| 1¦ | 2 |\n| 3 | 4 |\n\n后", "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |"],
  ["in a quotation", "> 甲¦\n>\n> 乙\n\n后", "> 甲\n>\n> 乙"],
  ["in an item of a list", "- 甲¦\n- 乙\n", "- 甲"],
  ["in an item with items below it", "- 甲¦\n  - 子\n- 乙\n", "- 甲\n  - 子"],
  ["in an item below another", "- 甲\n  - 子¦\n  - 丑\n- 乙\n", "- 甲\n  - 子"],
  ["on an empty line", "甲\n\n¦\n\n乙", "甲\n\n"],
])("a passage goes after what the cursor is in: %s", (_name, marked, expected) => {
  expect(before(marked)).toBe(expected);
});

test("in a page nobody has clicked in, a passage goes to the end", () => {
  const { view } = open("甲\n\n乙");
  expect(placeFor(view.state)).toBe(4);
  mergeIn(view, "甲\n\n乙\n\n丙");   // the AI writing is no click
  expect(placeFor(view.state)).toBe(7);
});

test.each([
  ["", `${PASSAGE}\n\n`], ["甲", `甲\n\n${PASSAGE}\n\n`], ["甲\n", `甲\n\n${PASSAGE}\n\n`], ["甲¦\n\n乙", `甲\n\n${PASSAGE}\n\n乙`],
  ["甲\n¦\n乙", `甲\n\n${PASSAGE}\n\n乙`], ["甲\n\n¦\n\n乙", `甲\n\n${PASSAGE}\n\n乙`], ["- 甲¦\n- 乙", `- 甲\n\n${PASSAGE}\n\n- 乙`],
])("there is one empty line on either side, and none too many: %j", (marked, expected) => {
  const { text, cursor } = marked.includes("¦") ? at(marked) : { text: marked, cursor: undefined };
  const { view } = open(text, cursor);
  insertPassage(view, PASSAGE);
  expect(textOf(view)).toBe(expected);
});

test.each([["甲¦\n\n乙", "\n\n乙"], ["甲¦", "\n\n"]])("passages line up in the order they were put there, and are taken back one by one: %j", (marked, end) => {
  const { text, cursor } = at(marked);
  const { view } = open(text, cursor);
  insertPassage(view, "> 1");
  insertPassage(view, "> 2");
  expect(textOf(view)).toBe(`甲\n\n> 1\n\n> 2${end}`);
  undo(view);
  expect(textOf(view)).toBe(`甲\n\n> 1${end}`);
  undo(view);
  expect(textOf(view)).toBe(text);
});

test("the place is marked while the learner is elsewhere", () => {
  const { view, onChange } = open("第一段\n\n第二段");
  const mark = () => view.dom.querySelector(".cm-place");
  expect(mark()).toBeNull();
  view.focus();
  view.dispatch({ selection: { anchor: 1 }, effects: awayFrom.of(false) });   // the editor itself says so a moment later
  expect(mark()).toBeNull();
  view.contentDOM.blur();
  view.dispatch({ effects: awayFrom.of(true) });
  expect(mark()?.textContent).toBe("记到这里");
  expect(mark()?.previousElementSibling?.textContent).toBe("第一段");
  mergeIn(view, "AI 加的\n\n第一段\n\n第二段");
  expect(mark()?.previousElementSibling?.textContent).toBe("第一段");
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(textOf(view)).not.toContain("记到这里");
});

test("a page of mixed line ends that changes elsewhere keeps its place and what can be undone", () => {
  for (const start of ["一\r\n\n二\n", "一\n\n二\n"]) {
    const { view } = open(start, 1);
    view.dispatch({ changes: { from: 1, insert: "甲" }, selection: { anchor: 2 } });
    mergeIn(view, "新\r\n\n一甲\r\n\n二\n");
    expect(textOf(view)).toBe("新\r\n\n一甲\r\n\n二\n");
    expect(view.state.sliceDoc(0, view.state.selection.main.head)).toBe("新\r\n\n一甲");
    undo(view);
    expect(textOf(view)).toBe("新\r\n\n一\r\n\n二\n");
  }
});
