/** The Markdown editor, apart from React. It shows the text as it is in the file: nothing is rewritten. */
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { diff } from "@codemirror/merge";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const LOOK = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.3em", fontWeight: "600" }, { tag: tags.heading2, fontSize: "1.15em", fontWeight: "600" }, { tag: tags.heading, fontWeight: "600" },
  { tag: tags.strong, fontWeight: "600" }, { tag: tags.emphasis, fontStyle: "italic" }, { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.quote, color: "var(--faded)" }, { tag: tags.link, color: "var(--pen)" }, { tag: tags.monospace, fontFamily: "Consolas, 'SF Mono', monospace", fontSize: "0.93em" },
  { tag: tags.processingInstruction, color: "var(--faded)" },
]);

export function noteState(text: string, onChange: (text: string) => void): EditorState {
  return EditorState.create({ doc: text, extensions: [
    // Only a file whose line ends are mixed still has "\r" in its text. Here they must stay where they are.
    text.includes("\r") ? EditorState.lineSeparator.of("\n") : [],
    history(), keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage, addKeymap: false, completeHTMLTags: false }), syntaxHighlighting(LOOK), EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "笔记内容" }),
    EditorView.updateListener.of((update) => { if (update.docChanged) onChange(update.state.doc.toString()); }),
  ] });
}

/** Brings the editor to `text` by changing only what differs, so that the cursor stays with the words it was at. */
export function mergeIn(view: EditorView, text: string): void {
  const old = view.state.doc.toString();
  const changes = diff(old, text, { scanLimit: 500 }).map(({ fromA, toA, fromB, toB }) => ({ from: fromA, to: toA, insert: view.state.toText(text.slice(fromB, toB)) }));
  view.dispatch({ changes, annotations: Transaction.addToHistory.of(false) });
}
