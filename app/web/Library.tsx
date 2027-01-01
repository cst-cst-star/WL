import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Book, Shelf as Shelved } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";
import { FolderForm, Shelf } from "./Shelf.tsx";

export function Library({ api, onOpen }: { api: Api; onOpen: (book: Book) => void }) {
  const [shelf, setShelf] = useState<Shelved | null>(null);
  /** Why the shelf could not be read. Kept apart from why a change failed, so that neither hides the other. */
  const [unread, setUnread] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const [makingProblem, setMakingProblem] = useState<string | null>(null);
  const [path, setPath] = useState("");
  const [chosen, setChosen] = useState("");
  const [importing, setImporting] = useState(false);
  const [importProblem, setImportProblem] = useState<string | null>(null);

  const list = useRef<HTMLDivElement>(null);
  /** What had the focus when the running change started. */
  const pressed = useRef<Element | null>(null);
  const newFolder = useRef<HTMLButtonElement>(null);
  const [formClosed, setFormClosed] = useState(0);

  useEffect(() => {
    if (formClosed && document.activeElement === document.body) newFolder.current?.focus();
  }, [formClosed]);

  // A browser takes the focus from a button that is disabled. Give it back after the change, unless something else
  // has the focus; when the button went with what it changed, the list gets it.
  useEffect(() => {
    if (busy || !pressed.current) return;
    const back = pressed.current.isConnected ? pressed.current : list.current;
    pressed.current = null;
    if (document.activeElement === document.body && back instanceof HTMLElement) back.focus({ preventScroll: true });
  }, [busy]);

  const read = useCallback(() => api.shelf().then(
    (found) => { setShelf(found); setUnread(null); },
    (error: unknown) => setUnread(messageOf(error)),
  ), [api]);

  useEffect(() => { void read(); }, [read]);

  // Every button that starts a change is disabled while `busy`, so only one runs at a time.
  const change = async (work: () => Promise<unknown>) => {
    pressed.current = document.activeElement;
    setBusy(true);
    setMakingProblem(null);
    setImportProblem(null);
    try {
      await work();
    } finally {
      await read();
      setBusy(false);
    }
  };

  const showMaking = (shown: boolean) => {
    setMaking(shown);
    setMakingProblem(null);
    if (!shown) setFormClosed((times) => times + 1);
  };
  const makeFolder = async (name: string) => {
    try {
      await change(() => api.addFolder(name));
      showMaking(false);
    } catch (error) {
      setMakingProblem(messageOf(error));
    }
  };

  // A chosen folder that is gone counts as none.
  const target = shelf?.folders.some((folder) => folder.id === chosen) ? chosen : "";

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setImporting(true);
    try {
      let book: Book | undefined;
      await change(async () => { book = await api.importBook(path, target || null); });
      if (book) onOpen(book);
    } catch (error) {
      setImportProblem(messageOf(error));
    } finally {
      setImporting(false);
    }
  };

  return (
    <>
      <div className="shelf-title">
        <h1>书架</h1>
        {shelf && <button ref={newFolder} type="button" disabled={busy} onClick={() => showMaking(true)}>新建文件夹</button>}
      </div>
      {making && <FolderForm label="新文件夹的名称" busy={busy} onSave={makeFolder} onCancel={() => showMaking(false)} />}
      {makingProblem && <p role="alert" className="problem">{makingProblem}</p>}
      {unread && (
        <div className="shelf-unread">
          <p role="alert" className="problem">{unread}</p>
          <button type="button" disabled={busy} onClick={() => void change(() => Promise.resolve())}>重新读取</button>
        </div>
      )}
      {shelf?.books.length === 0 && <p>还没有教材。在下面填一本 PDF 的路径，就可以开始读。</p>}
      {shelf && <Shelf root={list} shelf={shelf} busy={busy} onOpen={onOpen} api={api} change={change} />}
      <form className="import" onSubmit={(event) => void add(event)}>
        <label htmlFor="path">PDF 的完整路径</label>
        <div className="row">
          <input id="path" value={path} onChange={(event) => setPath(event.target.value)} placeholder="D:\教材\计算机组成原理.pdf" autoComplete="off" spellCheck={false} />
          {!!shelf?.folders.length && (
            <>
              <label htmlFor="import-folder">放进</label>
              <select id="import-folder" value={target} onChange={(event) => setChosen(event.target.value)}>
                <option value="">不放文件夹</option>
                {shelf.folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
              </select>
            </>
          )}
          <button type="submit" className="primary" disabled={busy || !path.trim()}>{importing ? "正在读取" : "导入"}</button>
        </div>
        <p className="hint">在资源管理器里选中文件，按 Ctrl+Shift+C 复制路径，再粘贴到这里。文件留在原处，不会被复制或上传。</p>
        {importProblem && <p role="alert" className="problem">{importProblem}</p>}
      </form>
    </>
  );
}
