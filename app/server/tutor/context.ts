import { blockText } from "../../shared/blocks.ts";
import type { Block, ThreadKind } from "../../shared/contracts.ts";
import type { ChatTurn, ModelRequest } from "./model.ts";
import { systemPrompt } from "./prompts.ts";

/** What the learner picked in the book. `image` is a data URL. */
export type Picked = { page: number; blockIds: string[]; text: string; image: string | null };
/** A finished turn. `pages` are the pages it cites. */
export type PastTurn = { role: "user" | "assistant"; text: string; picked: Picked | null; pages: number[] };
export type ContextInput = {
  kind: ThreadKind;
  title: string;
  blocks: Block[];
  /** What a side question started from. */
  origin: { picked: Picked } | { quote: string } | null;
  history: PastTurn[];
  question: { text: string; picked: Picked | null };
  /** The end of the main conversation, for a side question. */
  mainTail: PastTurn[];
  budgetChars: number;
};

/**
 * Builds the whole request for one answer; the provider remembers nothing. The same input gives the same request, so the
 * provider can reuse its cache. Over budget, parts are dropped in the order of spec §4.2; the selection and the question never are.
 */
export function buildContext(input: ContextInput): { request: Pick<ModelRequest, "system" | "turns">; refs: Map<string, Block> } {
  const { kind, question, origin } = input;
  const system = systemPrompt(kind);
  const blocks = input.blocks.filter((block) => block.type !== "margin" && block.text.trim())
    .toSorted((a, b) => a.page - b.page || a.order - b.order);
  const lines = blocks.map((block, i) => `[b${i + 1}] ${wrapped(blockText(block))}`);
  const start = origin === null ? "" : "quote" in origin ? tag("quoted_answer", origin.quote) : selection(origin.picked);
  let reference = kind === "side" && input.mainTail.length
    ? tag("main_conversation", input.mainTail.map((turn) => `${turn.role === "user" ? "学习者" : "讲解"}：${turn.text}`).join("\n")) : "";
  let past = input.history.map((turn) => ({ role: turn.role, text: withSelection(turn.text, turn.picked) }));
  const last = withSelection(question.text, question.picked);

  let over = system.length + start.length + reference.length + last.length + sum(lines) + sum(past.map((turn) => turn.text))
    + input.title.length + WRAPPER_CHARS - input.budgetChars;
  if (over > 0) { over -= reference.length; reference = ""; }

  const kept = new Set(lines.keys());
  const centre = centreOf(input, blocks);
  for (const i of [...lines.keys()].toSorted((a, b) => Math.abs(b - centre) - Math.abs(a - centre) || b - a)) {
    if (over <= 0) break;
    kept.delete(i);
    over -= (lines[i]?.length ?? 0) + 1;
  }
  let drop = 0;
  while (drop < past.length && (over > 0 || past[drop]?.role === "assistant")) over -= past[drop++]?.text.length ?? 0;
  past = past.slice(drop);

  const shown = [...kept];
  const note = blocks.length === 0 ? "（本节正文还没有解析，只能依据选中的内容回答。）"
    : shown.length < blocks.length ? "（正文较长，这里只有离选中处最近的部分。）" : "";
  const textbook = `<textbook section="${wrapped(input.title).replaceAll("\"", "&quot;")}">\n${[note, ...shown.map((i) => lines[i])].filter(Boolean).join("\n")}\n</textbook>`;

  const turns: ChatTurn[] = [{ role: "user", text: [textbook, reference, start].filter(Boolean).join("\n\n"), images: [] },
    ...past.map((turn) => ({ ...turn, images: [] })), { role: "user", text: last, images: [] }];
  const picture = lastPicture(input, drop);
  if (picture) turns[picture.turn]?.images.push(picture.image);
  return { request: { system, turns }, refs: new Map(shown.flatMap((i) => blocks[i] ? [[`b${i + 1}`, blocks[i]]] : [])) };
}

const WRAPPER_CHARS = 200;
const sum = (texts: string[]) => texts.reduce((total, text) => total + text.length + 1, 0);

/** Text from outside must not be able to close the tag it stands in, or open another. */
const wrapped = (text: string) => text.replace(/<(?=\/?(?:textbook|selection|quoted_answer|main_conversation)\b)/gi, "&lt;");
const tag = (name: string, text: string) => `<${name}>\n${wrapped(text)}\n</${name}>`;
const selection = (picked: Picked) => `<selection page="${picked.page}">\n${wrapped(picked.text.trim()) || "（只有图片）"}\n</selection>`;
const withSelection = (text: string, picked: Picked | null) => picked ? `${selection(picked)}\n\n${text}` : text;

/** Where in the section the talk is: at the latest selection, else at the page last cited, else at the beginning. */
function centreOf({ question, origin, history }: ContextInput, blocks: Block[]): number {
  const picked = question.picked ?? history.findLast((turn) => turn.picked)?.picked ?? (origin && "picked" in origin ? origin.picked : null);
  const cited = history.findLast((turn) => turn.pages.length)?.pages.at(-1);
  const exact = blocks.findIndex((block) => picked?.blockIds.includes(block.id));
  if (exact >= 0) return exact;
  const page = picked?.page ?? cited ?? 0;
  const near = blocks.findIndex((block) => block.page >= page);
  return near < 0 ? blocks.length - 1 : near;
}

/** Pictures are costly, so only the one picked last is sent. `turn` is its place in the request. */
function lastPicture({ question, origin, history }: ContextInput, dropped: number): { turn: number; image: string } | null {
  if (question.picked) return question.picked.image ? { turn: history.length - dropped + 1, image: question.picked.image } : null;
  const at = history.findLastIndex((turn) => turn.picked);
  if (at >= 0) {
    const image = history[at]?.picked?.image;
    return image && at >= dropped ? { turn: at - dropped + 1, image } : null;
  }
  return origin && "picked" in origin && origin.picked.image ? { turn: 0, image: origin.picked.image } : null;
}
