import { useState } from "react";
import { messageOf, type Api } from "../api.ts";

/** Where the learner's notes app keeps its files. */
export function FolderSetting({ api, folder, onDone, onCancel }: { api: Pick<Api, "setFolder">; folder: string | null; onDone: () => Promise<void>; onCancel: () => void }) {
  const [typed, setTyped] = useState(folder ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (chosen: string | null) => {
    setBusy(true);
    setProblem(null);
    try {
      await api.setFolder(chosen);
      await onDone();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="folder-form" onSubmit={(event) => { event.preventDefault(); if (typed.trim() && !busy) void save(typed); }}>
      <label>笔记文件夹的位置<input autoFocus value={typed} placeholder="例如 D:\Obsidian\学习" onChange={(event) => setTyped(event.target.value)} /></label>
      <p className="hint">可以是 Obsidian 库，或库里的一个文件夹。只有你点按钮时，WL 才往里写；AI 看不到它。</p>
      {problem && <p role="alert" className="problem">{problem}</p>}
      <div className="row">
        <button type="submit" className="primary" disabled={!typed.trim() || busy}>保存</button>
        <button type="button" onClick={onCancel}>取消</button>
        {folder !== null && <button type="button" className="quiet" disabled={busy} onClick={() => void save(null)}>不用笔记文件夹</button>}
      </div>
    </form>
  );
}
