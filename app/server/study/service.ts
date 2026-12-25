import type { Block, Citation, Message, NewSide, Question, SelectionInput, SideSummary, StudyEvent, Thread } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import type { LibraryStore } from "../library/store.ts";
import { framesOf, type Log } from "../log.ts";
import { resolveCitations, splitUnfinished } from "../tutor/citations.ts";
import { buildContext, type ContextInput, type PastTurn } from "../tutor/context.ts";
import type { ModelClient, ModelEvent } from "../tutor/model.ts";
import type { StudyStore } from "./store.ts";

const MAX_ANSWERS = 3;
const BUDGET_CHARS = 60_000;
const MAIN_TAIL_MESSAGES = 6;   // three questions and their answers

type Listener = (event: StudyEvent) => void;
type Usage = Extract<ModelEvent, { type: "done" }>["usage"];
type Deps = {
  store: StudyStore; library: LibraryStore; models: Pick<ModelClient, "stream">; log: Log; saveEveryMs?: number;
  blocks: (bookId: string, first: number, last: number) => Block[];
};
/** An answer being written. `text` runs ahead of the database by at most one saving interval. */
type Running = { thread: Thread; messageId: string; text: string; citations: Citation[]; abort: AbortController; unsaved: WlError | null; ended: Promise<void> };

/**
 * Runs conversations. An answer belongs to its thread, not to the page that asked for it: it goes on when nobody listens.
 * An answer the database calls "streaming" while none is running was cut off when WL ended, and is shown as interrupted.
 */
export class StudyService {
  readonly #deps: Deps;
  readonly #running = new Map<string, Running>();
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #waiting: (() => void)[] = [];
  #active = 0;

  constructor(deps: Deps) { this.#deps = deps; }

  mainThread(sectionId: string): Thread {
    this.#deps.library.getSection(sectionId);
    return this.#deps.store.mainThread(sectionId) ?? this.#deps.store.addThread(sectionId, "main", null);
  }

  openSide(sectionId: string, origin: NewSide): Thread {
    const { store, library } = this.#deps;
    const { bookId } = library.getSection(sectionId);
    if ("selection" in origin) return store.addThread(sectionId, "side", { selectionId: this.#keep(bookId, origin.selection) });
    const message = store.message(origin.messageId);
    if (message.role !== "assistant" || store.thread(message.threadId).sectionId !== sectionId) {
      throw new WlError("data", "bad_origin", "只能对本节的回答提侧问。");
    }
    return store.addThread(sectionId, "side", origin);
  }

  /** Side questions that were opened but never asked are left out. */
  listSides(sectionId: string): SideSummary[] {
    this.#deps.library.getSection(sectionId);
    return this.#deps.store.sides(sectionId).flatMap((thread) => {
      const first = this.#deps.store.messages(thread.id)[0];
      return first ? [{ thread, question: first.text }] : [];
    });
  }

  messages(threadId: string): Message[] {
    this.#deps.store.thread(threadId);
    return this.#deps.store.messages(threadId).map((message) => this.#current(message));
  }

  selectionImage(selectionId: string): Buffer { return this.#deps.store.image(selectionId); }

  send(threadId: string, { text, selection }: Question): { userMessageId: string; assistantMessageId: string } {
    const thread = this.#idle(threadId);
    const { bookId } = this.#deps.library.getSection(thread.sectionId);
    const ids = this.#deps.store.addQuestion(threadId, text, selection && this.#keep(bookId, selection));
    this.#publish(threadId, { type: "message", message: this.#deps.store.message(ids.userMessageId) });
    this.#start(thread, ids.assistantMessageId);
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
    this.#deps.store.update(messageId, { text: "", status: "streaming", error: null, citations: [] });
    this.#start(thread, messageId);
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
    if (running?.messageId === message.id) return { ...message, text: running.text };
    return { ...message, status: "interrupted", error: { code: "stream_interrupted", message: "WL 关闭时回答还没有完成。", retryable: true } };
  }

  #start(thread: Thread, messageId: string): void {
    const running: Running = { thread, messageId, text: "", citations: [], abort: new AbortController(), unsaved: null, ended: Promise.resolve() };
    this.#running.set(thread.id, running);
    this.#publish(thread.id, { type: "message", message: this.#current(this.#deps.store.message(messageId)) });
    running.ended = this.#answer(running);
  }

  async #answer(running: Running): Promise<void> {
    const { thread } = running;
    const began = performance.now();
    let first: number | null = null;
    let usage: Usage | null = null;
    let failure: unknown = null;
    try {
      await this.#turn(running.abort.signal);
      try {
        usage = await this.#write(running, () => { first ??= Math.round(performance.now() - began); });
      } finally {
        this.#release();
      }
      if (!running.text.trim()) throw new WlError("model", "empty_answer", "模型没有写出回答，请重试。", { retryable: true });
    } catch (error) {
      failure = running.unsaved ?? (running.abort.signal.aborted ? stopped() : error);
    }
    const error = failure === null ? null : this.#explain(failure);
    const outcome = !error ? "done" : running.text || error.code === "stopped" ? "interrupted" : "failed";
    this.#finish(running, { text: running.text, status: outcome, error, citations: running.citations });
    this.#deps.log("answer", {
      kind: thread.kind, outcome, code: error?.code ?? null, ms: Math.round(performance.now() - began), first_ms: first,
      input: usage?.input ?? null, cached: usage?.cached ?? null, output: usage?.output ?? null,
    });
  }

  /** Asks the model and passes its words on as they come. Returns when the answer is complete. */
  async #write(running: Running, onWords: () => void): Promise<Usage> {
    const { request, refs } = buildContext(this.#contextOf(running));
    let held = "";
    let timer: NodeJS.Timeout | null = null;
    const add = (raw: string) => {
      const { text, citations } = resolveCitations(raw, refs);
      if (!text) return;
      running.text += text;
      running.citations.push(...citations.filter(({ ref }) => !running.citations.some((known) => known.ref === ref)));
      this.#publish(running.thread.id, { type: "delta", messageId: running.messageId, text });
      timer ??= setTimeout(() => { timer = null; this.#save(running); }, this.#deps.saveEveryMs ?? 500);
    };
    try {
      for await (const event of this.#deps.models.stream({ ...request, signal: running.abort.signal })) {
        if (event.type === "done") {
          add(held);
          return event.usage;
        }
        onWords();
        const [ready, rest] = splitUnfinished(held + event.text);
        held = rest;
        add(ready);
      }
      throw new WlError("network", "stream_interrupted", "回答到一半断开了，请重试。", { retryable: true });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  #contextOf({ thread, messageId }: Running): ContextInput {
    const { store, library } = this.#deps;
    const section = library.getSection(thread.sectionId);
    const all = store.messages(thread.id);
    const at = all.findIndex((message) => message.id === messageId) - 1;
    const question = all[at];
    if (!question) throw new Error("an answer without a question");
    const before = all.slice(0, at);
    const origin = thread.origin;
    // Only the picture picked last is sent, so only that one is read.
    const pictured = [question, ...before.toReversed()].find((message) => message.selection)?.selection ?? (origin && "selection" in origin ? origin.selection : null);
    const picked = (selection: Message["selection"]) => selection && store.picked(selection.id, selection.id === pictured?.id);
    const past = (messages: Message[]): PastTurn[] => messages.filter((message) => message.text.trim() && message.status !== "streaming")
      .map((message) => ({ role: message.role, text: message.text, picked: picked(message.selection), pages: message.citations.map(({ page }) => page) }));
    const main = thread.kind === "side" ? store.mainThread(section.id) : null;
    const start = origin && "selection" in origin ? picked(origin.selection) : null;
    return {
      kind: thread.kind, title: section.title, blocks: this.#deps.blocks(section.bookId, section.startPage, section.endPage),
      origin: start ? { picked: start } : origin && "quote" in origin ? { quote: origin.quote } : null,
      history: past(before), question: { text: question.text, picked: picked(question.selection) },
      mainTail: main ? past(store.messages(main.id)).slice(-MAIN_TAIL_MESSAGES) : [], budgetChars: BUDGET_CHARS,
    };
  }

  /** Runs from a timer, where nobody can catch a failure: it ends the answer instead. */
  #save(running: Running): void {
    try {
      this.#deps.store.update(running.messageId, { text: running.text, status: "streaming", error: null, citations: running.citations });
    } catch (error) {
      running.unsaved = error instanceof WlError ? error : new WlError("logic", "internal", "保存回答时出错，请重试。", { cause: error });
      running.abort.abort();
    }
  }

  #finish(running: Running, ending: Pick<Message, "text" | "status" | "error" | "citations">): void {
    const { thread, messageId } = running;
    let shown = ending;
    try {
      this.#deps.store.update(messageId, ending);
    } catch (error) {
      shown = { ...ending, status: "interrupted", error: this.#explain(error) };
    }
    this.#running.delete(thread.id);
    this.#publish(thread.id, { type: "message", message: { ...this.#deps.store.message(messageId), ...shown } });
  }

  #explain(error: unknown): NonNullable<Message["error"]> {
    if (error instanceof WlError) return { code: error.code, message: error.message, retryable: error.retryable };
    this.#deps.log("answer_crashed", error instanceof Error ? { name: error.name, at: framesOf(error) } : {});
    return { code: "internal", message: "程序内部错误，详情见运行 WL 的窗口。", retryable: false };
  }

  #publish(threadId: string, event: StudyEvent): void {
    this.#listeners.get(threadId)?.forEach((listener) => listener(event));
  }

  /** Waits until fewer than MAX_ANSWERS are being written. */
  async #turn(signal: AbortSignal): Promise<void> {
    if (this.#active < MAX_ANSWERS) { this.#active += 1; return; }
    await new Promise<void>((resolve, reject) => {
      const leave = () => {
        this.#waiting.splice(this.#waiting.indexOf(go), 1);
        reject(stopped());
      };
      const go = () => { signal.removeEventListener("abort", leave); resolve(); };
      this.#waiting.push(go);
      signal.addEventListener("abort", leave, { once: true });
    });
  }

  #release(): void {
    const next = this.#waiting.shift();
    if (next) next();   // the place is handed on, so the count stays
    else this.#active -= 1;
  }
}

const stopped = () => new WlError("logic", "stopped", "已停止。");
