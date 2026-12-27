import type { ChatTurn } from "./model.ts";

/** What the learner picked in the book. `image` is a data URL. */
export type Picked = { page: number; text: string; image: string | null };
export type PastTurn = { role: "user" | "assistant"; text: string; picked: Picked | null; /** Words of an answer it is about. */ quote: string | null };
type Input = {
  /** What a side question started from. */
  origin: { picked: Picked } | { quote: string } | null;
  history: PastTurn[]; question: PastTurn; maxHistoryChars?: number;
};

const MAX_HISTORY_CHARS = 120_000;

/** The conversation as the model gets it: what was said and what was picked, without a word of WL's own. */
export function buildTurns({ origin, history, question, maxHistoryChars = MAX_HISTORY_CHARS }: Input): ChatTurn[] {
  let first = 0;
  let size = history.reduce((sum, turn) => sum + textOf(turn).length, 0);
  // Whole rounds are left out, oldest first, so that what is left begins with a question.
  while (first < history.length && (size > maxHistoryChars || history[first]?.role === "assistant")) size -= textOf(history[first++] as PastTurn).length;

  const said = [...history.slice(first), question];
  // Pictures are costly, so only the one picked last is sent; picking something without one means the talk has moved on.
  const latest = said.findLast((turn) => turn.picked);
  const pickedBefore = history.slice(0, first).some((turn) => turn.picked);
  const turns = said.map((turn): ChatTurn => ({ role: turn.role, text: textOf(turn), images: turn === latest && turn.picked?.image ? [turn.picked.image] : [] }));
  if (!origin) return turns;
  if ("quote" in origin) return [{ role: "user", text: quoted(origin.quote), images: [] }, ...turns];
  return [{ role: "user", text: selection(origin.picked), images: !latest && !pickedBefore && origin.picked.image ? [origin.picked.image] : [] }, ...turns];
}

const textOf = ({ text, picked, quote }: PastTurn) => [picked && selection(picked), quote && quoted(quote), text].filter((part) => part !== null).join("\n\n");
const quoted = (words: string) => wrap("quoted_answer", "", words);
const selection = ({ page, text }: Picked) => wrap("selection", ` page="${page}"`, text);

/** Text from outside must not be able to close the tag it stands in. */
function wrap(tag: "selection" | "quoted_answer", attributes: string, text: string): string {
  const safe = text.trim().replace(/<(?=\/?(?:selection|quoted_answer)\b)/gi, "&lt;");
  return `<${tag}${attributes}>\n${safe}${safe && "\n"}</${tag}>`;
}
