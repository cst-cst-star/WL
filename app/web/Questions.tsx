import { useRef, useState, type KeyboardEvent } from "react";
import type { QuestionRow } from "../shared/contracts.ts";
import { treeOf, type QuestionNode } from "../shared/question-tree.ts";

const ABOUT_CHARS = 24;
/** In rem. Deep levels stand closer together, so that words still fit beside them. */
const INDENT = { levels: 8, step: 1.2, deepStep: 0.3 };

type Props = {
  title: string; rows: QuestionRow[] | null; problem: string | null; onRetry: () => void;
  /** The side question in the window. */ open: string | null; onMain: (messageId: string) => void; onSide: (threadId: string) => void;
};
type Line = { node: QuestionNode; level: number };

/** The questions of a section, each under the one it came from. Their words are never read as Markdown or HTML. */
export function Questions({ title, rows, problem, onRetry, open, onMain, onSide }: Props) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);

  const trouble = problem && <p role="alert" className="problem">{problem} <button type="button" onClick={onRetry}>重新读取</button></p>;
  if (!rows?.length) return <div className="questions">{trouble || <p className="hint">{rows ? "这一节还没有问过问题。" : "正在读取问题"}</p>}</div>;

  const lines = linesOf(treeOf(rows), folded);
  const at = Math.max(0, lines.findIndex(({ node }) => node.messageId === focused));   // the one Tab leads to
  const fold = (id: string, shut: boolean) => setFolded((now) => {
    const next = new Set(now);
    if (shut) next.add(id); else next.delete(id);
    return next;
  });
  const choose = ({ kind, messageId, threadId }: QuestionRow) => kind === "main" ? onMain(messageId) : onSide(threadId);
  const go = (index: number) => {
    const line = lines[index];
    if (!line) return;
    setFocused(line.node.messageId);
    list.current?.querySelectorAll<HTMLElement>("[role=treeitem]")[index]?.focus();
  };
  const onKey = (event: KeyboardEvent, { node }: Line, index: number) => {
    const shut = folded.has(node.messageId);
    const keys: { [key: string]: () => void } = {
      ArrowDown: () => go(index + 1), ArrowUp: () => go(index - 1), Home: () => go(0), End: () => go(lines.length - 1),
      ArrowRight: () => { if (node.children.length) { if (shut) fold(node.messageId, false); else go(index + 1); } },
      ArrowLeft: () => { if (node.children.length && !shut) fold(node.messageId, true); else go(lines.findIndex((line) => line.node.messageId === node.parent)); },
      Enter: () => choose(node), " ": () => choose(node),
    };
    const run = keys[event.key];
    if (!run) return;
    event.preventDefault();
    run();
  };

  return (
    <div className="questions">
      {trouble}
      <ul role="tree" aria-label={`${title}的问题`} ref={list}>
        {lines.map((line, index) => {
          const { node, level } = line;
          const shut = folded.has(node.messageId);
          return (
            <li key={node.messageId} role="treeitem" aria-level={level} aria-expanded={node.children.length ? !shut : undefined} tabIndex={index === at ? 0 : -1}
              title={fullWords(node)} style={{ paddingInlineStart: `${indentOf(level)}rem` }}
              onFocus={() => setFocused(node.messageId)} onKeyDown={(event) => onKey(event, line, index)} onClick={() => choose(node)}>
              <span className="fold" aria-hidden="true" onClick={(event) => {
                if (!node.children.length) return;
                event.stopPropagation();
                fold(node.messageId, !shut);
              }}>{node.children.length ? shut ? "▸" : "▾" : ""}</span>
              <QuestionWords row={node} />
              {node.kind === "side" && node.threadId === open && <span className="tag">正在看</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One question on one line, with what it was about and how far it is. */
export function QuestionWords({ row }: { row: QuestionRow }) {
  return <>
    {row.about && <span className="about">{aboutOf(row.about, ABOUT_CHARS)}</span>}
    <span className="words">{row.text}</span>
    {row.followUps > 0 && <span className="tag">追问 {row.followUps}</span>}
    {row.status !== "done" && <span className="tag">{row.status === "answering" ? "正在回答" : "没答完"}</span>}
  </>;
}

export const fullWords = ({ about, text }: QuestionRow): string => about ? `${aboutOf(about, Infinity)}\n${text}` : text;

function aboutOf(about: NonNullable<QuestionRow["about"]>, most: number): string {
  const all = [...("quote" in about ? about.quote : about.text).trim()];
  const words = all.length ? `「${all.slice(0, most).join("")}${all.length > most ? "…" : ""}」` : " 图";
  return "quote" in about ? words : `第 ${about.page} 页${words}`;
}

const indentOf = (level: number) => Math.min(level - 1, INDENT.levels) * INDENT.step + Math.max(0, level - 1 - INDENT.levels) * INDENT.deepStep;

const linesOf = (nodes: QuestionNode[], folded: ReadonlySet<string>, level = 1): Line[] =>
  nodes.flatMap((node) => [{ node, level }, ...(folded.has(node.messageId) ? [] : linesOf(node.children, folded, level + 1))]);
