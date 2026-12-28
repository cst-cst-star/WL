import type { AdoptNote, FolderFile, FolderFound, FolderView, LinkState, SendNote, TakeNote, TakenNote } from "../../shared/contracts.ts";
import { isNote, noteFile, notePage, samePage } from "../../shared/notes.ts";
import { NoteFolder } from "../adapters/note-folder.ts";
import { isSafeName, type Workspace, type Workspaces } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";
import type { LibraryStore } from "../library/store.ts";
import type { Link, NoteLinks } from "./store.ts";

type Deps = { library: Pick<LibraryStore, "getBook">; workspaces: Pick<Workspaces, "of">; links: NoteLinks; dataDir: string };

const MAX_PAGE_NAME = 120;

/**
 * Takes pages to the learner's notes folder and back, only when they ask for it. Whatever is replaced on either side is
 * something they have seen or WL has written itself, and is kept first.
 */
export class NoteFolderService {
  readonly #deps: Deps;

  constructor(deps: Deps) { this.#deps = deps; }

  setFolder(folder: string | null): void {
    this.#deps.links.setFolder(folder === null ? null : NoteFolder.check(folder, this.#deps.dataDir));
  }

  view(bookId: string): FolderView {
    const space = this.#space(bookId);
    const folder = this.#deps.links.folder();
    const links = this.#linksOf(bookId, space);
    const view = { folder, problem: null, links: [], lastFolder: links[0]?.path.split("/").slice(0, -1).join("/") ?? "" };
    if (folder === null) return view;
    const there = new NoteFolder(folder);
    try {
      return { ...view, links: links.map((link) => ({ page: link.page, path: link.path, state: stateOf(link, space.versionOf(noteFile(link.page)), versionThere(there, link.path)) })) };
    } catch (error) {
      if (error instanceof WlError && error.category === "resource") return { ...view, problem: error.message };
      throw error;
    }
  }

  find(words: string): FolderFound { return this.#folder().find(words); }

  /** Null when there is no such file. */
  there(path: string): FolderFile | null { return this.#folder().read(path); }

  async send(bookId: string, page: string, { path, base, seen }: SendNote): Promise<void> {
    const folder = this.#folder();
    const space = this.#space(bookId);
    const now = this.#current(space, page, base);
    const place = folder.place(path);
    const link = this.#free(bookId, space, page, place);
    const there = folder.versionOf(place);
    if (there !== now.version) {
      const expected = seen !== undefined ? seen : link && samePage(link.path, place) ? link.version : null;
      if (there !== expected) throw changedThere(place);
      if (there !== null) this.#keep(folder, space, place, there);
      await folder.replace(place, now.text, there);
    }
    // The page may have been renamed or removed while the file was held by another program.
    if (space.versionOf(noteFile(page)) !== null) this.#deps.links.set(bookId, { page, path: place, version: now.version });
  }

  /** Replaces the page by what the file says. */
  adopt(bookId: string, page: string, { path, base, seen }: AdoptNote): void {
    const file = this.there(path);
    if (file?.version !== seen) throw changedThere(path);
    const space = this.#space(bookId);
    this.#current(space, page, base);
    this.#free(bookId, space, page, file.path);
    if (!space.freeze(noteFile(page))) throw missing();
    space.save(noteFile(page), file.text);
    this.#deps.links.set(bookId, { page, path: file.path, version: file.version });
  }

  /** Copies a file into a page of its own, or finds the page it became before. */
  take(bookId: string, { path }: TakeNote): TakenNote {
    const space = this.#space(bookId);
    const file = this.there(path);
    const known = this.#linksOf(bookId, space).find((link) => samePage(link.path, file?.path ?? path));
    if (known) return { page: known.page, already: true };
    if (!file) throw new WlError("data", "folder_file_missing", "笔记文件夹里没有这个文件了，请重新搜索。");
    const page = freeName(space, file.path);
    space.save(noteFile(page), file.text);
    this.#deps.links.set(bookId, { page, path: file.path, version: file.version });
    return { page, already: false };
  }

  #keep(folder: NoteFolder, space: Workspace, place: string, version: string): void {
    const old = folder.read(place);   // fails for what could not be kept: too large, or no text
    if (old?.version !== version) throw changedThere(place);
    space.keep(old.text);
  }

  /** The link of the page, once it is sure that no other page of the book has the file. */
  #free(bookId: string, space: Workspace, page: string, place: string): Link | undefined {
    const links = this.#linksOf(bookId, space);
    const other = links.find((link) => link.page !== page && samePage(link.path, place));
    if (other) throw new WlError("logic", "folder_file_taken", `“${other.page}”这一页已经在用 ${place} 了，请换个位置。`);
    return links.find((link) => link.page === page);
  }

  #current(space: Workspace, page: string, base: string): { version: string; text: string } {
    const now = space.current(noteFile(page));
    if (!now) throw missing();
    if (now.version !== base) throw new WlError("logic", "note_changed", "这一页刚被改过，请看过再写。");
    return now;
  }

  /** Links of pages that are still there. */
  #linksOf(bookId: string, space: Workspace): Link[] {
    const pages = new Set(pagesIn(space));
    return this.#deps.links.of(bookId).filter((link) => pages.has(link.page));
  }

  #folder(): NoteFolder {
    const folder = this.#deps.links.folder();
    if (folder === null) throw new WlError("logic", "note_folder_unset", "还没有设笔记文件夹。");
    return new NoteFolder(folder);
  }

  #space(bookId: string): Workspace { return this.#deps.workspaces.of(this.#deps.library.getBook(bookId).id); }
}

function stateOf({ version }: Link, here: string | null, there: string | null): LinkState {
  if (there === null) return "gone";
  if (here === there) return "same";
  if (here === version) return "newer_there";
  return there === version ? "newer_here" : "both_changed";
}

/** A place that has become a link, or no longer can be used, holds no file for WL. */
function versionThere(folder: NoteFolder, path: string): string | null {
  try {
    return folder.versionOf(path);
  } catch (error) {
    if (error instanceof WlError && error.code === "outside_note_folder") return null;
    throw error;
  }
}

const pagesIn = (space: Workspace) => space.list().filter(({ name }) => isNote(name)).map(({ name }) => notePage(name));

/** The name of the file, with a number when a page has it already. */
function freeName(space: Workspace, path: string): string {
  const name = [...(path.split("/").at(-1) ?? "").replace(/\.md$/i, "")].slice(0, MAX_PAGE_NAME).join("").replace(/[. ]+$/, "");
  const start = isSafeName(noteFile(name)) && name ? name : "笔记";
  const pages = pagesIn(space);
  let page = start;
  for (let n = 2; pages.some((known) => samePage(known, page)); n++) page = `${start} ${n}`;
  return page;
}

const missing = () => new WlError("data", "note_missing", "找不到这一页笔记，可能已经改名或删除。");
const changedThere = (place: string) => new WlError("logic", "folder_file_changed", `笔记文件夹里的 ${place} 和 WL 记得的不一样。`);
