/** The Markdown editor, apart from React. It shows the text as it is in the file: nothing is rewritten. */
import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { diff, unifiedMergeView } from "@codemirror/merge";
import { Compartment, EditorState, StateEffect, StateField, Transaction, type Line } from "@codemirror/state";
import { Decoration, EditorView, keymap, WidgetType } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const LOOK = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.3em", fontWeight: "600" }, { tag: tags.heading2, fontSize: "1.15em", fontWeight: "600" }, { tag: tags.heading, fontWeight: "600" },
  { tag: tags.strong, fontWeight: "600" }, { tag: tags.emphasis, fontStyle: "italic" }, { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.quote, color: "var(--faded)" }, { tag: tags.link, color: "var(--pen)" }, { tag: tags.monospace, fontFamily: "Consolas, 'SF Mono', monospace", fontSize: "0.93em" },
  { tag: tags.processingInstruction, color: "var(--faded)" },
]);

const PARSE_MS = 100;
/** Only a file whose line ends are mixed still has "\r" in its text. There they must stay where they are. */
const lineEnds = new Compartment();
const lineEndsOf = (text: string) => text.includes("\r") ? EditorState.lineSeparator.of("\n") : [];

/** Whether the learner is elsewhere: choosing what to put into the page. */
export const awayFrom = StateEffect.define<boolean>();
/** `chosen`: the learner has clicked or typed in this page, so its cursor is a place they know of. */
const place = StateField.define<{ chosen: boolean; away: boolean }>({
  create: () => ({ chosen: false, away: true }),
  update(value, transaction) {
    const away = transaction.effects.findLast((effect) => effect.is(awayFrom))?.value ?? value.away;
    const chosen = value.chosen || transaction.selection !== undefined;
    return away === value.away && chosen === value.chosen ? value : { chosen, away };
  },
});

class Mark extends WidgetType {
  override eq() { return true; }
  toDOM() {
    const mark = document.createElement("div");
    mark.className = "cm-place";
    mark.append(document.createElement("span"));
    mark.firstElementChild!.textContent = "记到这里";
    return mark;
  }
}
const MARK = Decoration.widget({ widget: new Mark(), side: 1, block: true });
const marked = EditorView.decorations.compute([place, "doc", "selection"], (state) => {
  const { chosen, away } = state.field(place);
  return chosen && away ? Decoration.set(MARK.range(placeFor(state))) : Decoration.none;
});

/** `onSelect` is told the words marked in the page, "" when there are none. */
export function noteState(text: string, onChange: (text: string) => void, onSelect?: (text: string) => void): EditorState {
  return EditorState.create({ doc: text, extensions: [
    lineEnds.of(lineEndsOf(text)),
    history(), keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage, addKeymap: false, completeHTMLTags: false }), syntaxHighlighting(LOOK), EditorView.lineWrapping,
    place, marked, EditorView.focusChangeEffect.of((_state, focusing) => awayFrom.of(!focusing)),
    EditorView.contentAttributes.of({ "aria-label": "笔记内容" }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onChange(update.state.doc.toString());
      if (update.docChanged || update.selectionSet) onSelect?.(update.state.sliceDoc(update.state.selection.main.from, update.state.selection.main.to));
    }),
  ] });
}

/** Shows what differs between two texts, only to read and to copy from. */
export function showDifference(parent: HTMLElement, before: string, after: string): EditorView {
  return new EditorView({ parent, state: EditorState.create({ doc: after, extensions: [
    EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping,
    unifiedMergeView({ original: before, mergeControls: false, gutter: false, collapseUnchanged: { margin: 3, minSize: 6 } }),
    EditorState.phrases.of({ "$ unchanged lines": "$ 行没有变" }),
  ] }) });
}

/** Brings the editor to `text` by changing only what differs, so that the cursor stays with the words it was at. */
export function mergeIn(view: EditorView, text: string): void {
  if (text.includes("\r")) view.dispatch({ effects: lineEnds.reconfigure(lineEndsOf(text)) });
  const old = view.state.doc.toString();
  const changes = diff(old, text, { scanLimit: 500 }).map(({ fromA, toA, fromB, toB }) => ({ from: fromA, to: toA, insert: view.state.toText(text.slice(fromB, toB)) }));
  view.dispatch({ changes, annotations: Transaction.addToHistory.of(false) });
}

const isEmpty = (line: Line) => !line.text.trim();
const LISTS = new Set(["BulletList", "OrderedList"]);
/** Blocks in which an empty line does not mean that they are over. */
const HOLDS_EMPTY = new Set(["FencedCode", "CodeBlock", "Blockquote"]);

/** Where a passage goes: after the paragraph, item, table or other block the cursor is in, or at the end of a page nobody has clicked in. */
export function placeFor(state: EditorState): number {
  if (!state.field(place).chosen) return state.doc.length;
  const line = state.doc.lineAt(state.selection.main.to);
  const tree = ensureSyntaxTree(state, state.doc.length, PARSE_MS) ?? syntaxTree(state);
  const path = [];
  for (let node = tree.resolveInner(line.from + Math.max(0, line.text.search(/\S/)), 1); node.parent; node = node.parent) path.unshift(node);
  let depth = 0;
  while (LISTS.has(path[depth]?.name ?? "") && path[depth + 1]) depth += LISTS.has(path[depth + 2]?.name ?? "") ? 2 : 1;
  const block = path[depth];
  if (!block || (isEmpty(line) && !HOLDS_EMPTY.has(block.name))) return line.to;
  let end = Math.min(block.to, state.doc.length);
  while (end > line.to && isEmpty(state.doc.lineAt(end))) end = state.doc.lineAt(end).from - 1;
  return Math.max(line.to, state.doc.lineAt(end).to);
}

/** Puts a passage at its place, with one empty line on either side, and moves the place behind it. */
export function insertPassage(view: EditorView, passage: string): void {
  const { doc } = view.state;
  const line = doc.lineAt(placeFor(view.state));
  const above = line.number > 1 ? doc.line(line.number - 1) : null;
  const below = line.number < doc.lines ? doc.line(line.number + 1) : null;
  const lead = !isEmpty(line) ? "\n\n" : above && !isEmpty(above) ? "\n" : "";
  const from = isEmpty(line) ? line.from : line.to;
  const trail = !below ? "\n\n" : isEmpty(below) ? "" : "\n";
  const behind = from + lead.length + passage.length + (below ? 1 : 2);
  view.dispatch({
    changes: { from, to: line.to, insert: view.state.toText(lead + passage + trail) }, selection: { anchor: behind },
    annotations: [isolateHistory.of("full"), Transaction.userEvent.of("input.record")],
  });
}
