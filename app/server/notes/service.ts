import { filesIn } from "../../shared/files.ts";
import type { Note, NoteChange, NoteInfo, SaveNote } from "../../shared/contracts.ts";
import { noteFile, notePage, samePage } from "../../shared/notes.ts";
import { isSafeName, type Workspace, type Workspaces } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";
import type { LibraryStore } from "../library/store.ts";
import { fileOf, findFile, missing, pagesIn } from "./pages.ts";
import type { NoteLinks } from "./store.ts";

type Deps = { library: Pick<LibraryStore, "getBook">; workspaces: Pick<Workspaces, "of" | "version">; links: Pick<NoteLinks, "rename" | "remove"> };

/**
 * The learner's side of the notes. The AI changes the same files through its own tools, so every change here names the
 * version it was made from. Checking and writing happen in one go: nothing else can run in between.
 */
export class NotesService {
  readonly #deps: Deps;

  constructor(deps: Deps) { this.#deps = deps; }

  list(bookId: string): NoteInfo[] {
    const space = this.#space(bookId);
    return pagesIn(space).flatMap(({ page, file }) => {
      const version = space.versionOf(file);
      return version ? [{ name: page, version }] : [];
    });
  }

  read(bookId: string, page: string): Note {
    const space = this.#space(bookId);
    return this.#note(space, fileOf(space, page));
  }

  save(bookId: string, page: string, { text, base }: SaveNote): Note {
    const space = this.#space(bookId);
    if (base === null) {
      return this.#note(space, this.#create(bookId, space, page, text));
    }
    const file = findFile(space, page);
    // Read whole, so that a file which could not be kept is never replaced.
    if (!file || space.current(file)?.version !== base) {
      space.keep(text);   // whichever text the learner chooses, the other one is not lost
      if (file) space.freeze(file);
      throw changed();
    }
    space.save(file, text);
    return this.#note(space, file);
  }

  rename(bookId: string, page: string, to: string): NoteInfo {
    const space = this.#space(bookId);
    const from = fileOf(space, page);
    const file = freeFile(space, to, from);
    this.#deps.links.rename(bookId, notePage(from), to, () => {
      space.rename(from, file);
      return () => { space.rename(file, from); };
    });
    const version = space.versionOf(file);
    if (!version) throw missing();
    return { name: to, version };
  }

  remove(bookId: string, page: string): void {
    const space = this.#space(bookId);
    const file = fileOf(space, page);
    space.current(file);   // fails for a file that is too large to be kept
    if (!space.freeze(file)) throw missing();
    this.#remove(bookId, space, file);
  }

  /** Takes back a change of the AI, but only while the page is still as the change left it. */
  undo(bookId: string, page: string, { before, after }: NoteChange): void {
    const space = this.#space(bookId);
    const file = fileOf(space, page);
    if (space.current(file)?.version !== after) throw changed();
    space.freeze(file);   // so that it can be put back
    if (before === null) return this.#remove(bookId, space, file);
    space.save(file, this.#kept(before));
  }

  /** Puts back a change that was taken back, but only while the page is still as it was before the change. */
  redo(bookId: string, page: string, { before, after }: NoteChange): void {
    const space = this.#space(bookId);
    const file = findFile(space, page);
    if ((file ? space.current(file)?.version ?? null : null) !== before) throw changed();
    if (file) space.save(file, this.#kept(after));
    else this.#create(bookId, space, page, this.#kept(after));
  }

  /** What the page became in the notes folder stays; only WL forgets where it is. */
  #remove(bookId: string, space: Workspace, file: string): void {
    const text = space.current(file)?.text;
    this.#deps.links.remove(bookId, notePage(file), () => {
      space.remove(file);
      return () => { if (text !== undefined) space.save(file, text); };
    });
  }

  /** A new page has no link, even if one of its name was lost without WL's doing. */
  #create(bookId: string, space: Workspace, page: string, text: string): string {
    const file = freeFile(space, page);
    this.#deps.links.remove(bookId, page, () => {
      space.save(file, text);
      return () => { space.remove(file); };
    });
    return file;
  }

  /** The text of a version, with its BOM. */
  #kept(version: string): string {
    const content = this.#deps.workspaces.version(version);
    if (!content) throw new WlError("data", "not_found", "找不到这一页那时的内容。");
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);
  }

  #space(bookId: string): Workspace { return this.#deps.workspaces.of(this.#deps.library.getBook(bookId).id); }

  #note(space: Workspace, file: string): Note {
    const now = space.current(file);
    if (!now) throw missing();
    return { name: notePage(file), version: now.version, text: now.text, files: filesIn(now.text).flatMap((name) => space.freeze(name) ?? []) };
  }
}

/** The file for a new name. Folders are written with "/" alone, so that a page has one name. */
function freeFile(space: Workspace, page: string, mine?: string): string {
  const file = noteFile(page);
  if (page.includes("\\") || !isSafeName(page) || !isSafeName(file)) {
    throw new WlError("data", "bad_note_name", "这个页名不能用。不要超过 140 个字，不要用 < > : \" | ? * \\，也不要以点或空格结尾。");
  }
  if (pagesIn(space).some((known) => known.file !== mine && samePage(known.page, page))) {
    throw new WlError("logic", "note_exists", `已经有一页叫“${page}”了，请换个名字。`);
  }
  return file;
}

const changed = () => new WlError("logic", "note_changed", "这一页刚被改过。");
