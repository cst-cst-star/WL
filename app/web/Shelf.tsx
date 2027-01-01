import { useEffect, useState, type FormEvent, type RefObject } from "react";
import { z } from "zod";
import type { Book, Folder, Shelf as Shelved, ShelfBook } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";
import { recall, remember } from "./remember.ts";

type Props = {
  /** The list itself. It gets the focus when the button that had it is gone. */
  root: RefObject<HTMLDivElement | null>;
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

/** The `data-focus` of the button that opens an editor. */
const opener = (editing: Editing) => "folderId" in editing ? `${editing.kind}:${editing.folderId}` : `move:${editing.bookId}`;

/** Whether what an editor is about is still on the shelf. A move needs a folder to exist, as its button does. */
function stillThere(editing: Editing, { folders, books }: Shelved): boolean {
  if ("folderId" in editing) return folders.some((folder) => folder.id === editing.folderId);
  return (editing.kind !== "move" || folders.length > 0) && books.some((book) => book.id === editing.bookId);
}

/** The folders with their books, then the books outside every folder. */
export function Shelf({ root, shelf, busy, onOpen, api, change }: Props) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [folded, setFolded] = useState(recallFolded);
  const [problem, setProblem] = useState<string | null>(null);

  const [returnTo, setReturnTo] = useState<{ to: string } | null>(null);
  const [wasBusy, setWasBusy] = useState(busy);

  // Adjusted while rendering: a failure is forgotten when any later change starts, one made outside this list too.
  if (busy !== wasBusy) {
    setWasBusy(busy);
    if (busy) setProblem(null);
  }
  if (editing && !stillThere(editing, shelf)) setEditing(null);

  // After the editor has closed: to the button that opened it, or to the list when that button is gone.
  // Not when the learner has left the list meanwhile.
  useEffect(() => {
    const at = document.activeElement;
    if (!returnTo || (at !== document.body && !root.current?.contains(at))) return;
    (root.current?.querySelector<HTMLElement>(`[data-focus="${returnTo.to}"]`) ?? root.current)?.focus();
  }, [returnTo, root]);

  const edit = (next: Editing | null) => {
    setEditing(next);
    setProblem(null);
  };
  const close = (closed: Editing) => {
    setReturnTo({ to: opener(closed) });
    edit(null);
  };
  /** Makes the change the open editor asks for; false when it was refused. */
  const run = async (work: () => Promise<unknown>) => {
    try {
      await change(work);
      if (editing) close(editing);
      return true;
    } catch (error) {
      setProblem(messageOf(error));
      return false;
    }
  };
  const makeFolderFor = async (book: ShelfBook, name: string) => {
    let made = false;
    const moved = await run(async () => {
      const folder = await api.addFolder(name);
      made = true;
      await api.moveBook(book.id, folder.id, book.folderId);
    });
    // The folder is there, so the same name would be refused: offer it in the move menu instead.
    if (!moved && made) {
      setEditing({ kind: "move", bookId: book.id });
      setReturnTo({ to: `move:${book.id}` });
    }
  };
  const toggle = (id: string) => {
    const next = folded.includes(id) ? folded.filter((other) => other !== id) : [...folded, id];
    setFolded(next);
    remember(FOLDED, JSON.stringify(next));
  };

  const booksIn = (folderId: string | null) => shelf.books.filter((book) => book.folderId === folderId);

  const moveMenu = (book: ShelfBook) => {
    const moveTo = (folderId: string | null) => void run(() => api.moveBook(book.id, folderId, book.folderId));
    return (
      <div className="move-menu" role="group" aria-label={`把 ${book.title} 移到`}>
        {shelf.folders.filter((folder) => folder.id !== book.folderId).map((folder) => (
          <button key={folder.id} type="button" disabled={busy} onClick={() => moveTo(folder.id)}>{folder.name}</button>
        ))}
        {book.folderId !== null && <button type="button" disabled={busy} onClick={() => moveTo(null)}>不放文件夹</button>}
        <button type="button" disabled={busy} onClick={() => edit({ kind: "newFolderFor", bookId: book.id })}>新建文件夹</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => close({ kind: "move", bookId: book.id })}>取消</button>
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
              {shelf.folders.length > 0 && (
                <button type="button" className="quiet" aria-label={`移动 ${book.title}`} aria-expanded={here !== null} disabled={busy}
                  data-focus={`move:${book.id}`} onClick={() => edit(here ? null : { kind: "move", bookId: book.id })}>移到…</button>
              )}
            </div>
            {here === "move" && moveMenu(book)}
            {here === "newFolderFor" && (
              <FolderForm label="新文件夹的名称" busy={busy} onCancel={() => close({ kind: "newFolderFor", bookId: book.id })}
                onSave={(name) => makeFolderFor(book, name)} />
            )}
          </li>
        );
      })}
    </ul>
  );

  const folderHead = (folder: Folder, books: ShelfBook[]) => {
    const count = books.length;
    const here = editing && "folderId" in editing && editing.folderId === folder.id ? editing.kind : null;
    if (here === "rename") {
      return <FolderForm key="rename" label={`把“${folder.name}”改名为`} initial={folder.name} busy={busy} onCancel={() => close({ kind: "rename", folderId: folder.id })}
        onSave={async (name) => { await run(() => api.renameFolder(folder.id, name, folder.name)); }} />;
    }
    if (here === "remove") {
      return (
        // Keyed apart from the title row, so that a focused button never turns into another one.
        <div key="remove" className="folder-remove" role="group" aria-labelledby={`remove-${folder.id}`}>
          <p id={`remove-${folder.id}`}>删除“{folder.name}”？{count > 0 && `里面的 ${count} 本书会回到外面。`}</p>
          <button type="button" className="danger" disabled={busy} onClick={() => void run(() => api.removeFolder(folder.id, { name: folder.name, bookIds: books.map((book) => book.id) }))}>删除</button>
          <button type="button" autoFocus disabled={busy} onClick={() => close({ kind: "remove", folderId: folder.id })}>取消</button>
        </div>
      );
    }
    return (
      <div key="head" className="folder-head">
        <button type="button" className="folder-title" aria-expanded={!folded.includes(folder.id)} onClick={() => toggle(folder.id)}>
          <strong>{folder.name}</strong> <span>{count} 本</span>
        </button>
        <button type="button" className="quiet" aria-label={`改名 ${folder.name}`} disabled={busy} data-focus={`rename:${folder.id}`} onClick={() => edit({ kind: "rename", folderId: folder.id })}>改名</button>
        <button type="button" className="quiet" aria-label={`删除 ${folder.name}`} disabled={busy} data-focus={`remove:${folder.id}`} onClick={() => edit({ kind: "remove", folderId: folder.id })}>删除</button>
      </div>
    );
  };

  const loose = booksIn(null);
  return (
    <div className="shelf" ref={root} tabIndex={-1}>
      {problem && <p role="alert" className="problem">{problem}</p>}
      {shelf.folders.map((folder) => {
        const books = booksIn(folder.id);
        return (
          <section key={folder.id} className="shelf-folder" aria-label={folder.name}>
            {folderHead(folder, books)}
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
    <form className="shelf-form" onSubmit={submit}>
      <label>{label}<input value={name} autoFocus autoComplete="off" onChange={(event) => setName(event.target.value)} /></label>
      <button type="submit" className="primary" disabled={busy}>保存</button>
      <button type="button" disabled={busy} onClick={onCancel}>取消</button>
    </form>
  );
}
