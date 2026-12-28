import type { QuestionRow } from "./contracts.ts";

/** `parent` is the `messageId` of the question whose answer this one started from. */
export type QuestionNode = QuestionRow & { parent: string | null; children: QuestionNode[] };

/** Where the questions of a section came from. Nothing about it is stored: it follows from the answer each side question started at. */
export function treeOf(rows: QuestionRow[]): QuestionNode[] {
  const nodes = rows.toSorted((a, b) => a.order - b.order).map((row): QuestionNode => ({ ...row, parent: null, children: [] }));
  const byAnswer = new Map(nodes.flatMap((node) => node.answers.map((answer) => [answer, node] as const)));
  return nodes.filter((node) => {
    const above = node.from === null ? undefined : byAnswer.get(node.from);
    if (!above || above.order >= node.order) return true;   // damaged data must not hide a question
    node.parent = above.messageId;
    above.children.push(node);
    return false;
  });
}

/** The side questions that started at an answer. */
export const sidesOf = (rows: QuestionRow[], answerId: string): QuestionRow[] =>
  rows.filter((row) => row.from === answerId).toSorted((a, b) => a.order - b.order);
