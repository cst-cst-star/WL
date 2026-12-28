import { useContext, useState } from "react";
import type { Step } from "../../shared/contracts.ts";
import { ApiFailure, messageOf } from "../api.ts";
import { changesOf, NoteActionsContext, stateOf, type Changed, type NoteActions } from "./changes.ts";

/** The pages of notes an answer has changed. `writing`: it may go on to change them. */
export function NoteChanges({ steps, writing }: { steps: Step[]; writing: boolean }) {
  const actions = useContext(NoteActionsContext);
  const changes = changesOf(steps);
  if (!changes.length) return null;
  return <ul className="steps" aria-label="改动的笔记">{changes.map((change) => <Row key={`${change.page}:${change.after}`} change={change} writing={writing} actions={actions} />)}</ul>;
}

function Row({ change, writing, actions }: { change: Changed; writing: boolean; actions: NoteActions | null }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const state = actions?.pages && stateOf(change, actions.pages);
  const attempt = async (work: NoteActions["undo"] | undefined) => {
    setBusy(true);
    setProblem(null);
    try {
      await work?.(change);
    } catch (error) {
      if (!(error instanceof ApiFailure && error.code === "note_changed")) setProblem(messageOf(error));   // that one shows in the state
    }
    setBusy(false);
  };
  return (
    <li>
      {change.before === null ? "新建了笔记" : "改了笔记"} {change.page}
      {actions && <button type="button" className="quiet" onClick={() => actions.show(change, "difference")}>看改动</button>}
      {!writing && state === "undoable" && <button type="button" className="quiet" disabled={busy} onClick={() => void attempt(actions?.undo)}>撤销</button>}
      {state === "undone" && <span>已撤销</span>}
      {!writing && state === "undone" && <button type="button" className="quiet" disabled={busy} onClick={() => void attempt(actions?.redo)}>取消撤销</button>}
      {!writing && state === "changed_since" && <span>之后又改过，不能直接撤销</span>}
      {!writing && state === "changed_since" && change.before !== null && <button type="button" className="quiet" onClick={() => actions?.show(change, "before")}>看改之前的内容</button>}
      {problem && <span role="alert" className="problem">{problem}</span>}
    </li>
  );
}
