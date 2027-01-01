import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Folder, ShelfBook, type Shelf } from "../../shared/contracts.ts";
import { transaction } from "../db.ts";
import { WlError } from "../errors.ts";
import { BOOK } from "./store.ts";

const BY_NAME = new Intl.Collator("zh-CN", { numeric: true });

const changedElsewhere = () => new WlError("logic", "shelf_changed", "书架已经在别处改过了，这次没有改动。请看过最新的书架再试。");

// SQLite's NOCASE knows only ASCII letters and nothing about full-width ones, so names are compared here.
const nameKey = (name: string) => name.normalize("NFKC").trim().toLowerCase();

/**
 * Which book is in which folder. Folders group books inside WL only: no file on disk is touched.
 * A change says what the learner saw and is refused when that is no longer so, as another tab may have changed it.
 */
export class ShelfStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  shelf(): Shelf {
    return {
      folders: this.#folders().sort((a, b) => BY_NAME.compare(a.name, b.name)),
      books: ShelfBook.array().parse(this.#db.prepare(`SELECT ${BOOK}, folder_id AS folderId FROM books ORDER BY added_at, id`).all()),
    };
  }

  folder(id: string): Folder {
    const row = this.#db.prepare("SELECT id, name FROM folders WHERE id = ?").get(id);
    if (!row) throw new WlError("data", "folder_missing", "这个文件夹已经不在了。");
    return Folder.parse(row);
  }

  addFolder(name: string): Folder {
    return transaction(this.#db, () => {
      this.#checkFree(name);
      const folder = { id: randomUUID(), name };
      this.#db.prepare("INSERT INTO folders (id, name) VALUES (?, ?)").run(folder.id, folder.name);
      return folder;
    });
  }

  /** `seen`: the old name as shown. */
  renameFolder(id: string, name: string, seen: string): Folder {
    return transaction(this.#db, () => {
      if (this.folder(id).name !== seen) throw changedElsewhere();
      this.#checkFree(name, id);
      this.#db.prepare("UPDATE folders SET name = ? WHERE id = ?").run(name, id);
      return { id, name };
    });
  }

  /** `seen`: the name and the books the learner was told of. Their order does not matter. */
  removeFolder(id: string, seen: { name: string; bookIds: string[] }): void {
    transaction(this.#db, () => {
      const { name } = this.folder(id);
      const inside = this.#db.prepare("SELECT id FROM books WHERE folder_id = ?").all(id).map((row) => String(row.id));
      const same = name === seen.name && inside.length === seen.bookIds.length && inside.every((book) => seen.bookIds.includes(book));
      if (!same) throw changedElsewhere();
      this.#db.prepare("DELETE FROM folders WHERE id = ?").run(id);
    });
  }

  /** `seen`: the folder the book was shown in. Only the import leaves it out: it moves the book from wherever it is. */
  moveBook(bookId: string, folderId: string | null, seen?: string | null): void {
    transaction(this.#db, () => {
      const book = this.#db.prepare("SELECT folder_id AS folderId FROM books WHERE id = ?").get(bookId);
      if (!book) throw new WlError("data", "book_missing", "找不到这本书。");
      if (folderId !== null) this.folder(folderId);
      if (seen !== undefined && book.folderId !== seen && book.folderId !== folderId) throw changedElsewhere();
      this.#db.prepare("UPDATE books SET folder_id = ? WHERE id = ?").run(folderId, bookId);
    });
  }

  #folders(): Folder[] {
    return Folder.array().parse(this.#db.prepare("SELECT id, name FROM folders").all());
  }

  /** `own`: the folder being renamed, which may keep its name in another case or width. */
  #checkFree(name: string, own?: string): void {
    const taken = this.#folders().find((f) => f.id !== own && nameKey(f.name) === nameKey(name));
    if (taken) throw new WlError("data", "folder_name_taken", `已经有叫“${taken.name}”的文件夹了。`);
  }
}
