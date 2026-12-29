import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { BookSetting, Message, QuestionRow, SelectionInfo, Thread, type Quote, type SelectionInput } from "../../shared/contracts.ts";
import { saving, transaction } from "../db.ts";
import { WlError } from "../errors.ts";
import type { Picked } from "../tutor/request.ts";

const SELECTION = "s.id AS sId, s.page AS sPage, s.text AS sText, s.has_image AS sHasImage";
const THREADS = `SELECT t.id, t.section_id AS sectionId, t.kind, t.message_id AS messageId, t.quote, ${SELECTION}
  FROM threads t LEFT JOIN selections s ON s.id = t.selection_id`;
const MESSAGES = `SELECT m.id, m.thread_id AS threadId, m.ord AS "order", m.role, m.text, m.status, m.error, m.citations, m.steps, m.sources, m.files, m.usage, m.quoted_id AS quotedId, m.quote, ${SELECTION}
  FROM messages m LEFT JOIN selections s ON s.id = m.selection_id`;
const PNG_URL = "data:image/png;base64,";
const PickedRow = z.object({ page: z.number(), text: z.string(), hasImage: z.number() });

/** `about` and `from` of a side question belong to all of its messages. */
const QuestionPart = Message.pick({ id: true, threadId: true, role: true, text: true, status: true }).extend(QuestionRow.pick({ kind: true, order: true, about: true, from: true }).shape);
type QuestionPart = z.infer<typeof QuestionPart>;

type Row = Record<string, unknown>;
type Ending = Pick<Message, "text" | "status" | "error" | "citations" | "steps" | "sources" | "files" | "usage">;
export type NewOrigin = { selectionId: string } | Quote;

/** Conversations in the database; the pictures of selections lie beside it as files. */
export class StudyStore {
  readonly #db: DatabaseSync;
  readonly #imageDir: string;

  constructor(db: DatabaseSync, imageDir: string) {
    this.#db = db;
    this.#imageDir = imageDir;
  }

  setting(bookId: string): BookSetting {
    const row = this.#db.prepare("SELECT setting AS text, web_search AS webSearch FROM books WHERE id = ?").get(bookId);
    if (!row) throw bookMissing();
    return BookSetting.parse({ text: row.text, webSearch: row.webSearch === 1 });
  }

  saveSetting(bookId: string, { text, webSearch }: BookSetting): void {
    const { changes } = write(() => this.#db.prepare("UPDATE books SET setting = ?, web_search = ? WHERE id = ?").run(text, webSearch ? 1 : 0, bookId));
    if (!changes) throw bookMissing();
  }

  mainThread(sectionId: string): Thread | null {
    const row = this.#db.prepare(`${THREADS} WHERE t.section_id = ? AND t.kind = 'main'`).get(sectionId);
    return row ? toThread(row) : null;
  }

  /** Every conversation of a book in which something was asked, in the order they began. */
  pastConversations(bookId: string): { thread: Thread; sectionTitle: string; messages: Message[] }[] {
    return this.#db.prepare(`SELECT t.id, c.title FROM threads t JOIN sections c ON c.id = t.section_id
      WHERE c.book_id = ? AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id) ORDER BY t.rowid`).all(bookId)
      .map((row) => ({ thread: this.thread(String(row.id)), sectionTitle: String(row.title), messages: this.messages(String(row.id)) }));
  }

  thread(id: string): Thread {
    const row = this.#db.prepare(`${THREADS} WHERE t.id = ?`).get(id);
    if (!row) throw new WlError("data", "thread_missing", "找不到这个对话。");
    return toThread(row);
  }

  addThread(sectionId: string, kind: Thread["kind"], origin: NewOrigin | null): Thread {
    const id = randomUUID();
    const from = { selectionId: null, messageId: null, quote: null, ...origin };
    write(() => this.#db.prepare(`INSERT INTO threads (id, section_id, kind, ord, selection_id, message_id, quote)
      VALUES (?, ?, ?, (SELECT COALESCE(MAX(ord) + 1, 0) FROM threads WHERE section_id = ?), ?, ?, ?)`)
      .run(id, sectionId, kind, sectionId, from.selectionId, from.messageId, from.quote));
    return this.thread(id);
  }

  messages(threadId: string): Message[] {
    return this.#db.prepare(`${MESSAGES} WHERE m.thread_id = ? ORDER BY m.ord`).all(threadId).map(toMessage);
  }

  message(id: string): Message {
    const row = this.#db.prepare(`${MESSAGES} WHERE m.id = ?`).get(id);
    if (!row) throw new WlError("data", "message_missing", "找不到这条消息。");
    return toMessage(row);
  }

  /** Every message of a section in the order of asking, without the answers' texts. */
  questionParts(sectionId: string): QuestionPart[] {
    return this.#db.prepare(`SELECT m.id, m.thread_id AS threadId, t.kind, m.role, m.status, m.asked AS "order", CASE m.role WHEN 'user' THEN m.text ELSE '' END AS text,
        t.message_id AS "from", COALESCE(t.quote, m.quote) AS quote, s.page, s.text AS picked
      FROM messages m JOIN threads t ON t.id = m.thread_id LEFT JOIN selections s ON s.id = COALESCE(t.selection_id, m.selection_id)
      WHERE t.section_id = ? ORDER BY m.asked`).all(sectionId).map(({ quote, page, picked, ...row }) =>
      QuestionPart.parse({ ...row, about: quote !== null ? { quote } : page !== null ? { page, text: picked } : null }));
  }

  /** Stores a question together with the empty answer that is about to be written. */
  addQuestion(threadId: string, text: string, selectionId: string | null, quote: Quote | null, page: number | null, note: string | null): { userMessageId: string; assistantMessageId: string } {
    const ids = { userMessageId: randomUUID(), assistantMessageId: randomUUID() };
    write(() => transaction(this.#db, () => {
      const next = Number(this.#db.prepare("SELECT COALESCE(MAX(ord) + 1, 0) AS next FROM messages WHERE thread_id = ?").get(threadId)?.next);
      const insert = this.#db.prepare("INSERT INTO messages (id, thread_id, ord, role, text, selection_id, status, page, open_note, quoted_id, quote, asked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      const asked = Number(this.#db.prepare("SELECT COALESCE(MAX(asked) + 1, 1) AS next FROM messages").get()?.next);
      insert.run(ids.userMessageId, threadId, next, "user", text, selectionId, "done", page, note, quote?.messageId ?? null, quote?.quote ?? null, asked);
      insert.run(ids.assistantMessageId, threadId, next + 1, "assistant", "", null, "streaming", null, null, null, null, asked + 1);
    }));
    return ids;
  }

  /** The page of the book that was in view when a question was asked. */
  viewedPage(messageId: string): number | null {
    return z.number().nullable().parse(this.#db.prepare("SELECT page FROM messages WHERE id = ?").get(messageId)?.page ?? null);
  }

  /** The page of notes that was open then. */
  openNote(messageId: string): string | null {
    return z.string().nullable().parse(this.#db.prepare("SELECT open_note FROM messages WHERE id = ?").get(messageId)?.open_note ?? null);
  }

  update(messageId: string, { text, status, error, citations, steps, sources, files, usage }: Ending): void {
    write(() => this.#db.prepare("UPDATE messages SET text = ?, status = ?, error = ?, citations = ?, steps = ?, sources = ?, files = ?, usage = ? WHERE id = ?")
      .run(text, status, error && JSON.stringify(error), JSON.stringify(citations), JSON.stringify(steps), JSON.stringify(sources),
        JSON.stringify(files), usage && JSON.stringify(usage), messageId));
  }

  addSelection(bookId: string, { page, bbox, blockIds, text, image }: SelectionInput): string {
    const id = randomUUID();
    write(() => {
      if (image) {
        fs.mkdirSync(this.#imageDir, { recursive: true });
        fs.writeFileSync(this.#imageFile(id), Buffer.from(image.slice(PNG_URL.length), "base64"));
      }
      this.#db.prepare("INSERT INTO selections (id, book_id, page, bbox, block_ids, text, has_image) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, bookId, page, JSON.stringify(bbox), JSON.stringify(blockIds), text, image ? 1 : 0);
    });
    return id;
  }

  picked(selectionId: string, withImage: boolean): Picked {
    const { page, text, hasImage } = this.#selection(selectionId);
    const image = withImage && hasImage ? PNG_URL + this.image(selectionId).toString("base64") : null;
    return { page, text, image };
  }

  image(selectionId: string): Buffer {
    if (this.#selection(selectionId).hasImage) {
      try {
        return fs.readFileSync(this.#imageFile(selectionId));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    throw new WlError("data", "selection_missing", "找不到选中内容的截图，请重新框选。");
  }

  #selection(id: string) {
    const row = this.#db.prepare("SELECT page, text, has_image AS hasImage FROM selections WHERE id = ?").get(id);
    if (!row) throw new WlError("data", "selection_missing", "找不到选中的内容，请重新选择。");
    return PickedRow.parse(row);
  }

  /** Only for an id that is in the database, so it cannot point outside the folder. */
  #imageFile(selectionId: string): string { return path.join(this.#imageDir, `${selectionId}.png`); }
}

const write = <T>(work: () => T): T => saving(work, "再试一次");

const bookMissing = () => new WlError("data", "book_missing", "找不到这本书。");

const toSelection = ({ sId, sPage, sText, sHasImage }: Row): SelectionInfo | null =>
  sId === null ? null : SelectionInfo.parse({ id: sId, page: sPage, text: sText, hasImage: sHasImage === 1 });

function toThread(row: Row): Thread {
  const selection = toSelection(row);
  const origin = selection ? { selection } : row.messageId === null ? null : { messageId: row.messageId, quote: row.quote };
  return Thread.parse({ id: row.id, sectionId: row.sectionId, kind: row.kind, origin });
}

const parsed = (value: unknown): unknown => typeof value === "string" ? JSON.parse(value) : value;
const toMessage = ({ quotedId, quote, ...row }: Row): Message =>
  Message.parse({
    ...row, selection: toSelection(row), quote: quotedId === null ? null : { messageId: quotedId, quote }, error: parsed(row.error), citations: parsed(row.citations),
    steps: parsed(row.steps), sources: parsed(row.sources), files: parsed(row.files), usage: parsed(row.usage),
  });
