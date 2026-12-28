/** The only place the AI can change: one folder per book. The learner's notes lie in it too. */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FileRef } from "../../shared/contracts.ts";
import { saving } from "../db.ts";
import { WlError } from "../errors.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_NAME = 150;
/** Names Windows gives to devices, or reads as something else than the file they seem to be. Refused everywhere, so that a workspace can be moved. */
const UNSAFE = /[<>:"|?*\p{Cc}]|[. ]$|^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;

export interface Workspace {
  readonly folder: string;
  /** Names use "/". Links are left out. */
  list(): { name: string; bytes: number }[];
  read(name: string): string;
  write(name: string, content: string): FileRef;
  /** The file as it is now, kept for good. Null when there is no such file. */
  freeze(name: string): FileRef | null;
  /** The file as it is now, down to the mark some files begin with. Null when there is none. */
  current(name: string): { name: string; version: string; text: string } | null;
  /** The version a file has now, without keeping it. Null when there is none. One that is too large gets a stand-in, which changes when it does. */
  versionOf(name: string): string | null;
  /** Like write, but the new text is not kept as a version. Returns the version it would be. */
  save(name: string, content: string): string;
  /** Keeps a text that is in no file. */
  keep(content: string): string;
  rename(from: string, to: string): void;
  remove(name: string): void;
}
/** Whether a name can be used for a file on every system. */
export const isSafeName = (name: string): boolean => name.length <= MAX_NAME && name.split(/[/\\]/).every((part) => part && part !== ".." && !UNSAFE.test(part));

export class Workspaces {
  readonly #root: string;
  readonly #versions: string;

  constructor(root: string, versionsDir: string) {
    this.#root = root;
    this.#versions = versionsDir;
  }

  /** `bookId` is WL's own id, never a name from outside. */
  of(bookId: string): Workspace { return new Folder(path.join(this.#root, bookId), (content) => this.#keep(content)); }

  version(version: string): Buffer | null {
    return FileRef.shape.version.safeParse(version).success ? contentOf(path.join(this.#versions, version)) : null;
  }

  #keep(content: Buffer): string {
    const version = hashOf(content);
    const file = path.join(this.#versions, version);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(this.#versions, { recursive: true });
      const partial = `${file}.${randomUUID()}`;   // a version must never be there by half
      fs.writeFileSync(partial, content);
      fs.renameSync(partial, file);
    }
    return version;
  }
}

class Folder implements Workspace {
  readonly folder: string;
  readonly #keep: (content: Buffer) => string;

  constructor(folder: string, keep: (content: Buffer) => string) {
    this.folder = folder;
    this.#keep = keep;
  }

  list() {
    this.#refuseLink();
    if (!fs.existsSync(this.folder)) return [];
    return fs.readdirSync(this.folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).flatMap((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const name = path.relative(this.folder, file).split(path.sep).join("/");
      return this.#exists(name) ? [{ name, bytes: fs.statSync(file).size }] : [];
    }).toSorted((a, b) => a.name < b.name ? -1 : 1);
  }

  read(name: string): string {
    const { file } = this.#locate(name);
    if (sizeOf(file) > MAX_BYTES) throw tooLarge();
    const content = contentOf(file);
    if (!content) throw new WlError("data", "workspace_file_missing", `工作区里没有这个文件：${name}`);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(content);
    } catch (cause) {
      throw notText(name, cause);
    }
  }

  current(name: string) {
    const at = this.#locate(name);
    if (sizeOf(at.file) > MAX_BYTES) throw tooLarge();
    const content = contentOf(at.file);
    if (!content) return null;
    try {
      return { name: at.name, version: hashOf(content), text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content) };
    } catch (cause) {
      throw notText(name, cause);
    }
  }

  versionOf(name: string): string | null {
    const at = this.#exists(name);
    const stat = at && fs.statSync(at.file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return null;
    const content = stat.size > MAX_BYTES ? Buffer.from(`too large: ${stat.size}, ${stat.mtimeMs}`) : contentOf(at?.file ?? "");
    return content && hashOf(content);
  }

  write(name: string, content: string): FileRef {
    return this.#put(name, content, (at, bytes) => ({ name: at, version: this.#keep(bytes) }));
  }

  save(name: string, content: string): string { return this.#put(name, content, (_at, bytes) => hashOf(bytes)); }

  keep(content: string): string {
    const bytes = Buffer.from(content);
    if (bytes.length > MAX_BYTES) throw tooLarge();
    return saving(() => this.#keep(bytes), "再试一次");
  }

  rename(from: string, to: string): void {
    const source = this.#locate(from).file;
    const target = this.#locate(to).file;
    saving(() => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(source, target);
    }, "再试一次");
  }

  remove(name: string): void {
    const { file } = this.#locate(name);
    saving(() => fs.rmSync(file, { force: true }), "再试一次");
  }

  /** `first` runs before the file changes: a version that cannot be kept must not leave a change nobody can take back. */
  #put<T>(name: string, content: string, first: (name: string, bytes: Buffer) => T): T {
    const at = this.#locate(name);
    const bytes = Buffer.from(content);
    if (bytes.length > MAX_BYTES) throw tooLarge();
    if (fs.existsSync(at.file) && !fs.statSync(at.file).isFile()) throw refused(name);
    return saving(() => {
      const result = first(at.name, bytes);
      fs.mkdirSync(path.dirname(at.file), { recursive: true });
      // Replaced, not changed in place: the old file may be shared with another folder (a hard link).
      const partial = path.join(path.dirname(at.file), `.${randomUUID()}.partial`);
      try {
        fs.writeFileSync(partial, bytes);
        fs.renameSync(partial, at.file);
      } finally {
        fs.rmSync(partial, { force: true });
      }
      return result;
    }, "再试一次");
  }

  freeze(name: string): FileRef | null {
    const at = this.#exists(name);
    const content = at && sizeOf(at.file) <= MAX_BYTES ? contentOf(at.file) : null;
    return at && content ? { name: at.name, version: saving(() => this.#keep(content), "再试一次") } : null;
  }

  /** Everything below would lie somewhere else. */
  #refuseLink(): void {
    for (const folder of [path.dirname(this.folder), this.folder]) {
      if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) throw new WlError("data", "workspace_is_link", "工作区的文件夹是一个链接，不能使用。");
    }
  }

  #exists(name: string): { name: string; file: string } | null {
    try {
      const at = this.#locate(name);
      return fs.existsSync(at.file) ? at : null;
    } catch (error) {
      if (error instanceof WlError) return null;
      throw error;
    }
  }

  /** Where a name leads. Anything that could lie outside the folder is refused, links included. */
  #locate(name: string): { name: string; file: string } {
    const parts = name.replace(/^\.[/\\]/, "").split(/[/\\]/);
    if (!isSafeName(name.replace(/^\.[/\\]/, ""))) throw refused(name);
    this.#refuseLink();
    let file = this.folder;
    for (const [i, part] of parts.entries()) {
      file = path.join(file, part);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return { name: parts.join("/"), file: path.join(this.folder, ...parts) };
      if (stat.isSymbolicLink() || (i < parts.length - 1 && !stat.isDirectory())) throw refused(name);
    }
    return { name: parts.join("/"), file };
  }
}

/** Asked before reading, so that a huge file is never loaded. */
const sizeOf = (file: string): number => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;

function contentOf(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (["ENOENT", "EISDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

const refused = (name: string) => new WlError("data", "outside_workspace",
  `不能用这个文件名：${JSON.stringify(name.slice(0, 80))}。只能用工作区里的相对路径，例如 arp.html 或 图/arp.html。`);
const hashOf = (content: Buffer): string => createHash("sha256").update(content).digest("hex");
const notText = (name: string, cause: unknown) => new WlError("data", "file_not_text", `这个文件不是文字：${name}`, { cause });
const tooLarge = () => new WlError("data", "file_too_large", "文件超过 2 MB，请写小一些。");
