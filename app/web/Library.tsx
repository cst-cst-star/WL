import { useEffect, useState, type FormEvent } from "react";
import type { Book } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";

export function Library({ api, onOpen }: { api: Api; onOpen: (book: Book) => void }) {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let shown = true;
    api.listBooks().then((found) => { if (shown) setBooks(found); }, (error: unknown) => { if (shown) setProblem(messageOf(error)); });
    return () => { shown = false; };
  }, [api]);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      onOpen(await api.importBook(path));
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="library">
      <h1>书架</h1>
      {books?.length === 0 && <p>还没有教材。在下面填一本 PDF 的路径，就可以开始读。</p>}
      {!!books?.length && (
        <ul className="books">
          {books.map((book) => (
            <li key={book.id}>
              <button type="button" onClick={() => onOpen(book)}>
                <strong>{book.title}</strong>
                <span>{book.pageCount} 页，{book.kind === "scanned" ? "扫描版" : "自带文字"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(event) => void add(event)}>
        <label htmlFor="path">PDF 的完整路径</label>
        <div className="row">
          <input id="path" value={path} onChange={(event) => setPath(event.target.value)} placeholder="D:\教材\计算机组成原理.pdf" autoComplete="off" spellCheck={false} />
          <button type="submit" className="primary" disabled={busy || !path.trim()}>{busy ? "正在读取" : "导入"}</button>
        </div>
        <p className="hint">在资源管理器里选中文件，按 Ctrl+Shift+C 复制路径，再粘贴到这里。文件留在原处，不会被复制或上传。</p>
        {problem && <p role="alert" className="problem">{problem}</p>}
      </form>
    </main>
  );
}
