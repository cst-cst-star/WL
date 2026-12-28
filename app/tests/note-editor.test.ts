// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, test, vi } from "vitest";
import { mergeIn, noteState } from "../web/notes/editor.ts";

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
