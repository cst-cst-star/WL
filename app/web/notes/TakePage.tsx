import { useEffect, useState } from "react";
import type { FolderFound } from "../../shared/contracts.ts";
import { messageOf, type Api } from "../api.ts";

const PAUSE_MS = 250;

/** Finds a file in the notes folder, to go on writing it in WL. */
export function TakePage({ api, onTake, onCancel }: { api: Pick<Api, "folderFiles">; onTake: (path: string) => Promise<void>; onCancel: () => void }) {
  const [words, setWords] = useState("");
  const [found, setFound] = useState<FolderFound | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      api.folderFiles(words).then((files) => { if (current) { setFound(files); setProblem(null); } },
        (error: unknown) => { if (current) { setFound(null); setProblem(messageOf(error)); } });
    }, words ? PAUSE_MS : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [api, words]);
  const take = async (path: string) => {
    setBusy(true);
    try { await onTake(path); } catch (error) { setProblem(messageOf(error)); } finally { setBusy(false); }
  };
  return (
    <section className="take" aria-label="从笔记文件夹拿一页">
      <div className="row">
        <input aria-label="搜索文件名" placeholder="搜索文件名" autoFocus value={words} onChange={(event) => setWords(event.target.value)} />
        <button type="button" onClick={onCancel}>取消</button>
      </div>
      {problem && <p role="alert" className="problem">{problem}</p>}
      {!found && !problem && <p className="hint">正在查找</p>}
      {found?.files.length === 0 && <p className="hint">没有找到。</p>}
      {found?.more && <p className="hint">没有全部列出，再输入几个字。</p>}
      {found && found.files.length > 0 && (
        <ul aria-label="找到的文件">{found.files.map((path) => <li key={path}><button type="button" className="quiet" disabled={busy} onClick={() => void take(path)}>{path}</button></li>)}</ul>
      )}
    </section>
  );
}
