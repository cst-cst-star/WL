import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { Message, SelectionInfo, Thread, type SelectionInput } from "../../shared/contracts.ts";
import { saving, transaction } from "../db.ts";
import { WlError } from "../errors.ts";
import type { Picked } from "../tutor/context.ts";

const SELECTION = "s.id AS sId, s.page AS sPage, s.text AS sText, s.has_image AS sHasImage";
const THREADS = `SELECT t.id, t.section_id AS sectionId, t.kind, t.message_id AS messageId, t.quote, ${SELECTION}
  FROM threads t LEFT JOIN selections s ON s.id = t.selection_id`;
const MESSAGES = `SELECT m.id, m.thread_id AS threadId, m.ord AS "order", m.role, m.text, m.status, m.error, m.citations, ${SELECTION}
  FROM messages m LEFT JOIN selections s ON s.id = m.selection_id`;
const PNG_URL = "data:image/png;base64,";
const PickedRow = z.object({ page: z.number(), text: z.string(), blockIds: z.string(), hasImage: z.number() });

type Row = Record<string, unknown>;
type Ending = Pick<Message, "text" | "status" | "error" | "citations">;
export type NewOrigin = { selectionId: string } | { messageId: string; quote: string };

/** Conversations in the database; the pictures of selections lie beside it as files. */
export class StudyStore {
  readonly #db: DatabaseSync;
  readonly #imageDir: string;

  constructor(db: DatabaseSync, imageDir: string) {
    this.#db = db;
    this.#imageDir = imageDir;
  }

  mainThread(sectionId: string): Thread | null {
    const row = this.#db.prepare(`${THREADS} WHERE t.section_id = ? AND t.kind = 'main'`).get(sectionId);
    return row ? toThread(row) : null;
  }

  sides(sectionId: string): Thread[] {
    return this.#db.prepare(`${THREADS} WHERE t.section_id = ? AND t.kind = 'side' ORDER BY t.ord`).all(sectionId).map(toThread);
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

  /** Stores a question together with the empty answer that is about to be written. */
  addQuestion(threadId: string, text: string, selectionId: string | null): { userMessageId: string; assistantMessageId: string } {
    const ids = { userMessageId: randomUUID(), assistantMessageId: randomUUID() };
    write(() => transaction(this.#db, () => {
      const next = Number(this.#db.prepare("SELECT COALESCE(MAX(ord) + 1, 0) AS next FROM messages WHERE thread_id = ?").get(threadId)?.next);
      const insert = this.#db.prepare("INSERT INTO messages (id, thread_id, ord, role, text, selection_id, status) VALUES (?, ?, ?, ?, ?, ?, ?)");
      insert.run(ids.userMessageId, threadId, next, "user", text, selectionId, "done");
      insert.run(ids.assistantMessageId, threadId, next + 1, "assistant", "", null, "streaming");
    }));
    return ids;
  }

  update(messageId: string, { text, status, error, citations }: Ending): void {
    write(() => this.#db.prepare("UPDATE messages SET text = ?, status = ?, error = ?, citations = ? WHERE id = ?")
      .run(text, status, error && JSON.stringify(error), JSON.stringify(citations), messageId));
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
    const { page, text, blockIds, hasImage } = this.#selection(selectionId);
    const image = withImage && hasImage ? PNG_URL + this.image(selectionId).toString("base64") : null;
    return { page, text, blockIds: z.array(z.string()).parse(JSON.parse(blockIds)), image };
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
    const row = this.#db.prepare("SELECT page, text, block_ids AS blockIds, has_image AS hasImage FROM selections WHERE id = ?").get(id);
    if (!row) throw new WlError("data", "selection_missing", "找不到选中的内容，请重新选择。");
    return PickedRow.parse(row);
  }

  /** Only for an id that is in the database, so it cannot point outside the folder. */
  #imageFile(selectionId: string): string { return path.join(this.#imageDir, `${selectionId}.png`); }
}

const write = <T>(work: () => T): T => saving(work, "再试一次");

const toSelection = ({ sId, sPage, sText, sHasImage }: Row): SelectionInfo | null =>
  sId === null ? null : SelectionInfo.parse({ id: sId, page: sPage, text: sText, hasImage: sHasImage === 1 });

function toThread(row: Row): Thread {
  const selection = toSelection(row);
  const origin = selection ? { selection } : row.messageId === null ? null : { messageId: row.messageId, quote: row.quote };
  return Thread.parse({ id: row.id, sectionId: row.sectionId, kind: row.kind, origin });
}

const parsed = (value: unknown): unknown => typeof value === "string" ? JSON.parse(value) : value;
const toMessage = (row: Row): Message =>
  Message.parse({ ...row, selection: toSelection(row), error: parsed(row.error), citations: parsed(row.citations) });
