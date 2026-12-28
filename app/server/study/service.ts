import { filesIn } from "../../shared/files.ts";
import type { Block, BookSetting, FileRef, Message, NewSide, Question, QuestionRow, Quote, SelectionInput, Step, StudyEvent, Thread } from "../../shared/contracts.ts";
import { treeOf, type QuestionNode } from "../../shared/question-tree.ts";
import type { Workspaces } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";
import type { LibraryStore } from "../library/store.ts";
import { framesOf, type Log } from "../log.ts";
import { dropCutOff, splitUnfinished, stripMarkers } from "../tutor/markers.ts";
import type { ModelClient, ModelRequest } from "../tutor/model.ts";
import { buildTurns, type PastTurn } from "../tutor/request.ts";
import { toolbox, type Conversation } from "../tutor/tools.ts";
import type { StudyStore } from "./store.ts";
import { stopped, Turns } from "./turns.ts";

type Listener = (event: StudyEvent) => void;
type Deps = {
  store: StudyStore; library: LibraryStore; models: Pick<ModelClient, "stream">; log: Log; saveEveryMs?: number;
  workspaces: Pick<Workspaces, "of">;
  blocks: (bookId: string, first: number, last: number) => Block[];
};
/** What an answer holds so far. */
type Work = Pick<Message, "text" | "citations" | "steps" | "sources" | "files" | "usage">;
type Ending = Work & Pick<Message, "status" | "error">;
/**
 * An answer being written. `now` runs ahead of the database by at most one saving interval. `before` is what an earlier
 * attempt had written: it is kept until this one has more, so trying again never loses anything.
 */
type Running = { thread: Thread; messageId: string; now: Work; before: Work; rounds: number; abort: AbortController; unsaved: WlError | null; ended: Promise<void> };
const NOTHING: Work = { text: "", citations: [], steps: [], sources: [], files: [], usage: null };

/**
 * Runs conversations. An answer belongs to its thread, not to the page that asked for it: it goes on when nobody listens.
 * An answer the database calls "streaming" while none is running was cut off when WL ended, and is shown as interrupted.
 */
export class StudyService {
  readonly #deps: Deps;
  readonly #running = new Map<string, Running>();
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #turns = new Turns();

  constructor(deps: Deps) { this.#deps = deps; }

  /** With the folder of the book's workspace, so that the learner can find what the AI wrote. */
  setting(bookId: string): BookSetting & { folder: string } {
    return { ...this.#deps.store.setting(bookId), folder: this.#deps.workspaces.of(bookId).folder };
  }

  saveSetting(bookId: string, setting: BookSetting): void { this.#deps.store.saveSetting(bookId, setting); }

  mainThread(sectionId: string): Thread {
    this.#deps.library.getSection(sectionId);
    return this.#deps.store.mainThread(sectionId) ?? this.#deps.store.addThread(sectionId, "main", null);
  }

  openSide(sectionId: string, origin: NewSide): Thread {
    const { store, library } = this.#deps;
    const { bookId } = library.getSection(sectionId);
    if (origin && "selection" in origin) return store.addThread(sectionId, "side", { selectionId: this.#keep(bookId, origin.selection) });
    if (origin) this.#checkQuote(sectionId, origin);
    return store.addThread(sectionId, "side", origin);
  }

  thread(threadId: string): Thread { return this.#deps.store.thread(threadId); }

  /** What was asked in a section: the questions of the main conversation, and each side question with its first one. */
  questions(sectionId: string): QuestionRow[] {
    const { store, library } = this.#deps;
    library.getSection(sectionId);
    const rows: QuestionRow[] = [];
    const last = new Map<string, QuestionRow>();   // by thread: the row its next message belongs to
    for (const part of store.questionParts(sectionId)) {
      const row = last.get(part.threadId);
      if (part.role === "assistant") {
        if (!row) continue;
        row.answers.push(part.id);
        row.status = part.status === "done" ? "done" : this.#running.get(part.threadId)?.messageId === part.id ? "answering" : "unfinished";
      } else if (row && part.kind === "side") {
        row.followUps += 1;
      } else {
        const { threadId, kind, order, text, about, from } = part;
        const asked: QuestionRow = { threadId, kind, messageId: part.id, order, text, about, from, answers: [], followUps: 0, status: "unfinished" };
        rows.push(asked);
        last.set(threadId, asked);
      }
    }
    return rows;
  }

  messages(threadId: string): Message[] {
    this.#deps.store.thread(threadId);
    return this.#deps.store.messages(threadId).map((message) => this.#current(message));
  }

  selectionImage(selectionId: string): Buffer { return this.#deps.store.image(selectionId); }

  send(threadId: string, { text, selection, quote, page, note = null }: Question): { userMessageId: string; assistantMessageId: string } {
    const thread = this.#idle(threadId);
    const { bookId } = this.#deps.library.getSection(thread.sectionId);
    if (quote) this.#checkQuote(thread.sectionId, quote);
    const ids = this.#deps.store.addQuestion(threadId, text, selection && this.#keep(bookId, selection), quote, page, note);
    this.#publish(threadId, { type: "message", message: this.#deps.store.message(ids.userMessageId) });
    this.#start(thread, ids.assistantMessageId, NOTHING);
    return ids;
  }

  /** Writes the last answer of a thread again, for the question it already has. */
  retry(messageId: string): void {
    const { threadId } = this.#deps.store.message(messageId);
    const thread = this.#idle(threadId);
    const last = this.messages(threadId).at(-1);
    if (last?.id !== messageId || last.role !== "assistant" || last.status === "done") {
      throw new WlError("logic", "nothing_to_retry", "只能重试最后一个没有完成的回答。");
    }
    this.#deps.store.update(messageId, { ...last, status: "streaming", error: null });
    this.#start(thread, messageId, last);
  }

  async stop(threadId: string): Promise<void> {
    const running = this.#running.get(threadId);
    running?.abort.abort();
    await running?.ended;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#running.keys()].map((id) => this.stop(id)));
  }

  /** Sends everything there is at once, then every change. Returns how to stop listening. */
  subscribe(threadId: string, listener: Listener): () => void {
    listener({ type: "snapshot", messages: this.messages(threadId) });
    const listeners = this.#listeners.get(threadId) ?? new Set();
    this.#listeners.set(threadId, listeners.add(listener));
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.#listeners.get(threadId) === listeners) this.#listeners.delete(threadId);
    };
  }

  #idle(threadId: string): Thread {
    const thread = this.#deps.store.thread(threadId);
    if (this.#running.has(threadId)) throw new WlError("logic", "thread_busy", "上一个问题还在回答，等它答完或先停止。");
    return thread;
  }

  #checkQuote(sectionId: string, { messageId }: Quote): void {
    const { store } = this.#deps;
    const message = store.message(messageId);
    if (message.role !== "assistant" || store.thread(message.threadId).sectionId !== sectionId) {
      throw new WlError("data", "bad_origin", "只能引用本节里的回答。");
    }
  }

  #keep(bookId: string, selection: SelectionInput): string {
    const known = new Set(selection.page > this.#deps.library.getBook(bookId).pageCount ? []
      : this.#deps.blocks(bookId, selection.page, selection.page).map((block) => block.id));
    if (selection.page > this.#deps.library.getBook(bookId).pageCount || selection.blockIds.some((id) => !known.has(id))) {
      throw new WlError("data", "bad_selection", "选中的内容已经变了，请重新选择。");
    }
    return this.#deps.store.addSelection(bookId, selection);
  }

  #current(message: Message): Message {
    if (message.status !== "streaming") return message;
    const running = this.#running.get(message.threadId);
    if (running?.messageId === message.id) return { ...message, ...running.now };
    return { ...message, status: "interrupted", error: { code: "stream_interrupted", message: "WL 关闭时回答还没有完成。", retryable: true } };
  }

  #start(thread: Thread, messageId: string, before: Work): void {
    const running: Running = { thread, messageId, now: { ...NOTHING, steps: changesIn(before) }, before, rounds: 0, abort: new AbortController(), unsaved: null, ended: Promise.resolve() };
    this.#running.set(thread.id, running);
    this.#publish(thread.id, { type: "message", message: this.#current(this.#deps.store.message(messageId)) });
    running.ended = this.#answer(running);
  }

  async #answer(running: Running): Promise<void> {
    const { thread } = running;
    const began = performance.now();
    let first: number | null = null;
    let failure: unknown = null;
    try {
      const release = await this.#turns.take(thread.kind, running.abort.signal);
      try {
        await this.#write(running, () => { first ??= Math.round(performance.now() - began); });
      } finally {
        release();
      }
      if (!running.now.text.trim()) throw new WlError("model", "empty_answer", "模型没有写出回答，请重试。", { retryable: true });
    } catch (error) {
      failure = running.unsaved ?? (running.abort.signal.aborted ? stopped() : error);
    }
    const error = failure === null ? null : this.#explain(failure);
    const words = error ? longer(running) : running.now;
    const ending = this.#finish(running, { ...words, error, status: !error ? "done" : words.text || error.code === "stopped" ? "interrupted" : "failed" });
    this.#deps.log("answer", {
      kind: thread.kind, outcome: ending.status, code: ending.error?.code ?? null, ms: Math.round(performance.now() - began), first_ms: first,
      input: running.now.usage?.input ?? null, cached: running.now.usage?.cached ?? null, output: running.now.usage?.output ?? null,
      rounds: running.rounds, tools: running.now.steps.slice(changesIn(running.before).length).filter((step) => step.kind !== "web").length,
    });
  }

  /** Lets the model work and passes on what it says and does as it comes. Returns when the answer is complete. */
  async #write(running: Running, onWords: () => void): Promise<void> {
    const { thread, messageId, abort } = running;
    let raw = "";
    let roundOver = false;
    let complete = false;
    let timer: NodeJS.Timeout | null = null;
    const change = (part: Partial<Work>) => {
      running.now = { ...running.now, ...part };
      timer ??= setTimeout(() => { timer = null; this.#save(running); }, this.#deps.saveEveryMs ?? 500);
    };
    // Settled text only ever grows, so what was sent stays right and only the rest has to be sent.
    const say = (settled: string) => {
      const text = stripMarkers(settled);
      const added = text.slice(running.now.text.length);
      if (!added) return;
      change({ text });
      this.#publish(thread.id, { type: "delta", messageId, text: added });
    };
    const report = (part: Partial<Work>) => {
      change(part);
      this.#publish(thread.id, { type: "message", message: this.#current(this.#deps.store.message(messageId)) });
    };
    const request = this.#requestOf(running, {
      step: (step) => {
        report({ steps: [...running.now.steps, step] });
        if (step.kind === "write" && step.change) this.#save(running);   // the file has changed already: a crash must not part it from the way back
      },
      file: (file) => report({ files: withFile(running.now.files, file) }),
    });
    try {
      for await (const event of this.#deps.models.stream({ ...request, signal: abort.signal })) {
        if (event.type === "delta") {
          onWords();
          if (roundOver && raw) raw += "\n\n";
          roundOver = false;
          raw += event.text;
          say(splitUnfinished(raw)[0]);
        } else if (event.type === "search") report({ steps: [...running.now.steps, { kind: "web", query: event.query, url: event.url, failed: event.failed }] });
        else if (event.type === "source") {
          if (!running.now.sources.some(({ url }) => url === event.source.url)) report({ sources: [...running.now.sources, event.source] });
        } else if (event.type === "round") {
          roundOver = true;
          running.rounds += 1;
          change({ usage: event.usage });
        }
      }
      complete = true;
    } finally {
      say(complete ? raw : dropCutOff(raw));
      if (timer) clearTimeout(timer);
      this.#keepFiles(running);
    }
  }

  /** Files the answer points to are kept as they are now, so that writing them again does not change an old answer. */
  #keepFiles(running: Running): void {
    const { bookId } = this.#deps.library.getSection(running.thread.sectionId);
    const workspace = this.#deps.workspaces.of(bookId);
    for (const name of filesIn(running.now.text)) {
      const file = running.now.files.some((known) => known.name === name) ? null : workspace.freeze(name);
      if (file) running.now = { ...running.now, files: withFile(running.now.files, file) };
    }
  }

  /** The conversations of a book without the messages in `except`, those of one section first. Side questions begin where the tree shows them. */
  #history(bookId: string, sectionId: string, except: string[]): Conversation[] {
    const past = this.#deps.store.pastConversations(bookId);
    const asked = new Map<string, string>();   // the question of each answer
    for (const { messages } of past) {
      messages.forEach(({ id, role }, at) => { if (role === "assistant") asked.set(id, messages[at - 1]?.text ?? ""); });
    }
    const above = new Map<string, string>();   // by side question: the conversation it hangs under
    const walk = (nodes: QuestionNode[]): void => nodes.forEach(({ threadId, children }) => {
      for (const child of children) above.set(child.threadId, threadId);
      walk(children);
    });
    for (const id of new Set(past.map(({ thread }) => thread.sectionId))) walk(treeOf(this.questions(id)));
    const beginning = ({ id, origin }: Thread): Conversation["origin"] => {
      if (!origin) return null;
      if ("selection" in origin) return { page: origin.selection.page, text: origin.selection.text };
      const conversation = above.get(id) ?? null;
      return { quote: origin.quote, conversation, question: conversation === null ? null : asked.get(origin.messageId) ?? null };
    };
    return past.toSorted((a, b) => Number(b.thread.sectionId === sectionId) - Number(a.thread.sectionId === sectionId))
      .map(({ thread, sectionTitle, messages }) => ({
        id: thread.id, title: sectionTitle, kind: thread.kind, origin: beginning(thread),
        messages: messages.filter(({ id, text }) => !except.includes(id) && text.trim()),
      })).filter(({ messages }) => messages.length);
  }

  /** Everything the model gets for one answer. A side question gets neither the setting nor a way to other conversations. */
  #requestOf({ thread, messageId }: Running, reports: Parameters<typeof toolbox>[1]): Omit<ModelRequest, "signal"> {
    const { store, library, workspaces } = this.#deps;
    const section = library.getSection(thread.sectionId);
    const { bookId } = section;
    const all = store.messages(thread.id);
    const at = all.findIndex((message) => message.id === messageId) - 1;
    const question = all[at];
    if (!question) throw new Error("an answer without a question");
    const setting = store.setting(bookId);
    const main = thread.kind === "main";

    const { origin } = thread;
    // Only the picture picked last is sent, so only that one is read.
    const pictured = all.slice(0, at + 1).findLast((message) => message.selection)?.selection ?? (origin && "selection" in origin ? origin.selection : null);
    const picked = (selection: NonNullable<Message["selection"]>) => store.picked(selection.id, selection.id === pictured?.id);
    const past = ({ role, text, selection, quote }: Message): PastTurn => ({ role, text, picked: selection && picked(selection), quote: quote?.quote ?? null });
    const tools = toolbox({
      book: library.getBook(bookId), sections: library.listSections(bookId), viewing: { section: section.title, page: store.viewedPage(question.id), note: store.openNote(question.id) },
      blocks: (first, last) => this.#deps.blocks(bookId, first, last), workspace: workspaces.of(bookId),
      ...(main ? { history: () => this.#history(bookId, section.id, [question.id, messageId]) } : {}),
    }, reports);
    return {
      system: main ? setting.text : "", webSearch: setting.webSearch, tools,
      turns: buildTurns({
        origin: !origin ? null : "selection" in origin ? { picked: picked(origin.selection) } : { quote: origin.quote },
        // One still called "streaming" was cut off by a crash: a thread writes one answer at a time.
        history: all.slice(0, at).filter((message) => message.text.trim()).map(past), question: past(question),
      }),
    };
  }

  /** Runs from a timer, where nobody can catch a failure: it ends the answer instead. */
  #save(running: Running): void {
    try {
      this.#deps.store.update(running.messageId, { ...longer(running), status: "streaming", error: null });
    } catch (error) {
      running.unsaved = error instanceof WlError ? error : new WlError("logic", "internal", "保存回答时出错，请重试。", { cause: error });
      running.abort.abort();
    }
  }

  /** Returns how the answer really ended: storing it can fail too. */
  #finish(running: Running, ending: Ending): Ending {
    const { thread, messageId } = running;
    let shown = ending;
    try {
      this.#deps.store.update(messageId, ending);
    } catch (error) {
      shown = { ...ending, status: "interrupted", error: this.#explain(error) };
    }
    this.#running.delete(thread.id);
    this.#publish(thread.id, { type: "message", message: { ...this.#deps.store.message(messageId), ...shown } });
    return shown;
  }

  #explain(error: unknown): NonNullable<Message["error"]> {
    if (error instanceof WlError) return { code: error.code, message: error.message, retryable: error.retryable };
    this.#deps.log("answer_crashed", error instanceof Error ? { name: error.name, at: framesOf(error) } : {});
    return { code: "internal", message: "程序内部错误，详情见运行 WL 的窗口。", retryable: false };
  }

  #publish(threadId: string, event: StudyEvent): void {
    this.#listeners.get(threadId)?.forEach((listener) => listener(event));
  }
}

const longer = ({ now, before }: Running): Work =>
  now.text.length > before.text.length || (now.text.length === before.text.length && now.steps.length >= before.steps.length) ? now
    : { ...before, steps: [...before.steps, ...changesIn(now).slice(changesIn(before).length)] };
/** Notes stay changed when an answer is tried again, so these steps outlive the attempt that made them. */
const changesIn = ({ steps }: Work): Step[] => steps.filter((step) => step.kind === "write" && step.change);

const withFile = (files: FileRef[], file: FileRef): FileRef[] => [...files.filter(({ name }) => name !== file.name), file];
