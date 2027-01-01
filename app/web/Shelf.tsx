import { useState, type FormEvent } from "react";
import { z } from "zod";
import type { Book, Folder, Shelf as Shelved, ShelfBook } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";
import { recall, remember } from "./remember.ts";

type Props = {
  shelf: Shelved; busy: boolean; onOpen: (book: Book) => void;
  api: Pick<Api, "addFolder" | "renameFolder" | "removeFolder" | "moveBook">;
  /** Runs one change at a time and reads the shelf again, also after a failure; rejects with the reason. */
  change: (work: () => Promise<unknown>) => Promise<void>;
};
/** The one thing being organised. `newFolderFor` is a new folder that a book goes into. */
type Editing =
  | { kind: "rename" | "remove"; folderId: string }
  | { kind: "move" | "newFolderFor"; bookId: string };

const FOLDED = "folded-folders";
const Folded = z.array(z.string());

function recallFolded(): string[] {
  try {
    return Folded.parse(JSON.parse(recall(FOLDED) ?? "[]"));
  } catch {
    return [];   // what this browser kept is broken: show everything
  }
}

/** The folders with their books, then the books outside every folder. */
export function Shelf({ shelf, busy, onOpen, api, change }: Props) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [folded, setFolded] = useState(recallFolded);
  const [problem, setProblem] = useState<string | null>(null);

  const edit = (next: Editing | null) => {
    setEditing(next);
    setProblem(null);
  };
  const run = async (work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await change(work);
      setEditing(null);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const toggle = (id: string) => {
    const next = folded.includes(id) ? folded.filter((other) => other !== id) : [...folded, id];
    setFolded(next);
    remember(FOLDED, JSON.stringify(next));
  };

  const booksIn = (folderId: string | null) => shelf.books.filter((book) => book.folderId === folderId);

  const moveMenu = (book: ShelfBook) => {
    const moveTo = (folderId: string | null) => void run(() => api.moveBook(book.id, folderId));
    return (
      <div className="move-menu" role="group" aria-label={`把 ${book.title} 移到`}>
        {shelf.folders.filter((folder) => folder.id !== book.folderId).map((folder) => (
          <button key={folder.id} type="button" disabled={busy} onClick={() => moveTo(folder.id)}>{folder.name}</button>
        ))}
        {book.folderId !== null && <button type="button" disabled={busy} onClick={() => moveTo(null)}>不放文件夹</button>}
        <button type="button" disabled={busy} onClick={() => edit({ kind: "newFolderFor", bookId: book.id })}>新建文件夹</button>
        <button type="button" className="quiet" onClick={() => edit(null)}>取消</button>
      </div>
    );
  };

  const bookList = (books: ShelfBook[]) => (
    <ul className="books">
      {books.map((book) => {
        const here = editing && "bookId" in editing && editing.bookId === book.id ? editing.kind : null;
        return (
          <li key={book.id}>
            <div className="book">
              <button type="button" className="book-open" onClick={() => onOpen(book)}>
                <strong>{book.title}</strong>
                <span>{book.pageCount} 页，{book.kind === "scanned" ? "扫描版" : "自带文字"}</span>
              </button>
              <button type="button" className="quiet" aria-label={`移动 ${book.title}`} aria-expanded={here !== null} disabled={busy}
                onClick={() => edit(here ? null : { kind: "move", bookId: book.id })}>移到…</button>
            </div>
            {here === "move" && moveMenu(book)}
            {here === "newFolderFor" && (
              <FolderForm label="新文件夹的名称" busy={busy} onCancel={() => edit(null)}
                onSave={(name) => run(async () => api.moveBook(book.id, (await api.addFolder(name)).id))} />
            )}
          </li>
        );
      })}
    </ul>
  );

  const folderHead = (folder: Folder, count: number) => {
    const here = editing && "folderId" in editing && editing.folderId === folder.id ? editing.kind : null;
    if (here === "rename") {
      return <FolderForm label="新名称" initial={folder.name} busy={busy} onCancel={() => edit(null)}
        onSave={(name) => run(() => api.renameFolder(folder.id, name))} />;
    }
    if (here === "remove") {
      return (
        <div className="folder-remove">
          <p>删除“{folder.name}”？{count > 0 && `里面的 ${count} 本书会回到外面。`}</p>
          <button type="button" className="danger" disabled={busy} onClick={() => void run(() => api.removeFolder(folder.id))}>删除</button>
          <button type="button" onClick={() => edit(null)}>取消</button>
        </div>
      );
    }
    return (
      <div className="folder-head">
        <button type="button" className="folder-title" aria-expanded={!folded.includes(folder.id)} onClick={() => toggle(folder.id)}>
          <strong>{folder.name}</strong> <span>{count} 本</span>
        </button>
        <button type="button" className="quiet" aria-label={`改名 ${folder.name}`} disabled={busy} onClick={() => edit({ kind: "rename", folderId: folder.id })}>改名</button>
        <button type="button" className="quiet" aria-label={`删除 ${folder.name}`} disabled={busy} onClick={() => edit({ kind: "remove", folderId: folder.id })}>删除</button>
      </div>
    );
  };

  const loose = booksIn(null);
  return (
    <div className="shelf">
      {problem && <p role="alert" className="problem">{problem}</p>}
      {shelf.folders.map((folder) => {
        const books = booksIn(folder.id);
        return (
          <section key={folder.id} className="folder" aria-label={folder.name}>
            {folderHead(folder, books.length)}
            {!folded.includes(folder.id) && (books.length ? bookList(books) : <p className="hint">还没有书。点书旁边的“移到…”放进来。</p>)}
          </section>
        );
      })}
      {loose.length > 0 && bookList(loose)}
    </div>
  );
}

/** Asks for the name of a folder. A form, not a key handler: Enter also confirms a word in a Chinese input method. */
export function FolderForm({ label, initial = "", busy, onSave, onCancel }: {
  label: string; initial?: string; busy: boolean; onSave: (name: string) => Promise<void>; onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void onSave(name);
  };
  return (
    <form className="folder-form" onSubmit={submit}>
      <label>{label}<input value={name} autoFocus autoComplete="off" onChange={(event) => setName(event.target.value)} /></label>
      <button type="submit" className="primary" disabled={busy}>保存</button>
      <button type="button" onClick={onCancel}>取消</button>
    </form>
  );
}
