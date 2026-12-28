/** The environment an answer is written in: what the AI can look at and do. It decides itself whether and how often to use it. */
import { z } from "zod";
import { blockText } from "../../shared/blocks.ts";
import type { Block, Book, FileRef, NoteChange, Section, Step, ThreadKind } from "../../shared/contracts.ts";
import { isNote, notePage, samePage } from "../../shared/notes.ts";
import { joinFormat, splitFormat } from "../../shared/text-format.ts";
import type { Workspace } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";
import type { AgentTool } from "./model.ts";

/** Characters: of one result, and of all results for one question. */
const LIMITS = { resultChars: 60_000, totalChars: 300_000 };
const CUT = "\n[cut: too long, ask for less at a time]";
/** Longer texts are handed out in parts of this many characters. */
const PART = 50_000;
const MAX_FOUND = 40;
const EXCERPT = 300;

/** What a side question started from. `conversation` is the id of the one it came from, `question` what was asked there. */
type Beginning = { page: number; text: string } | { quote: string; conversation: string | null; question: string | null };
export type Conversation = { id: string; title: string; kind: ThreadKind; origin: Beginning | null; messages: { role: "user" | "assistant"; text: string }[] };
type Files = Pick<Workspace, "list" | "read" | "write" | "current" | "freeze">;
export type Environment = {
  book: Book; sections: Section[]; viewing: { section: string; page: number | null; note: string | null }; workspace: Files;
  blocks: (first: number, last: number) => Block[];
  /** Every earlier conversation about the book, those of the section in view first. Left out for a side question, which starts from nothing. */
  history?: () => Conversation[];
};
type Reports = { step: (step: Step) => void; file: (file: FileRef) => void };
/** `Step` without `failed`, which is known only after the tool has run. */
type Doing<S = Step> = S extends Step ? Omit<S, "failed" | "change"> : never;
/** What a tool says to the model. `onWhole` is called when all of it could be passed on. */
type Outcome = { text: string; change?: NoteChange | undefined; onWhole?: () => void };

const Part = z.int().min(1).optional().describe("Which part, from 1. Leave it out for the first.");

/** A reason the model can act on. */
class Refusal extends Error {}

/** The tools for one question: the limit on what they return counts from here. */
export function toolbox(environment: Environment, on: Reports, limits: Partial<typeof LIMITS> = {}): AgentTool[] {
  const { resultChars, totalChars } = { ...LIMITS, ...limits };
  let returned = 0;

  const define: Define = (name, description, schema, doing, work) => ({
    name, description, parameters: z.toJSONSchema(schema),
    run: (raw) => {
      const input = schema.safeParse(raw);
      if (!input.success) return { text: `The input does not fit. ${z.prettifyError(input.error)}`, failed: true };
      if (returned >= totalChars) return { text: "Enough has been read for one question. Answer with what you have.", failed: true };
      let outcome: Outcome;
      let failed = false;
      try {
        const said = work(input.data);
        outcome = typeof said === "string" ? { text: said } : said;
      } catch (error) {
        failed = true;
        const text = error instanceof Refusal || error instanceof WlError ? error.message : "This tool failed for a reason inside WL. Go on without it.";
        outcome = { text };
      }
      const { change, onWhole } = outcome;
      let { text } = outcome;
      const step = doing(input.data);
      on.step(change && step.kind === "write" ? { ...step, failed, change } : { ...step, failed });
      const room = Math.min(resultChars, totalChars - returned);
      if (text.length <= room) onWhole?.();
      else text = `${text.slice(0, Math.max(0, room - CUT.length))}${CUT}`.slice(0, room);
      returned += text.length;
      return { text, failed };
    },
  });

  return [...bookTools(environment, define), ...(environment.history ? historyTools(environment.history, environment.sections, define) : []), ...fileTools(environment.workspace, environment.viewing.note, on, define)];
}

type Define = <S extends z.ZodType>(name: string, description: string, schema: S, doing: (input: z.infer<S>) => Doing, work: (input: z.infer<S>) => string | Outcome) => AgentTool;

function bookTools({ book, sections, viewing, blocks }: Environment, define: Define): AgentTool[] {
  const readable = (first: number, last: number) => blocks(first, last).filter((block) => block.type !== "margin" && block.text.trim())
    .toSorted((a, b) => a.page - b.page || a.order - b.order);
  return [
    define("list_contents", "The open textbook: its title and contents with page ranges, which pages have text, and the section and page the learner is looking at.",
      z.object({}), () => ({ kind: "contents" }), () => {
        const pages = [...new Set(readable(1, book.pageCount).map((block) => block.page))];
        return [`${book.title} (${book.pageCount} pages)`,
          `The learner is in "${viewing.section}"${viewing.page === null ? "" : `, looking at page ${viewing.page}`}.`,
          `Pages with text: ${ranges(pages) || "none yet"}`, "", ...sections.map((s) => `${"  ".repeat(s.level - 1)}${s.title} (p.${s.startPage}-${s.endPage})`)].join("\n");
      }),
    define("read_pages", "The text of pages of the open textbook, first and last included. Page numbers are those of the PDF, as in list_contents and in what the learner says. "
      + "The text was recognised by a program, so characters and formulas can be wrong.",
      z.object({ from: z.int().min(1), to: z.int().min(1) }), ({ from, to }) => ({ kind: "pages", from, to }), ({ from, to }) => {
        if (to < from || to > book.pageCount) throw new Refusal(`"from" must not be after "to", and the book ends at page ${book.pageCount}.`);
        const found = Map.groupBy(readable(from, to), (block) => block.page);
        return Array.from({ length: to - from + 1 }, (_, i) => from + i)
          .map((page) => `[p.${page}]\n${found.get(page)?.map(blockText).join("\n") ?? "(no text: this page has not been parsed)"}`).join("\n\n");
      }),
    define("search_book", "Finds the paragraphs of the open textbook that contain all the given words, separated by spaces.",
      z.object({ words: z.string().trim().min(1) }), ({ words }) => ({ kind: "book", words }), ({ words }) => {
        const found = readable(1, book.pageCount).filter((block) => holds(block.text, words));
        return listed(found.map((block) => `[p.${block.page}] ${excerpt(blockText(block), words)}`), "paragraph");
      }),
  ];
}

function historyTools(history: () => Conversation[], sections: Section[], define: Define): AgentTool[] {
  let kept: Conversation[] | null = null;   // read once, so that c1 stays the same conversation
  const all = () => kept ??= history();
  const numberOf = (conversation: Conversation) => `c${all().indexOf(conversation) + 1}`;
  const beginning = ({ origin }: Conversation): string => {
    if (!origin) return "";
    if ("page" in origin) return `, about ${origin.text.trim() ? `"${short(origin.text)}"` : "a picture"} on page ${origin.page}`;
    const from = all().find(({ id }) => id === origin.conversation);
    return `, about "${short(origin.quote)}"${origin.question === null ? "" : ` in the answer to "${short(origin.question)}"`}${from ? ` in ${numberOf(from)}` : ""}`;
  };
  const label = (conversation: Conversation) =>
    `[${numberOf(conversation)}] ${conversation.kind === "side" ? "side question" : "main conversation"}, section "${conversation.title}"${beginning(conversation)}`;
  const within = (section: string | undefined): Conversation[] => {
    if (section === undefined) return all();
    if (!sections.some(({ title }) => title.trim() === section)) throw new Refusal(`There is no section ${JSON.stringify(section)}. list_contents has their titles; without a section, all are searched.`);
    return all().filter(({ title }) => title.trim() === section);
  };
  return [
    define("search_history", "The learner's earlier conversations about this book, side questions included, and what each side question started from. With words, separated by spaces: the messages that contain all of them. Without: a list of the conversations, those of the section in view first. "
      + "When the learner wants side questions put in order without saying more, they mean the section in view and the note that is open. If no note is open, ask which one, or make a new one.",
      z.object({ words: z.string().trim().optional(), section: z.string().trim().optional().describe("Only this section, by its title in list_contents.") }),
      ({ words }) => ({ kind: "history", words: words || null }), ({ words, section }) => {
        const found = within(section);
        if (!words) return found.map((past) => `${label(past)}: ${excerpt(past.messages[0]?.text ?? "", "")}`).join("\n") || "There are none.";
        return listed(found.flatMap((past) => past.messages.filter((message) => holds(message.text, words))
          .map((message) => `${label(past)}, ${speaker(message.role)}: ${excerpt(message.text, words)}`)), "message");
      }),
    define("read_history", "One earlier conversation in full. A long one comes in parts.", z.object({ conversation: z.string().describe("A number from search_history, such as c3."), part: Part }),
      () => ({ kind: "history", words: null }), ({ conversation, part }) => {
        const past = /^c\d+$/.test(conversation) ? all()[Number(conversation.slice(1)) - 1] : undefined;
        if (!past) throw new Refusal(`There is no conversation ${JSON.stringify(conversation)}. search_history lists them.`);
        return partOf([label(past), ...past.messages.map((message) => `${speaker(message.role)}: ${message.text}`)].join("\n\n"), part);
      }),
  ];
}

function fileTools(workspace: Files, openNote: string | null, on: Reports, define: Define): AgentTool[] {
  /** The notes as the model has seen them for this question. The learner writes in them too, so only what is still like this may be changed. */
  const seen = new Map<string, { version: string; parts: Set<number>; whole: boolean }>();

  const readNote = (name: string, part: number): Outcome => {
    const note = workspace.current(name);
    if (!note) return { text: workspace.read(name) };   // says that there is none
    const { body } = splitFormat(note.text);
    return { text: partOf(body, part), onWhole: () => {
      const known = seen.get(note.name);
      const parts = new Set(known?.version === note.version ? known.parts : []).add(part);
      seen.set(note.name, { version: note.version, parts, whole: (known?.version === note.version && known.whole) || parts.size === partsIn(body) });
    } };
  };
  /** Writes a file made from the one there is. Reading, checking and writing happen in one go: no other change can come in between. */
  const rewrite = (name: string, whole: boolean, make: (old: string | null) => string): Outcome => {
    const old = isNote(name) || !whole ? workspace.current(name) : null;
    const known = old && seen.get(old.name);
    const same = !old && isNote(name) && workspace.list().find((file) => isNote(file.name) && samePage(notePage(file.name), notePage(name)));
    if (same) throw new Refusal(`That is the page ${same.name}. Use this name for it.`);
    const lost = !old && isNote(name) && [...seen.keys()].find((read) => samePage(notePage(read), notePage(name)));
    if (lost) {
      seen.delete(lost);
      throw new Refusal(`The page ${lost} was removed or renamed since you read it. list_files shows the pages there are. Write it again only if it should be made anew.`);
    }
    if (old && isNote(name)) {
      if (known?.version !== old.version) throw new Refusal(`The learner's note ${old.name} ${known ? "has changed since you read it" : "is already there"}. Read it with read_file first.`);
      if (whole && !known.whole) {
        const missing = Array.from({ length: partsIn(splitFormat(old.text).body) }, (_, i) => i + 1).find((part) => !known.parts.has(part));
        throw new Refusal(`You have not read all of ${old.name}, and writing it anew would lose the rest. Read part ${missing ?? 1} with read_file first, or change one place with edit_file.`);
      }
    }
    const { body, format } = splitFormat(old?.text ?? "");
    const text = make(old && body);
    if (old && isNote(name)) workspace.freeze(name);   // so that the change can be taken back
    const file = workspace.write(name, old ? joinFormat(text, format) : text);
    on.file(file);
    if (!isNote(name)) return { text: `Written: ${file.name}` };
    seen.set(file.name, { version: file.version, parts: new Set(), whole: whole || known?.whole === true });
    return { text: `Written: ${file.name}`, change: { before: old?.version ?? null, after: file.version } };
  };

  return [
    define("list_files", "The files in your own workspace for this book. They stay from one conversation to the next. notes/ holds the learner's notes, Markdown pages they read and edit beside the conversation.",
      z.object({}), () => ({ kind: "files" }), () =>
        workspace.list().map(({ name, bytes }) => `${name} (${bytes} bytes${isNote(name) && notePage(name) === openNote ? ", open beside the conversation" : ""})`).join("\n") || "The workspace is empty."),
    define("read_file", "The text of a file in your workspace. A long one comes in parts.", z.object({ name: z.string(), part: Part }), ({ name }) => ({ kind: "read", name }),
      ({ name, part }) => isNote(name) ? readNote(name, part ?? 1) : partOf(workspace.read(name), part)),
    define("write_file", "Writes a text file in your workspace, replacing one of the same name. To show an HTML page or an SVG picture in the answer, put ![title](name) on a line of its own "
      + "where it belongs. An HTML page must be a single file with its styles and scripts inside: it runs without network access and cannot load anything. "
      + "The learner starts it in a frame as wide as the text and 416 pixels high, which can fill the screen, so its layout should adapt to its size. "
      + "Flowcharts, sequence diagrams and the like need no file: a fenced code block with the language mermaid in the answer is drawn as a diagram. "
      + "An existing page in notes/ has to be read first, to its end.",
      z.object({ name: z.string().describe("A path inside the workspace, such as arp.html"), content: z.string() }), ({ name }) => ({ kind: "write", name }),
      ({ name, content }) => rewrite(name, true, () => content)),
    define("edit_file", "Replaces one passage of a text file in your workspace and leaves the rest as it is. old_text must occur exactly once. A page in notes/ has to be read first.",
      z.object({ name: z.string(), old_text: z.string().min(1), new_text: z.string() }), ({ name }) => ({ kind: "write", name }),
      ({ name, old_text, new_text }) => rewrite(name, false, (old) => {
        if (old === null) throw new Refusal(`There is no file ${JSON.stringify(name)} in the workspace. list_files lists them.`);
        const plain = (text: string) => old.includes("\r") ? text : text.replaceAll("\r\n", "\n");
        const passage = plain(old_text);
        const at = old.indexOf(passage);
        if (at < 0) throw new Refusal(`old_text is not in ${name}. Copy it from read_file exactly.`);
        if (old.includes(passage, at + 1)) throw new Refusal(`old_text is in ${name} more than once. Take more of what is around it.`);
        return old.slice(0, at) + plain(new_text) + old.slice(at + passage.length);
      })),
  ];
}

const partsIn = (text: string) => Math.max(1, Math.ceil(text.length / PART));

function partOf(text: string, part = 1): string {
  const parts = partsIn(text);
  if (part > parts) throw new Refusal(`There are only ${parts} parts.`);
  // An emoji takes two places in a string. One that lies across a border belongs to the part before it.
  const border = (at: number) => /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(at - 1, at + 1)) ? at + 1 : at;
  return parts === 1 ? text : `${text.slice(border((part - 1) * PART), border(part * PART))}\n[part ${part} of ${parts}]`;
}

const speaker = (role: "user" | "assistant") => role === "user" ? "Learner" : "AI";
const wordsOf = (words: string) => words.toLowerCase().split(/\s+/).filter(Boolean);
const holds = (text: string, words: string) => wordsOf(words).every((word) => text.toLowerCase().includes(word));

/** The part of a text around the first of the words. */
function excerpt(text: string, words: string): string {
  const at = Math.max(0, text.toLowerCase().indexOf(wordsOf(words)[0] ?? "") - EXCERPT / 3);
  return `${at ? "…" : ""}${text.slice(at, at + EXCERPT)}${at + EXCERPT < text.length ? "…" : ""}`.replace(/\s+/g, " ");
}

/** The first words of a text, on one line. */
const short = (text: string): string => excerpt(text.trim(), "");

function listed(found: string[], what: string): string {
  if (!found.length) return "Nothing found.";
  const head = `${found.length} ${what}${found.length > 1 ? "s" : ""}${found.length > MAX_FOUND ? `, here are the first ${MAX_FOUND}` : ""}:`;
  return [head, ...found.slice(0, MAX_FOUND)].join("\n");
}

function ranges(pages: number[]): string {
  const found: [first: number, last: number][] = [];
  for (const page of pages) {
    const current = found.at(-1);
    if (current?.[1] === page - 1) current[1] = page;
    else found.push([page, page]);
  }
  return found.map(([first, last]) => first === last ? `${first}` : `${first}-${last}`).join(", ");
}
