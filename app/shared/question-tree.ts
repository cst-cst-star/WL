import type { QuestionRow } from "./contracts.ts";

/** `parent` is the `messageId` of the question whose answer this one started from. */
export type QuestionNode = QuestionRow & { parent: string | null; children: QuestionNode[] };

/** Where the questions of a section came from. Nothing about it is stored: it follows from the answer each side question started at. */
export function treeOf(rows: QuestionRow[]): QuestionNode[] {
  const nodes = rows.toSorted((a, b) => a.order - b.order).map((row): QuestionNode => ({ ...row, parent: null, children: [] }));
  return nodes.filter((node) => {
    const above = aboveOf(nodes, node);
    if (!above) return true;
    node.parent = above.messageId;
    above.children.push(node);
    return false;
  });
}

/** The question whose answer a side question started from. Only an earlier one counts: damaged data must not hide a question. */
export const aboveOf = <R extends QuestionRow>(rows: R[], { from, order }: Pick<QuestionRow, "from" | "order">): R | undefined =>
  from === null ? undefined : rows.find((row) => row.order < order && row.answers.includes(from));

/** The side questions that started at an answer. */
export const sidesOf = (rows: QuestionRow[], answerId: string): QuestionRow[] =>
  rows.filter((row) => row.from === answerId && aboveOf(rows, row)).toSorted((a, b) => a.order - b.order);
