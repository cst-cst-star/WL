import { isNote, notePage, samePage } from "../../shared/notes.ts";
import type { Workspace } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";

/** The pages of a book, each with the file it is in: the AI may write the ending as it likes. */
export const pagesIn = (space: Workspace) => space.list().filter(({ name }) => isNote(name)).map(({ name }) => ({ page: notePage(name), file: name }));

export function findFile(space: Workspace, page: string): string | undefined {
  const pages = pagesIn(space);
  return (pages.find((known) => known.page === page) ?? pages.find((known) => samePage(known.page, page)))?.file;
}

export function fileOf(space: Workspace, page: string): string {
  const found = findFile(space, page);
  if (!found) throw missing();
  return found;
}

export const missing = () => new WlError("data", "note_missing", "找不到这一页笔记，可能已经改名或删除。");
