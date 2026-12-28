import { createContext } from "react";
import type { NoteInfo, Step } from "../../shared/contracts.ts";
import { notePage, samePage } from "../../shared/notes.ts";

/** What one answer did to a page. `before` is null when it made the page. */
export type Changed = { page: string; before: string | null; after: string };

/** The changes of an answer. Those that follow each other are one; when the learner has changed the page in between, they stay apart. */
export function changesOf(steps: Step[]): Changed[] {
  const found: Changed[] = [];
  for (const step of steps) {
    if (step.kind !== "write" || step.failed || !step.change) continue;
    const page = notePage(step.name);
    const last = found.findLast((change) => samePage(change.page, page));
    if (last && last.after === step.change.before) last.after = step.change.after;
    else found.push({ page, ...step.change });
  }
  return found.filter(({ before, after }) => before !== after);
}

export function stateOf({ page, before, after }: Changed, now: NoteInfo[]): "undoable" | "undone" | "changed_since" {
  const version = now.find(({ name }) => samePage(name, page))?.version ?? null;
  return version === after ? "undoable" : version === before ? "undone" : "changed_since";
}

/** A change that is looked at: what it did, or the page as it was before. */
export type Shown = { change: Changed; what: "difference" | "before" };
export const sameShown = (a: Shown | null, b: Shown | null): boolean =>
  a?.what === b?.what && a?.change.page === b?.change.page && a?.change.before === b?.change.before && a?.change.after === b?.change.after;

/** What an answer can do with the notes beside it. `pages` is null until they are known. */
export type NoteActions = {
  pages: NoteInfo[] | null;
  /** The change in view beside the conversation, if any. */
  shown: Shown | null;
  /** Shows a change, or with null puts it away. */
  show: (shown: Shown | null) => void;
  /** Takes a change back, or puts it back again. Both fail with the reason. */
  undo: (change: Changed) => Promise<void>;
  redo: (change: Changed) => Promise<void>;
};
/** Passed by context: every answer needs it, and nothing between it and the workspace does. */
export const NoteActionsContext = createContext<NoteActions | null>(null);
