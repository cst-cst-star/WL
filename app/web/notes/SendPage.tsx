import { useEffect, useRef, useState } from "react";
import type { FolderView } from "../../shared/contracts.ts";
import { ApiFailure, messageOf, type Api } from "../api.ts";
import { FolderSetting } from "./FolderSetting.tsx";
import { TwoTexts } from "./TwoTexts.tsx";
import { LABELS } from "./use-folder.ts";

type Text = { version: string; text: string };
type Step = { kind: "folder" } | { kind: "place" } | { kind: "gone"; folder: string; path: string } | { kind: "differ"; folder: string; path: string; here: Text; there: Text; again: boolean };
type Props = {
  api: Api; bookId: string; page: string; view: FolderView | null; problem: string | null;
  /** Saves the page and tells its version; null when words are left that could not be saved. */
  save: () => Promise<string | null>;
  /** The page or its file has changed. */
  onDone: () => Promise<void>;
  /** While the two texts are shown, the page is out of view. */
  onCover: (covered: boolean) => void;
};

/** Where the page in view belongs in the notes folder, and the way there. Nothing is written over that the learner has not seen. */
export function SendPage({ api, bookId, page, view, problem: folderProblem, save, onDone, onCover }: Props) {
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const folder = view?.folder ?? null;
  // What was compared or typed is about the folder in view then, and ends with it.
  const [about, setAbout] = useState(folder);
  if (folder !== about) {
    setAbout(folder);
    if (step && about !== null) {
      setStep(null);
      setProblem("笔记文件夹刚换过，什么都没有写。请看清是哪个文件夹再操作。");
    }
  }
  const covered = step?.kind === "differ";
  const cover = useRef(onCover);
  useEffect(() => { cover.current = onCover; }, [onCover]);
  useEffect(() => {
    cover.current(covered);
    return () => cover.current(false);
  }, [covered]);

  const link = view?.links.find((known) => known.page === page);
  const attempt = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try { await work(); } catch (error) { setProblem(messageOf(error)); void onDone(); } finally { setBusy(false); }
  };
  const saved = async () => {
    const version = await save();
    if (version === null) throw new ApiFailure("not_saved", "这一页还有字还没存上，先处理好再写入。", false);
    return version;
  };
  const compare = async (folder: string, path: string, again: boolean) => {
    await saved();
    const [here, there] = await Promise.all([api.note(bookId, page), api.folderFile(path)]);
    void onDone();   // the label tells which side it was
    setStep(there ? { kind: "differ", folder, path, here, there, again } : { kind: "gone", folder, path });
  };
  const done = async () => {
    setStep(null);
    await onDone();
  };
  /** Does what the learner chose, unless something is no longer as they saw it: then they look again. */
  const unlessChanged = async (folder: string, path: string, again: boolean, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      const changed = error instanceof ApiFailure && (error.code === "folder_file_changed" || (again && error.code === "note_changed"));
      if (!changed) throw error;
      return compare(folder, path, again);
    }
    await done();
  };
  const send = (folder: string, path: string, seen?: null) => attempt(async () => {
    const base = await saved();
    await unlessChanged(folder, path, false, () => api.sendNote(bookId, page, { folder, path, base, ...(seen === undefined ? {} : { seen }) }));
  });
  const choose = ({ folder, path, here, there }: Extract<Step, { kind: "differ" }>, which: "here" | "there") => attempt(() =>
    unlessChanged(folder, path, true, () => which === "here" ? api.sendNote(bookId, page, { folder, path, base: here.version, seen: there.version })
      : api.adoptNote(bookId, page, { folder, path, base: here.version, seen: there.version })));

  const start = () => {
    setProblem(null);
    if (folder === null) setStep({ kind: "folder" });
    else if (!link) setStep({ kind: "place" });
    else if (link.state === "newer_there" || link.state === "both_changed") void attempt(() => compare(folder, link.path, false));
    else void send(folder, link.path);
  };
  const elsewhere = () => { setProblem(null); setStep({ kind: "place" }); };
  return (
    <>
      <div className="note-bar folder-bar">
        <span className={folderProblem ? "problem" : "hint"} data-link>{folderProblem ?? (link ? `${link.path} · ${LABELS[link.state]}` : "只在 WL")}</span>
        {!step && <button type="button" disabled={!view || busy} onClick={start}>{link?.state === "newer_there" || link?.state === "both_changed" ? "对照两边" : "写入笔记文件夹"}</button>}
        {!step && link && <button type="button" disabled={busy} onClick={elsewhere}>写到别处</button>}
      </div>
      {problem && <p role="alert" className="problem folder-form">{problem}</p>}
      {step?.kind === "folder" && <FolderSetting api={api} folder={null} onCancel={() => setStep(null)} onDone={async () => { await onDone(); setStep({ kind: "place" }); }} />}
      {step?.kind === "place" && folder !== null && <Place api={api} start={link?.path ?? [view?.lastFolder, `${page.split("/").at(-1)}.md`].filter(Boolean).join("/")} busy={busy} onChoose={(path) => void send(folder, path)} onCancel={() => setStep(null)} />}
      {step?.kind === "gone" && (
        <div className="folder-form">
          <p>笔记文件夹里找不到 {step.path}，可能被移走、改名或删除了。</p>
          <div className="row">
            <button type="button" disabled={busy} onClick={() => void send(step.folder, step.path, null)}>在原处重新建</button>
            <button type="button" onClick={elsewhere}>写到别处</button>
            <button type="button" onClick={() => setStep(null)}>取消</button>
          </div>
        </div>
      )}
      {step?.kind === "differ" && <TwoTexts path={step.path} here={step.here.text} there={step.there.text} again={step.again} busy={busy} onChoose={(which) => void choose(step, which)} onCancel={() => { setStep(null); void onDone(); }} />}
    </>
  );
}

const trimmed = (folder: string) => folder.split(/[/\\]/).map((part) => part.trim()).filter(Boolean).join("/");

function Place({ api, start, busy, onChoose, onCancel }: { api: Pick<Api, "folderFiles">; start: string; busy: boolean; onChoose: (path: string) => void; onCancel: () => void }) {
  const [folder, setFolder] = useState(() => start.split("/").slice(0, -1).join("/"));
  const [name, setName] = useState(() => (start.split("/").at(-1) ?? "").replace(/\.md$/i, ""));
  const [known, setKnown] = useState<{ folders: string[]; more: boolean } | null>(null);
  useEffect(() => {
    let current = true;
    api.folderFiles("").then((found) => { if (current) setKnown(found); }, () => undefined);   // only a help: writing tells what is wrong
    return () => { current = false; };
  }, [api]);
  const chosen = trimmed(folder);
  const isNew = chosen !== "" && known !== null && !known.folders.some((other) => other.toLowerCase() === chosen.toLowerCase());
  return (
    <form className="folder-form" onSubmit={(event) => {
      event.preventDefault();
      const file = name.trim().replace(/\.md$/i, "");
      if (file && !busy) onChoose([chosen, `${file}.md`].filter(Boolean).join("/"));
    }}>
      <label>子文件夹<input value={folder} list="note-folders" placeholder="不填就放在最外层" onChange={(event) => setFolder(event.target.value)} /></label>
      <datalist id="note-folders">{known?.folders.map((other) => <option key={other} value={other} />)}</datalist>
      <label>文件名<input value={name} onChange={(event) => setName(event.target.value)} /></label>
      {isNew && <p className="hint">{known.more ? `如果没有“${chosen}”这个文件夹，写入时会新建。` : `还没有“${chosen}”这个文件夹，写入时会新建。`}</p>}
      <div className="row">
        <button type="submit" className="primary" disabled={!name.trim() || busy}>写入</button>
        <button type="button" onClick={onCancel}>取消</button>
      </div>
    </form>
  );
}
