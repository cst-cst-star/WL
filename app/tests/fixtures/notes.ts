import { act } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { vi } from "vitest";
import type { FileRef, Note, SaveNote } from "../../shared/contracts.ts";
import { ApiFailure } from "../../web/api.ts";

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;   // jsdom has no layout, which the editor asks about
Range.prototype.getBoundingClientRect = () => new DOMRect();

const refuse = (code: string, message: string) => Promise.reject(new ApiFailure(code, message, false));

/** The notes of a book as the server keeps them. `write` is what the AI does. */
export function fakeNotes(pages: Record<string, string> = {}, files: FileRef[] = []) {
  let count = 0;
  const kept = new Map<string, Note>();
  const write = (name: string, text: string): Note => {
    const note = { name, text, files, version: (++count).toString(16).padStart(64, "0") };
    kept.set(name, note);
    return note;
  };
  for (const [name, text] of Object.entries(pages)) write(name, text);
  const missing = () => refuse("note_missing", "找不到这一页笔记，可能已经改名或删除。");
  const api = {
    notes: vi.fn(() => Promise.resolve([...kept.values()].map(({ name, version }) => ({ name, version })))),
    note: vi.fn((_book: string, name: string) => { const note = kept.get(name); return note ? Promise.resolve(note) : missing(); }),
    saveNote: vi.fn((_book: string, name: string, { text, base }: SaveNote): Promise<Note> => {
      if (name.includes(":")) return refuse("bad_note_name", "这个页名不能用。");
      if ((kept.get(name)?.version ?? null) !== base) return refuse(base === null ? "note_exists" : "note_changed", base === null ? "已经有一页叫这个名字了。" : "这一页刚被改过。");
      return Promise.resolve(write(name, text));
    }),
    renameNote: vi.fn((_book: string, name: string, to: string) => {
      const note = kept.get(name);
      if (!note) return missing();
      kept.delete(name);
      kept.set(to, { ...note, name: to });
      return Promise.resolve({ name: to, version: note.version });
    }),
    removeNote: vi.fn((_book: string, name: string) => { kept.delete(name); return Promise.resolve(undefined); }),
    folderView: vi.fn(() => Promise.resolve({ folder: null, problem: null, links: [], lastFolder: "" })),
    redoNote: vi.fn(() => Promise.resolve(undefined)),
    undoNote: vi.fn((_book: string, name: string) => { kept.delete(name); return Promise.resolve(undefined); }),
  };
  return { api, kept, write };
}

export function editorIn(place: ParentNode = document): EditorView {
  const found = [...place.querySelectorAll<HTMLElement>(".cm-editor")].find((editor) => !editor.closest("[hidden]"));
  const view = found && EditorView.findFromDOM(found);
  if (!view) throw new Error("no editor is shown");
  return view;
}
export const textIn = (view: EditorView) => view.state.doc.toString();
/** Types at the end. */
export const type = (view: EditorView, text: string) => act(() => {
  view.dispatch({ changes: { from: view.state.doc.length, insert: text }, selection: { anchor: view.state.doc.length + text.length }, userEvent: "input.type" });
});
