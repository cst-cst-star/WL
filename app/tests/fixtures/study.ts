import path from "node:path";
import { onTestFinished } from "vitest";
import type { Block, SelectionInput } from "../../shared/contracts.ts";
import { Workspaces } from "../../server/adapters/workspace.ts";
import { openDb } from "../../server/db.ts";
import type { WlError } from "../../server/errors.ts";
import { LibraryStore } from "../../server/library/store.ts";
import { StudyService } from "../../server/study/service.ts";
import { StudyStore } from "../../server/study/store.ts";
import type { ModelClient, ModelEvent, ModelRequest } from "../../server/tutor/model.ts";
import { makePdf } from "./make-pdf.ts";
import { tempDir, writeFile } from "./temp.ts";

/** One request the fake model received, answered by the test. */
export class Answering {
  readonly request: ModelRequest;
  readonly #events: (ModelEvent | WlError)[] = [];
  #wake = () => {};

  constructor(request: ModelRequest) { this.request = request; }

  say(text: string) { this.#push({ type: "delta", text }); }
  send(event: ModelEvent) { this.#push(event); }
  /** Runs one of the tools the request offers, as the adapter would. */
  use(name: string, input: unknown = {}) {
    const tool = this.request.tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`the request has no tool ${name}`);
    return tool.run(input);
  }
  round(input = 10) { this.#push({ type: "round", usage: { input, cached: 4, output: 2 } }); }
  done() { this.round(); this.#push({ type: "done", usage: { input: 10, cached: 4, output: 2 }, rounds: 1 }); }
  fail(error: WlError) { this.#push(error); }
  #push(event: ModelEvent | WlError) { this.#events.push(event); this.#wake(); }

  async *events(stopped: () => Error): AsyncGenerator<ModelEvent> {
    const { signal } = this.request;
    signal.addEventListener("abort", () => this.#wake(), { once: true });
    for (;;) {
      if (signal.aborted) throw stopped();
      const next = this.#events.shift();
      if (next instanceof Error) throw next;
      if (next) yield next;
      if (next?.type === "done") return;
      if (!next) await new Promise<void>((resolve) => { this.#wake = resolve; });
    }
  }
}

export const PNG = "data:image/png;base64,iVBORw0KGgo=";
export const picked = (over: Partial<SelectionInput> = {}): SelectionInput => ({ page: 1, bbox: [0, 0, 1, 1], blockIds: [], text: "选中的话", image: null, ...over });
export const settle = () => new Promise((done) => setTimeout(done, 5));

/** A book of two sections (pages 1–3 and 3–4: a section may begin in the middle of a page) and a model that answers when the test says so. */
export async function study(options: { saveEveryMs?: number } = {}) {
  const dir = tempDir();
  const db = openDb(path.join(dir, "wl.db"));
  onTestFinished(() => { if (db.isOpen) db.close(); });
  const library = new LibraryStore(db);
  const book = await library.importBook(writeFile(dir, "a.pdf", makePdf([{ lines: ["x"] }, { lines: ["y"] }, { lines: ["z"] }, { lines: ["w"] }], [{ title: "一", page: 1 }, { title: "二", page: 3 }])));
  const [section, other] = library.listSections(book.id);
  if (!section || !other) throw new Error("the sample book has two sections");
  const asked: Answering[] = [];
  const logged: string[] = [];
  const models = { async *stream(request: ModelRequest) {
    const answering = new Answering(request);
    asked.push(answering);
    yield* answering.events(() => new Error("aborted"));
  } } as unknown as ModelClient;
  const blocks = (bookId: string, first: number, last: number): Block[] => Array.from({ length: last - first + 1 }, (_, i) => (
    { id: `p${first + i}`, bookId, page: first + i, order: 0, type: "text", bbox: [0, 0, 1, 1], text: `第${first + i}页的正文`, parser: "fake" }));
  const store = new StudyStore(db, path.join(dir, "selections"));
  const workspaces = new Workspaces(path.join(dir, "workspaces"), path.join(dir, "file-versions"));
  const open = () => new StudyService({
    store, workspaces, library, blocks, models, saveEveryMs: options.saveEveryMs ?? 500,
    log: (event, fields = {}) => { logged.push(JSON.stringify({ event, ...fields })); },
  });
  const service = open();
  onTestFinished(() => service.stopAll());
  const texts = (at: number) => asked[at]?.request.turns.map((turn) => turn.text).join("\n") ?? "";
  return { dir, db, store, workspaces, library, book, section, other, asked, logged, service, open, texts };
}
