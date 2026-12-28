import fs from "node:fs";
import path from "node:path";
import { onTestFinished } from "vitest";
import type { AdoptNote, SendNote, TakeNote } from "../../shared/contracts.ts";
import { Workspaces } from "../../server/adapters/workspace.ts";
import { openDb } from "../../server/db.ts";
import { WlError } from "../../server/errors.ts";
import { NoteFolderService } from "../../server/notes/folder-service.ts";
import { NotesService } from "../../server/notes/service.ts";
import { NoteLinks } from "../../server/notes/store.ts";
import { tempDir } from "./temp.ts";

/** Two books, their notes, and a notes folder that is already chosen. */
export async function withFolder({ chosen = true } = {}) {
  const home = tempDir();
  const data = path.join(home, "data");
  const vault = path.join(home, "我的 库");
  for (const folder of [data, vault]) fs.mkdirSync(folder);
  const file = path.join(data, "wl.db");
  const db = openDb(file);
  onTestFinished(() => db.close());
  for (const id of ["b", "b2"]) db.prepare("INSERT INTO books (id, title, path, sha256, page_count, kind, added_at) VALUES (?, '书', '/x.pdf', ?, 9, 'text', '2026')").run(id, id);
  const versions = path.join(data, "file-versions");
  const workspaces = new Workspaces(path.join(data, "workspaces"), versions);
  const library = { getBook: (id: string) => {
    if (id !== "b" && id !== "b2") throw new WlError("data", "book_missing", "找不到这本书。");
    return { id, title: "书", path: "", sha256: "", pageCount: 9, kind: "text" as const };
  } };
  const links = new NoteLinks(db);
  const notes = new NotesService({ library, workspaces, links });
  const folder = new NoteFolderService({ library, workspaces, links, dataDir: data });
  if (chosen) await folder.setFolder(vault);
  const put = (name: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(vault, name)), { recursive: true });
    fs.writeFileSync(path.join(vault, name), content);
  };
  const disk = (name: string) => fs.existsSync(path.join(vault, name)) ? fs.readFileSync(path.join(vault, name), "utf8") : null;
  const kept = () => fs.existsSync(versions) ? fs.readdirSync(versions).map((name) => fs.readFileSync(path.join(versions, name), "utf8")) : [];
  /** Writes a page as the learner does. Returns its version. */
  const page = (name: string, text: string, book = "b") => notes.save(book, name, { text, base: notes.list(book).find((known) => known.name === name)?.version ?? null }).version;
  /** What the page asks for, about the folder that is chosen now. */
  const now = () => links.folder() ?? "";
  const send = (book: string, name: string, sent: Omit<SendNote, "folder">) => folder.send(book, name, { folder: now(), ...sent });
  const adopt = (book: string, name: string, adopted: Omit<AdoptNote, "folder">) => folder.adopt(book, name, { folder: now(), ...adopted });
  const take = (book: string, taken: Omit<TakeNote, "folder">) => folder.take(book, { folder: now(), ...taken });
  return { send, adopt, take, home, data, vault, db, workspaces, library, links, notes, folder, put, disk, kept, page };
}
