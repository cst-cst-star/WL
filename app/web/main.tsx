import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Book } from "../shared/contracts.ts";
import { api } from "./api.ts";
import { Drafts } from "./drafts.ts";
import { Library } from "./Library.tsx";
import { Settings } from "./Settings.tsx";
import { Workspace } from "./Workspace.tsx";
import "./style.css";

const bookInAddress = () => /^#\/book\/([\w-]+)$/.exec(location.hash)?.[1] ?? null;

function App() {
  const [bookId, setBookId] = useState(bookInAddress);
  const [book, setBook] = useState<Book | null>(null);
  const [drafts] = useState(() => new Drafts());

  useEffect(() => {
    const follow = () => setBookId(bookInAddress());
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  useEffect(() => {
    if (!bookId || book?.id === bookId) return;
    const leave = () => { location.hash = ""; };
    api.listBooks().then((books) => {
      const found = books.find((b) => b.id === bookId);
      if (found) setBook(found);
      else leave();
    }, leave);
  }, [bookId, book]);

  if (!bookId) {
    return (
      <main className="library">
        <Library api={api} onOpen={(opened) => { setBook(opened); location.hash = `#/book/${opened.id}`; }} />
        <Settings api={api} />
      </main>
    );
  }
  if (book?.id !== bookId) return null;
  return <Workspace key={book.id} api={api} book={book} drafts={drafts} onLeave={() => { location.hash = ""; }} />;
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
createRoot(root).render(<StrictMode><App /></StrictMode>);
