import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { EditorView } from "@codemirror/view";
import type { FileRef, Note, NoteInfo } from "../../shared/contracts.ts";
import { samePage } from "../../shared/notes.ts";
import { splitFormat } from "../../shared/text-format.ts";
import { ApiFailure, messageOf, type Api } from "../api.ts";
import { Markdown } from "../Markdown.tsx";
import { insertPassage, mergeIn, noteState } from "./editor.ts";
import { OpenPage, type PageState } from "./open-page.ts";
import { passageOf } from "./passage.ts";

export type PageHandle = {
  /** Saves now. False when words are left that could not be saved. */
  flush(): Promise<boolean>;
  /** Saves now and tells the version. Null when words are left that could not be saved. */
  save(): Promise<string | null>;
  unsaved(): boolean;
  renamed(name: string): void;
  /** Puts a passage at the place the learner has chosen. False during a conflict: neither text is the page then. */
  insert(passage: string): boolean;
};
/**
 * `pages` is a new array after every look at the server. `shown`: this is the page in view. `onRecord` puts a passage into another page.
 * `onRead` is told why the page could not be read, and null when it is read again.
 */
type Props = { api: Api; bookId: string; name: string; pages: NoteInfo[] | null; shown: boolean; onGone: () => void; onRead: (problem: unknown) => void; onRecord: (page: string, passage: string) => Promise<void>; ref: Ref<PageHandle> };

/** One open page. It stays alive while another one is in view, and so keeps its cursor and what can be undone. */
export function NotePage(props: Props) {
  const { api, bookId, name, onGone, onRead, shown } = props;
  const [note, setNote] = useState<Note | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const opened = useRef({ name, onGone, onRead });   // a page renamed later is still the same page
  useEffect(() => {
    let current = true;
    api.note(bookId, opened.current.name).then((found) => { if (current) setNote(found); }, (error: unknown) => {
      if (!current) return;
      if (error instanceof ApiFailure && error.code === "note_missing") opened.current.onGone();
      else {
        setProblem(messageOf(error));
        opened.current.onRead(error);
      }
    });
    return () => { current = false; };
  }, [api, bookId, round]);

  if (note) return <Editing {...props} note={note} />;
  return <div className="note" hidden={!shown}>{problem
    ? <p role="alert" className="problem">{problem} <button type="button" onClick={() => { setProblem(null); onRead(null); setRound((n) => n + 1); }}>重新读取</button></p>
    : <p className="hint">正在读取笔记</p>}</div>;
}

function Editing({ api, bookId, name, pages, shown, onGone, onRecord, ref, note }: Props & { note: Note }) {
  const place = useRef<HTMLDivElement>(null);
  const page = useRef<OpenPage | null>(null);
  const editor = useRef<EditorView | null>(null);
  const [words, setWords] = useState("");
  const gone = useRef(onGone);
  const [state, setState] = useState<PageState & { mine: string }>({ status: "saved", problem: null, theirs: null, mine: "" });
  const [preview, setPreview] = useState<{ text: string; files: FileRef[] } | null>(null);
  useEffect(() => { gone.current = onGone; }, [onGone]);

  // Before the handle is given out, which may be used at once.
  useLayoutEffect(() => {
    if (!place.current) return;
    const edited = (text: string) => open.edited(text);
    const open: OpenPage = new OpenPage(api, bookId, note, {
      onState: (now) => { if (now.status === "gone") gone.current(); else setState({ ...now, mine: open.text }); },
      onText: (body) => {
        mergeIn(view, body);
        setPreview((shownNow) => shownNow && { text: body, files: open.files });
      },
      busy: () => view.composing,
    });
    const view = new EditorView({ state: noteState(splitFormat(note.text).body, edited, setWords), parent: place.current });
    page.current = open;
    editor.current = view;
    return () => {
      void open.flush();   // the panel asks before it closes a page; this is for leaving in another way
      view.destroy();
      page.current = editor.current = null;
    };
  }, [api, bookId, note]);

  const flush = useCallback(async () => {
    await page.current?.flush();
    return !page.current?.unsaved;
  }, []);
  const conflict = state.status === "conflict";
  useImperativeHandle(ref, () => ({
    flush, save: async () => await flush() ? page.current?.version ?? null : null, unsaved: () => page.current?.unsaved ?? false, renamed: (to) => page.current?.renamed(to),
    insert: (passage) => {
      const view = editor.current;
      if (!view || conflict) return false;
      setPreview(null);
      insertPassage(view, passage);
      // The page may only come into view now, and cannot scroll before that.
      requestAnimationFrame(() => { if (editor.current === view) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main, { y: "center" }) }); });
      return true;
    },
  }), [flush, conflict]);

  useEffect(() => { if (pages) void page.current?.seen((pages.find((known) => known.name === name) ?? pages.find((known) => samePage(known.name, name)))?.version ?? null); }, [pages, name]);
  useEffect(() => { if (!shown) void flush(); }, [shown, flush]);
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === "hidden") void flush(); };
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [flush]);

  const look = async () => {
    await flush();   // the server finds the files a page shows when it is saved
    if (page.current) setPreview({ text: page.current.text, files: page.current.files });
  };
  const others = pages?.filter((known) => !samePage(known.name, name)) ?? [];
  return (
    <div className="note" hidden={!shown}>
      <div className="note-bar">
        <span role="status" className={state.status === "failed" ? "problem" : "hint"}>{SAID[state.status] ?? state.problem}</span>
        {state.status === "failed" && <button type="button" onClick={() => void flush()}>重试</button>}
        {words.trim() && !preview && !conflict && others.length > 0
          && <RecordElsewhere pages={others.map((other) => other.name)} onChoose={(to) => onRecord(to, passageOf(words, { kind: "note", page: name }))} />}
        <button type="button" aria-pressed={preview !== null} disabled={conflict} onClick={() => preview ? setPreview(null) : void look()}>{preview ? "编辑" : "预览"}</button>
      </div>
      {conflict && <Conflict mine={state.mine} theirs={state.theirs} onChoose={(which) => void page.current?.choose(which)} />}
      {preview && !conflict && <section className="note-preview" aria-label="预览"><Markdown text={preview.text} files={preview.files} /></section>}
      <div className="note-text" ref={place} hidden={preview !== null || conflict} />
    </div>
  );
}
const SAID: Partial<Record<PageState["status"], string>> = { saved: "已保存", waiting: "有改动", saving: "正在保存", conflict: "等你选" };

function Conflict({ mine, theirs, onChoose }: { mine: string; theirs: Note | null; onChoose: (which: "mine" | "theirs") => void }) {
  return (
    <div role="alert" className="conflict">
      <p>{theirs ? "你写的时候，这一页刚被改过。两份都在下面，选一份接着写，另一份 WL 会留底。" : "你写的时候，这一页被改名或删除了。"}</p>
      <h4>你写的</h4>
      <pre>{mine}</pre>
      <button type="button" className="primary" onClick={() => onChoose("mine")}>留我的</button>
      {theirs && <><h4>另一份</h4><pre>{splitFormat(theirs.text).body}</pre></>}
      <button type="button" onClick={() => onChoose("theirs")}>{theirs ? "用另一份" : "不要了，关掉这一页"}</button>
    </div>
  );
}

function RecordElsewhere({ pages, onChoose }: { pages: string[]; onChoose: (page: string) => Promise<void> }) {
  const [choosing, setChoosing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const choose = (page: string) => onChoose(page).then(() => setChoosing(false), (error: unknown) => setProblem(messageOf(error)));
  return (
    <div className="elsewhere">
      <button type="button" aria-expanded={choosing} onClick={() => { setChoosing(!choosing); setProblem(null); }}>记到另一页</button>
      {choosing && (
        <div className="choices">
          {problem && <p role="alert" className="problem">{problem}</p>}
          <ul aria-label="记到哪一页">{pages.map((page) => <li key={page}><button type="button" className="quiet" onClick={() => void choose(page)}>{page}</button></li>)}</ul>
        </div>
      )}
    </div>
  );
}
