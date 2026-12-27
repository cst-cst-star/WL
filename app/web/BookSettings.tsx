import { useEffect, useState } from "react";
import type { BookSetting } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";

type Loaded = BookSetting & { folder: string };

/** What the learner asks of the AI in one book. Nothing else is sent along, so this is the place to change how it answers. */
export function BookSettings({ api, bookId, onEdit, onSaved }: { api: Api; bookId: string; onEdit?: () => void; onSaved: () => void }) {
  const [setting, setSetting] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [noWeb, setNoWeb] = useState(false);

  useEffect(() => {
    let current = true;
    api.setting(bookId).then((found) => { if (current) { setSetting(found); setProblem(null); } }, (error: unknown) => { if (current) setProblem(messageOf(error)); });
    // Only a hint depends on this, so a failure needs no words of its own.
    api.auth().then(({ provider }) => { if (current) setNoWeb(provider !== "openai"); }, () => undefined);
    return () => { current = false; };
  }, [api, bookId, round]);

  if (!setting) {
    return <div className="book-settings">{problem
      ? <p role="alert" className="problem">{problem} <button type="button" onClick={() => setRound((n) => n + 1)}>重新读取</button></p>
      : <p className="hint">正在读取设定</p>}</div>;
  }
  const edit = (part: Partial<BookSetting>) => { setSetting({ ...setting, ...part }); onEdit?.(); };
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api.saveSetting(bookId, { text: setting.text, webSearch: setting.webSearch });
      onSaved();
    } catch (error) { setProblem(messageOf(error)); }
    setBusy(false);
  };
  return (
    <form className="book-settings" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label>给 AI 的设定，只用于这本书的主对话
        <textarea disabled={busy} rows={4} maxLength={20_000} value={setting.text} placeholder="例如：这次看第 159–160 页。先讲结论，再举例子。" onChange={(event) => edit({ text: event.target.value })} />
      </label>
      <p className="hint">原样发给 AI，WL 不添加别的要求。可以清空。下一次提问生效。</p>
      <label className="switch"><input type="checkbox" disabled={busy} checked={setting.webSearch} onChange={(event) => edit({ webSearch: event.target.checked })} />允许 AI 联网搜索</label>
      <p className="hint">{noWeb ? "只有用 ChatGPT 登录时才能联网。" : "搜索词由 AI 决定，可能包含教材或问题里的内容。"}</p>
      <p className="hint">AI 写的文件放在 <code>{setting.folder}</code></p>
      {problem && <p role="alert" className="problem">{problem}</p>}
      <div className="row actions"><button type="submit" className="primary" disabled={busy}>保存设定</button></div>
    </form>
  );
}
