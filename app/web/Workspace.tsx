import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { Book, ParseProgress, Section } from "../shared/contracts.ts";
import { ApiFailure, messageOf, type Api, type Attached } from "./api.ts";
import { BookSettings } from "./BookSettings.tsx";
import { Chat, type Record } from "./Chat.tsx";
import { Contents } from "./Contents.tsx";
import type { Drafts } from "./drafts.ts";
import { Notes, type NotesHandle } from "./notes/Notes.tsx";
import { NoteActionsContext, type Changed, type NoteActions, type Shown } from "./notes/changes.ts";
import { pageNameFor, passageOf, today } from "./notes/passage.ts";
import { useNotePages } from "./notes/use-note-pages.ts";
import { openPdf, type PdfSource } from "./pdf.ts";
import { Reader } from "./Reader.tsx";
import { SelectionCard } from "./SelectionCard.tsx";
import { recall, remember } from "./remember.ts";

const POLL_MS = 2000;
const MAX_MISSES = 10;

/** One open book: the page on the left, the study panel beside it, and the notes on the right when they are wanted. */
export function Workspace({ api, book, drafts, onLeave }: { api: Api; book: Book; drafts: Drafts; onLeave: () => void }) {
  const [pdf, setPdf] = useState<PdfSource | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sections, setSections] = useState<Section[] | null>(null);
  const [sectionsProblem, setSectionsProblem] = useState<string | null>(null);
  const [sectionsRound, setSectionsRound] = useState(0);
  const [openId, setOpenId] = useState(() => recall(`section:${book.id}`));
  const [showContents, setShowContents] = useState(openId === null);
  const [showQuestions, setShowQuestions] = useState(false);
  /** Hidden only while it holds something not saved. Otherwise it is null, so that opening it reads the setting again. */
  const [settings, setSettings] = useState<"shown" | "hidden" | null>(null);
  const settingsEdited = useRef(false);
  const showSettings = settings === "shown";
  const closeSettings = () => setSettings(settingsEdited.current ? "hidden" : null);
  const [target, setTarget] = useState(() => ({ page: Math.min(book.pageCount, Number(recall(`page:${book.id}`)) || 1) }));
  const [page, setPage] = useState(target.page);
  const [attached, setAttached] = useState<Attached | null>(null);
  const selection = attached && "selection" in attached ? attached.selection : null;
  const { progress, trouble, refresh } = useProgress(api, book.id);
  const [showNotes, setShowNotes] = useState(() => recall("notes-shown") === "yes");
  const [openNote, setOpenNote] = useState<string | null>(null);
  const notes = useRef<NotesHandle>(null);
  const [compared, setCompared] = useState<Shown | null>(null);
  const { pages: notePages, problem: notesProblem, refresh: refreshNotes } = useNotePages(api, book.id);
  const toggleNotes = useCallback((shown: boolean) => {
    remember("notes-shown", shown ? "yes" : "no");
    setShowNotes(shown);
  }, []);
  const revise = useCallback(async ({ page: changed, before, after }: Changed, work: Api["undoNote"]) => {
    // What was typed since is saved first, and then the server refuses: it would be lost.
    if (await notes.current?.flush() === false) {
      toggleNotes(true);
      throw new ApiFailure("note_unsaved", "笔记里还有没存上的字，先处理好再试。", false);
    }
    try { await work(book.id, changed, { before, after }); } finally { await refreshNotes(); }
  }, [book.id, refreshNotes, toggleNotes]);
  const noteActions = useMemo<NoteActions>(() => ({
    pages: notePages,
    shown: showNotes ? compared : null,
    show: (shown) => {
      if (shown) toggleNotes(true);
      setCompared(shown);
    },
    undo: (change) => revise(change, api.undoNote),
    redo: (change) => revise(change, api.redoNote),
  }), [api, compared, notePages, revise, showNotes, toggleNotes]);
  const open = sections?.find((section) => section.id === openId) ?? null;
  const questionsInView = showQuestions && !showContents && open !== null;

  useEffect(() => {
    let current = true;
    let source: PdfSource | null = null;
    openPdf(api.fileUrl(book.id)).then((opened) => {
      if (!current) return void opened.close();
      source = opened;
      setPdf(opened);
    }, () => { if (current) setProblem("打不开这本教材。如果移动过文件，请回到书架，从新位置重新导入一次，进度会保留。"); });
    return () => {
      current = false;
      void source?.close();
    };
  }, [api, book.id]);

  useEffect(() => {
    let current = true;
    api.sections(book.id).then((found) => {
      if (!current) return;
      setSections(found);
      setSectionsProblem(null);
    }, (error: unknown) => { if (current) setSectionsProblem(messageOf(error)); });
    return () => { current = false; };
  }, [api, book.id, sectionsRound]);

  const loadBlocks = useCallback((n: number) => api.blocks(book.id, n, n), [api, book.id]);
  const act = (work: Promise<unknown>) => void work.then(refresh, (error: unknown) => setProblem(messageOf(error)));

  const openSection = (section: Section) => {
    remember(`section:${book.id}`, section.id);
    setOpenId(section.id);
    if (section.id !== openId) setAttached((now) => now && "quote" in now ? null : now);   // its answer belongs to the section left
    setShowContents(false);
    setTarget({ page: section.startPage });
    act(api.openSection(section.id));
  };
  const attach = (now: Attached | null) => {
    setAttached(now);
    if (now) setShowContents(false);
  };
  const recording = useRef(false);
  const record: Record = async (text, from) => {
    if (recording.current) return false;   // a second click while the page is being read
    recording.current = true;
    toggleNotes(true);
    const section = open?.title ?? book.title;
    const passage = passageOf(text, typeof from === "object" ? { kind: "book", title: book.title, page: from.page } : { kind: from === "side" ? "side" : "answer", section, date: today() });
    try {
      await notes.current?.record(passage, pageNameFor(section));
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(messageOf(error));
      return false;
    } finally {
      recording.current = false;
    }
  };
  const leave = async () => {
    if (await notes.current?.flush() === false) toggleNotes(true);   // words are left that could not be saved
    else onLeave();
  };
  const onPageChange = (n: number) => {
    remember(`page:${book.id}`, String(n));
    setPage(n);
  };

  return (
    <NoteActionsContext value={noteActions}><div className="workspace">
      <header className="top">
        <button type="button" onClick={() => void leave()}>书架</button>
        <strong className="book-title">{book.title}</strong>
        <ParseStatus progress={progress} trouble={trouble} onReconnect={refresh} onResume={() => act(api.resume(book.id))} />
      </header>
      {problem && <p role="alert" className="problem banner">{problem} <button type="button" className="quiet" onClick={() => setProblem(null)}>知道了</button></p>}
      <Split name="split-notes" label="调整笔记的宽度" start={70} closed={!showNotes} left={<Split name="split" label="调整两栏宽度" start={58} left={pdf
        ? <Reader book={book} pdf={pdf} progress={progress} selection={selection} target={target} loadBlocks={loadBlocks}
            onSelect={(picked) => attach(picked && { selection: picked })} onPageChange={onPageChange} onRetry={(n) => act(api.retryPage(book.id, n))} />
        : <section className="reader"><p className="opening">{problem ? "" : "正在打开教材"}</p></section>}
      right={
        <section className="study" aria-label="学习">
          <div className="study-bar">
            <h2>{open?.title ?? "选一节开始"}</h2>
            <div className="row">
              <button type="button" aria-expanded={questionsInView} disabled={!open} onClick={() => {
                setShowQuestions(!questionsInView);
                setShowContents(false);
              }}>问题</button>
              <button type="button" aria-expanded={showSettings} onClick={() => showSettings ? closeSettings() : setSettings("shown")}>设定</button>
              <button type="button" aria-expanded={showContents} onClick={() => setShowContents(!showContents)}>目录</button>
              <button type="button" aria-expanded={showNotes} onClick={() => toggleNotes(!showNotes)}>笔记</button>
            </div>
          </div>
          {settings && <div hidden={!showSettings}><BookSettings api={api} bookId={book.id} onEdit={() => { settingsEdited.current = true; }}
            onSaved={() => { settingsEdited.current = false; closeSettings(); }} /></div>}
          {showContents && !sections && (
            <div className="study-body">{sectionsProblem
              ? <p role="alert" className="problem">{sectionsProblem} <button type="button" onClick={() => setSectionsRound((n) => n + 1)}>重新读取目录</button></p>
              : <p className="hint">正在读取目录</p>}</div>
          )}
          {showContents && sections
            ? <Contents book={book} sections={sections} openId={openId} page={page} onOpen={openSection}
                onSave={async (base, list) => setSections(await api.saveSections(book.id, base, list))} />
            : !showContents && !open && <div className="study-body">
                {selection && <SelectionCard selection={selection} onClear={() => setAttached(null)}
                  onRecord={() => void record(selection.text, { page: selection.page }).then((done) => { if (done) setAttached(null); })} />}
                <p className="hint">先在目录里选一节，就可以提问。</p>
              </div>}
          {open && (   // stays while the contents are shown, so that a half-typed question is not lost
            <div className="chat-place" hidden={showContents}>
              <Chat key={open.id} api={api} section={open} page={page} note={openNote} attached={attached} onAttach={attach} onPage={(n) => setTarget({ page: n })} onRecord={record}
                drafts={drafts} questions={questionsInView} onQuestions={setShowQuestions} />
            </div>
          )}
        </section>} />}
      right={<Notes ref={notes} api={api} bookId={book.id} shown={showNotes} pages={notePages} problem={notesProblem} onChanged={refreshNotes} onOpen={setOpenNote} onHide={() => toggleNotes(false)} compared={compared} onCompare={setCompared} />} />
    </div></NoteActionsContext>
  );
}

function ParseStatus({ progress, trouble, onReconnect, onResume }: { progress: ParseProgress | null; trouble: string | null; onReconnect: () => void; onResume: () => void }) {
  if (trouble) return <p className="parse problem" role="status">{trouble} <button type="button" onClick={onReconnect}>重新连接</button></p>;
  if (!progress) return null;
  const { done, failed, total, problem, failure } = progress;
  if (problem) return <p className="parse problem" role="status">{problem} <button type="button" onClick={onResume}>继续解析</button></p>;
  if (done === total) return null;
  return (
    <p className="parse" role="status">
      {done + failed < total && <progress value={done + failed} max={total} aria-label="解析进度" />}
      已解析 {done} / {total} 页{failed > 0 && <>，{failed} 页失败{failure && `（${failure}）`} <button type="button" onClick={onResume}>重新解析</button></>}
    </p>
  );
}

/** Asks for progress every two seconds until there is nothing left to parse, or an answer that asking again cannot change. */
function useProgress(api: Api, bookId: string) {
  const [progress, setProgress] = useState<ParseProgress | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let timer: number | undefined;
    let current = true;
    let misses = 0;
    const ask = async () => {
      let again: boolean;
      try {
        const now = await api.progress(bookId);
        if (!current) return;
        setProgress(now);
        setTrouble(null);
        misses = 0;
        again = now.running || (!now.problem && now.done + now.failed < now.total);
      } catch (error) {
        if (!current) return;
        setTrouble(messageOf(error));
        again = error instanceof ApiFailure && error.retryable && ++misses < MAX_MISSES;   // WL may be restarting
      }
      if (current && again) timer = window.setTimeout(() => void ask(), POLL_MS);
    };
    void ask();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [api, bookId, round]);
  return { progress, trouble, refresh: useCallback(() => setRound((n) => n + 1), []) };
}

/** Two columns with a divider. `name` is a class, and what its place is remembered by, `start` the share of the left one at first. `closed` hides the right one, which stays alive. */
function Split({ name, label, start, closed = false, left, right }: { name: string; label: string; start: number; closed?: boolean; left: ReactNode; right: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(() => Number(recall(name)) || start);
  const change = (value: number) => {
    const next = Math.min(80, Math.max(25, value));
    setShare(next);
    remember(name, String(next));
  };
  const onMove = (event: PointerEvent) => {
    if (!event.buttons || !root.current) return;
    const box = root.current.getBoundingClientRect();
    change(((event.clientX - box.left) / box.width) * 100);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft") change(share - 2);
    if (event.key === "ArrowRight") change(share + 2);
  };
  return (
    <div className={`split ${name}`} ref={root} style={{ gridTemplateColumns: closed ? "minmax(0, 1fr)" : `minmax(0, ${share}fr) 9px minmax(0, ${100 - share}fr)` }}>
      {left}
      <div className="divider" hidden={closed} role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={Math.round(share)} tabIndex={0}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={onMove} onKeyDown={onKey} />
      {right}
    </div>
  );
}
