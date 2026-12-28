import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { z } from "zod";
import type { NoteInfo } from "../../shared/contracts.ts";
import { samePage } from "../../shared/notes.ts";
import { ApiFailure, messageOf, type Api } from "../api.ts";
import { recall, remember } from "../remember.ts";
import type { Shown } from "./changes.ts";
import { Difference } from "./Difference.tsx";
import { FolderSetting } from "./FolderSetting.tsx";
import { NotePage, type PageHandle } from "./NotePage.tsx";
import { SendPage } from "./SendPage.tsx";
import { TakePage } from "./TakePage.tsx";
import { LABELS, useFolder } from "./use-folder.ts";

export type NotesHandle = {
  /** Saves every open page. False when words are left that could not be saved, or a passage on its way did not arrive. */
  flush(): Promise<boolean>;
  /** Puts a passage into the page in view, or into the one with this name, which is made when there is none. Fails when it cannot go there. */
  record(passage: string, fallbackPage: string): Promise<void>;
};
/** `onOpen` is told the page in view, or null when none is. `compared` is a change of an answer, shown in place of that page. */
type Props = {
  api: Api; bookId: string; shown: boolean; pages: NoteInfo[] | null; problem?: string | null;
  onChanged: () => Promise<void>; onOpen: (page: string | null) => void; onHide: () => void;
  compared?: Shown | null; onCompare?: (shown: Shown | null) => void; ref?: Ref<NotesHandle>;
};
/** `id` stays when a page is renamed. */
type Tab = { id: number; name: string };
type Waiting = { passage: string; done: () => void; failed: (why: unknown) => void };
type Asking = { kind: "new" | "folder" | "take" } | { kind: "rename" | "remove"; page: string };

const Remembered = z.object({ open: z.array(z.string()), active: z.string().nullable() });
function remembered(bookId: string): z.infer<typeof Remembered> {
  try {
    return Remembered.parse(JSON.parse(recall(`notes:${bookId}`) ?? ""));
  } catch {
    return { open: [], active: null };
  }
}

/** The notes of a book: the pages that are open, and a list of all. */
export function Notes({ api, bookId, shown, pages, problem: listProblem = null, onChanged, onOpen, onHide, compared = null, onCompare, ref }: Props) {
  const [start] = useState(() => remembered(bookId));
  const [tabs, setTabs] = useState<Tab[]>(() => start.open.map((name, id) => ({ id, name })));
  const [active, setActive] = useState<number | null>(() => tabs.find(({ name }) => name === start.active)?.id ?? null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { view: folder, problem: folderProblem, refresh: lookInFolder } = useFolder(api, bookId, shown);
  const [covered, setCovered] = useState(false);
  const changed = async () => { await Promise.all([onChanged(), lookInFolder()]); };
  const nextId = useRef(tabs.length);
  const handles = useRef(new Map<number, PageHandle>());
  /** Passages for pages that are still being read. */
  const waiting = useRef(new Map<number, Waiting[]>());
  /** Everything that is on its way into a page, from the click on. */
  const recording = useRef(new Set<Promise<void>>());
  const track = async (work: Promise<void>) => {
    recording.current.add(work);
    try { await work; } finally { recording.current.delete(work); }
  };
  /** Pages that could not be read, and why. */
  const unread = useRef(new Map<number, unknown>());
  const giveUp = (id: number, why: unknown) => {
    const passages = waiting.current.get(id) ?? [];
    waiting.current.delete(id);
    passages.forEach(({ failed }) => failed(why));
  };
  const inView = tabs.find(({ id }) => id === active) ?? null;
  const openName = shown ? inView?.name ?? null : null;

  useEffect(() => { remember(`notes:${bookId}`, JSON.stringify({ open: tabs.map(({ name }) => name), active: inView?.name ?? null })); }, [bookId, tabs, inView]);
  const tell = useRef(onOpen);
  useEffect(() => { tell.current = onOpen; }, [onOpen]);
  useEffect(() => { tell.current(openName); }, [openName]);
  useEffect(() => {
    const onLeave = (event: BeforeUnloadEvent) => {
      const unsaved = [...handles.current.values()].filter((page) => page.unsaved());
      if (!unsaved.length && !recording.current.size) return;
      unsaved.forEach((page) => void page.flush());
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);
  const open = (name: string): number => {
    const known = tabs.find((tab) => tab.name === name);
    const id = known?.id ?? nextId.current++;
    if (!known) setTabs((now) => [...now, { id, name }]);
    setActive(id);
    onCompare?.(null);
    setAsking(null);
    setProblem(null);
    return id;
  };
  /** Resolves once the passage is in the page. */
  const put = async (id: number, passage: string) => {
    const page = handles.current.get(id);
    if (unread.current.has(id)) throw unread.current.get(id);
    if (!page) await new Promise<void>((done, failed) => { waiting.current.set(id, [...waiting.current.get(id) ?? [], { passage, done, failed }]); });
    else if (!page.insert(passage)) throw new ApiFailure("note_conflict", "这一页有两份内容在等你选，先选好留哪一份，再记。", false);
  };
  const recordIn = async (name: string, passage: string) => {
    let page = pages?.find((known) => samePage(known.name, name))?.name;
    if (!page) {
      try {
        page = (await api.saveNote(bookId, name, { text: "", base: null })).name;
      } catch (error) {
        if (!(error instanceof ApiFailure && error.code === "note_exists")) throw error;
        page = (await api.notes(bookId)).find((known) => samePage(known.name, name))?.name ?? name;   // made since the last look
      }
      await changed();
    }
    await put(open(page), passage);
  };
  useImperativeHandle(ref, () => ({
    record: (passage, fallbackPage) => {
      onCompare?.(null);
      return track(inView ? put(inView.id, passage) : recordIn(fallbackPage, passage));
    },
    flush: async () => {
      const passages = await Promise.allSettled(recording.current);
      if (passages.some(({ status }) => status === "rejected")) return false;
      const open = [...handles.current];
      const saved = await Promise.all(open.map(([, page]) => page.flush()));
      const left = open.find((_, i) => !saved[i]);
      if (left) {
        setActive(left[0]);
        onCompare?.(null);
      }
      return !left;
    },
  }));

  const drop = (id: number) => {
    giveUp(id, new ApiFailure("note_missing", "这一页已经关掉了，没有记上。", false));
    unread.current.delete(id);
    setTabs((now) => now.filter((tab) => tab.id !== id));
    setActive((now) => now === id ? tabs.findLast((tab) => tab.id !== id)?.id ?? null : now);
  };
  const close = async (id: number) => {
    if (await handles.current.get(id)?.flush() !== false) drop(id);
    else setActive(id);
  };
  const attempt = async (work: () => Promise<void>) => {
    setProblem(null);
    try { await work(); } catch (error) { setProblem(messageOf(error)); }
  };

  const create = (name: string) => attempt(async () => {
    await api.saveNote(bookId, name, { text: "", base: null });
    open(name);
    await changed();
  });
  const rename = (page: string, to: string) => attempt(async () => {
    const tab = tabs.find(({ name }) => name === page);
    const handle = tab && handles.current.get(tab.id);
    if (handle && !await handle.flush()) return setProblem("这一页还有没存上的字，先处理好再改名。");
    const { name } = await api.renameNote(bookId, page, to);
    handle?.renamed(name);
    setTabs((now) => now.map((known) => known.name === page ? { ...known, name } : known));
    setAsking(null);
    await changed();
  });
  const removePage = (page: string) => attempt(async () => {
    const tab = tabs.find(({ name }) => name === page);
    // What WL keeps of a removed page has to be all there was.
    if (tab && await handles.current.get(tab.id)?.flush() === false) return setProblem("这一页还有没存上的字，先处理好再删除。");
    await api.removeNote(bookId, page);
    if (tab) drop(tab.id);
    await changed();
    setAsking(null);
  });

  const take = async (path: string) => {
    const { page } = await api.takeNote(bookId, { folder: folder?.folder ?? "", path }).catch((error: unknown) => {
      void lookInFolder();
      throw error;
    });
    open(page);
    await changed();
  };
  const labelOf = (page: string) => {
    const link = folder?.links.find((known) => known.page === page);
    return link ? `${link.path} · ${LABELS[link.state]}` : "只在 WL";
  };

  return (
    <section className="notes" aria-label="笔记" hidden={!shown}>
      <div className="notes-bar">
        <div role="tablist" aria-label="打开的笔记">
          {tabs.map(({ id, name }) => (
            <span key={id} className="tab" data-active={id === active || undefined}>
              <button type="button" role="tab" aria-selected={id === active} onClick={() => { setActive(id); onCompare?.(null); }}>{name}</button>
              <button type="button" className="quiet" aria-label={`关闭 ${name}`} onClick={() => void close(id)}>×</button>
            </span>
          ))}
        </div>
        <button type="button" aria-label="新建一页" title="新建一页" onClick={() => { setActive(null); onCompare?.(null); setAsking({ kind: "new" }); setProblem(null); }}>＋</button>
        <button type="button" aria-pressed={!inView} onClick={() => { setActive(null); onCompare?.(null); setAsking(null); setProblem(null); }}>全部</button>
        <button type="button" onClick={onHide}>收起</button>
      </div>
      {compared && <Difference key={`${compared.what}:${compared.change.before}:${compared.change.after}`} api={api} {...compared} onClose={() => onCompare?.(null)} />}
      {!inView && !compared && (
        <div className="note-list">
          {asking?.kind === "folder" ? <FolderSetting api={api} folder={folder?.folder ?? null} onCancel={() => setAsking(null)} onDone={async () => { await lookInFolder(); setAsking(null); }} />
            : asking?.kind === "take" ? <TakePage key={folder?.folder} api={api} onTake={take} onCancel={() => setAsking(null)} />
            : folder && (
              <div className="folder">
                <p className="hint">{folder.folder === null ? "还没有设笔记文件夹。设了以后，可以把笔记写到 Obsidian 等软件里。" : `笔记文件夹：${folder.folder}`}</p>
                <button type="button" onClick={() => { setAsking({ kind: "folder" }); setProblem(null); }}>{folder.folder === null ? "设笔记文件夹" : "更改"}</button>
                {folder.folder !== null && <button type="button" onClick={() => { setAsking({ kind: "take" }); setProblem(null); }}>从笔记文件夹拿一页</button>}
              </div>
            )}
          {folderProblem && <p role="alert" className="problem">{folderProblem}</p>}
          {asking?.kind === "new" && <NameForm start="" action="新建" onDone={create} onCancel={() => setAsking(null)} />}
          {problem && <p role="alert" className="problem">{problem}</p>}
          {!pages && <p className={listProblem ? "problem" : "hint"}>{listProblem ?? "正在读取笔记"}</p>}
          {pages?.length === 0 && !asking && <p className="hint">还没有笔记。点“＋”新建一页，自己写，或者让 AI 帮你记。</p>}
          {pages && pages.length > 0 && (
            <ul aria-label="全部笔记">
              {pages.map(({ name }) => (
                <li key={name}>
                  {asking?.kind === "rename" && asking.page === name
                    ? <NameForm start={name} action="改名" onDone={(to) => rename(name, to)} onCancel={() => setAsking(null)} />
                    : <span className="listed">
                        <button type="button" className="quiet" onClick={() => void open(name)}>{name}</button>
                        {folder?.folder && !folderProblem && <span className="hint">{labelOf(name)}</span>}
                      </span>}
                  {asking?.kind === "remove" && asking.page === name
                    ? <span className="row"><button type="button" className="danger" onClick={() => void removePage(name)}>确认删除</button><button type="button" onClick={() => setAsking(null)}>不删</button></span>
                    : asking?.kind === "rename" && asking.page === name ? null : <span className="row">
                        <button type="button" className="quiet" aria-label={`改名 ${name}`} onClick={() => { setAsking({ kind: "rename", page: name }); setProblem(null); }}>改名</button>
                        <button type="button" className="quiet danger" aria-label={`删除 ${name}`} onClick={() => { setAsking({ kind: "remove", page: name }); setProblem(null); }}>删除</button>
                      </span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {inView && !compared && <SendPage key={inView.id} api={api} bookId={bookId} page={inView.name} view={folder} problem={folderProblem}
        save={async () => await handles.current.get(inView.id)?.save() ?? null} onDone={changed} onCover={setCovered} />}
      {tabs.map(({ id, name }) => (
        <NotePage key={id} api={api} bookId={bookId} name={name} pages={pages} shown={shown && id === active && !compared && !covered} onGone={() => drop(id)} onRecord={(page, passage) => track(recordIn(page, passage))}
          onRead={(problem) => {
            if (problem === null) return void unread.current.delete(id);
            unread.current.set(id, problem);
            giveUp(id, problem);
          }}
          ref={(page) => { 
            if (!page) return void handles.current.delete(id);
            handles.current.set(id, page);
            const passages = waiting.current.get(id) ?? [];
            waiting.current.delete(id);
            passages.forEach(({ passage, done }) => { page.insert(passage); done(); });
          }} />
      ))}
    </section>
  );
}

function NameForm({ start, action, onDone, onCancel }: { start: string; action: string; onDone: (name: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(start);
  const [busy, setBusy] = useState(false);
  return (
    <form className="row" onSubmit={(event) => {
      event.preventDefault();
      if (!name.trim() || busy) return;
      setBusy(true);
      void onDone(name.trim()).finally(() => setBusy(false));
    }}>
      <input aria-label="页名" placeholder="页名，例如 ARP" autoFocus value={name} onChange={(event) => setName(event.target.value)} />
      <button type="submit" className="primary" disabled={!name.trim() || busy}>{action}</button>
      <button type="button" onClick={onCancel}>取消</button>
    </form>
  );
}
