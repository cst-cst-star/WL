import type { AdoptNote, FolderFile, FolderFound, FolderView, LinkState, SendNote, TakeNote, TakenNote } from "../../shared/contracts.ts";
import { noteFile, notePage, samePage } from "../../shared/notes.ts";
import { NoteFolders, type NoteFolder } from "../adapters/note-folder.ts";
import { isSafeName, type Workspace, type Workspaces } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";
import type { LibraryStore } from "../library/store.ts";
import { fileOf, missing, pagesIn } from "./pages.ts";
import type { Link, NoteLinks } from "./store.ts";

type Deps = { library: Pick<LibraryStore, "getBook">; workspaces: Pick<Workspaces, "of">; links: NoteLinks; dataDir: string };

const MAX_PAGE_NAME = 120;

/**
 * Takes pages to the learner's notes folder and back, only when they ask for it. Whatever is replaced on either side is
 * something they have seen or WL has written itself, and is kept first.
 */
export class NoteFolderService {
  readonly #deps: Deps;
  readonly #folders: NoteFolders;
  /** Counted, because checking a folder takes time and only the last choice is meant. */
  #choices = 0;

  constructor(deps: Deps) {
    this.#deps = deps;
    this.#folders = new NoteFolders(deps.dataDir);
  }

  async setFolder(folder: string | null): Promise<void> {
    const choice = ++this.#choices;
    const checked = folder === null ? null : await this.#folders.check(folder);
    if (choice === this.#choices) this.#deps.links.setFolder(checked);
  }

  async view(bookId: string): Promise<FolderView> {
    const space = this.#space(bookId);
    const folder = this.#deps.links.folder();
    const last = this.#linksOf(bookId, space)[0];
    const view = { folder, problem: null, links: [], lastFolder: last?.path.split("/").slice(0, -1).join("/") ?? "" };
    if (folder === null) return view;
    try {
      const there = await this.#folder();
      return { ...view, links: this.#linksOf(bookId, space).map(({ file, ...link }) => ({ page: link.page, path: link.path, state: stateOf(link, space.versionOf(file), versionThere(there, link.path)) })) };
    } catch (error) {
      if (error instanceof WlError) return { ...view, problem: error.message };
      throw error;
    }
  }

  async find(words: string): Promise<FolderFound> { return (await this.#folder()).find(words); }

  /** Null when there is no such file. */
  async there(path: string): Promise<FolderFile | null> { return (await this.#folder()).read(path); }

  async send(bookId: string, name: string, { path, base, seen }: SendNote): Promise<void> {
    const folder = await this.#folder();
    const space = this.#space(bookId);
    const { page, text, version } = this.#current(space, name, base);
    const { links } = this.#deps;
    const place = folder.place(path);
    const link = this.#free(bookId, space, page, place);
    const there = folder.versionOf(place);
    if (there === version) return links.set(bookId, { page, path: place, version });
    const expected = seen !== undefined ? seen : link && samePage(link.path, place) ? link.version : null;
    if (there !== expected) throw changedThere(place);
    if (there !== null) this.#keep(folder, space, place, there);
    await links.hold(bookId, page, place, async () => {
      await folder.replace(place, text, there);
      links.set(bookId, { page, path: place, version });
    });
  }

  /** Replaces the page by what the file says. */
  async adopt(bookId: string, name: string, { path, base, seen }: AdoptNote): Promise<void> {
    const there = await this.there(path);
    if (there?.version !== seen) throw changedThere(path);
    const space = this.#space(bookId);
    const { page, file } = this.#current(space, name, base);
    this.#free(bookId, space, page, there.path);
    if (!space.freeze(file)) throw missing();
    space.save(file, there.text);
    this.#deps.links.set(bookId, { page, path: there.path, version: there.version });
  }

  /** Copies a file into a page of its own, or finds the page it became before. */
  async take(bookId: string, { path }: TakeNote): Promise<TakenNote> {
    const file = await this.there(path);
    const space = this.#space(bookId);
    const known = this.#linksOf(bookId, space).find((link) => samePage(link.path, file?.path ?? path));
    if (known) return { page: known.page, already: true };
    if (!file) throw new WlError("data", "folder_file_missing", "笔记文件夹里没有这个文件了，请重新搜索。");
    this.#deps.links.mustBeFree(bookId, null, file.path);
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
    this.#deps.links.mustBeFree(bookId, page, place);
    const links = this.#linksOf(bookId, space);
    const other = links.find((link) => link.page !== page && samePage(link.path, place));
    if (other) throw new WlError("logic", "folder_file_taken", `“${other.page}”这一页已经在用 ${place} 了，请换个位置。`);
    return links.find((link) => link.page === page);
  }

  /** The page as it is written in WL, which must still be what the learner sees. */
  #current(space: Workspace, name: string, base: string): { page: string; file: string; version: string; text: string } {
    const file = fileOf(space, name);
    const now = space.current(file);
    if (!now) throw missing();
    if (now.version !== base) throw new WlError("logic", "note_changed", "这一页刚被改过，请看过再写。");
    return { page: notePage(file), file, version: now.version, text: now.text };
  }

  /** Links of pages that are still there, with the file of each. */
  #linksOf(bookId: string, space: Workspace): (Link & { file: string })[] {
    const files = new Map(pagesIn(space).map(({ page, file }) => [page, file]));
    return this.#deps.links.of(bookId).flatMap((link) => {
      const file = files.get(link.page);
      return file === undefined ? [] : [{ ...link, file }];
    });
  }

  /** Checked every time: what lies at the place of the folder can change. */
  async #folder(): Promise<NoteFolder> {
    const folder = this.#deps.links.folder();
    if (folder === null) throw new WlError("logic", "note_folder_unset", "还没有设笔记文件夹。");
    return this.#folders.open(folder);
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

/** The name of the file, with a number when a page has it already. */
function freeName(space: Workspace, path: string): string {
  const name = [...(path.split("/").at(-1) ?? "").replace(/\.md$/i, "")].slice(0, MAX_PAGE_NAME).join("").replace(/[. ]+$/, "");
  const start = isSafeName(noteFile(name)) && name ? name : "笔记";
  const pages = pagesIn(space);
  let page = start;
  for (let n = 2; pages.some((known) => samePage(known.page, page)); n++) page = `${start} ${n}`;
  return page;
}

const changedThere = (place: string) => new WlError("logic", "folder_file_changed", `笔记文件夹里的 ${place} 和 WL 记得的不一样。`);
