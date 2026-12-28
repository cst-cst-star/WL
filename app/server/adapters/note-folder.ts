/** The folder of the learner's notes app. Nothing else in WL touches it, and no tool of the AI leads here. */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { FolderFile, FolderFound } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import { contentOf, follow, hashOf, isSafePart, MAX_BYTES } from "./files.ts";

const MAX_PATH = 400;
const MAX_FOUND = 50;
/** A folder larger than this is searched only in part, so that nobody waits for long. */
const MAX_LOOKED = 20_000;
/** What Windows answers while a virus scanner or a sync client holds a file. */
const HELD = new Set(["EPERM", "EBUSY", "EACCES"]);
/** How long a search may go on, for folders on slow drives. */
const SEARCH_MS = 5000;
/** How long a drive may take to say whether the folder is there. */
const ANSWER_MS = 3000;
const PATIENCE_MS = 1000;
const PAUSE_MS = 60;

/** Finds the learner's folder. It may be on a drive that is slow or gone, so it is always asked for without blocking. */
export class NoteFolders {
  readonly #dataDir: string;
  /** Questions a drive has not answered yet, so that asking again does not pile up more of them. */
  readonly #asked = new Map<string, Promise<string | null>>();

  constructor(dataDir: string) { this.#dataDir = dataDir; }

  /** The real place of a folder the learner has typed. */
  async check(typed: string): Promise<string> {
    const folder = typed.trim();
    if (!path.isAbsolute(folder)) throw bad("请填完整路径，例如 D:\\Obsidian\\学习。");
    const real = await this.#realPlace(folder);
    if (real === null) throw bad("找不到这个文件夹。");
    return this.#apart(real);
  }

  /** The folder chosen before, if it is there and still lies apart from WL's data. */
  async open(folder: string): Promise<NoteFolder> {
    const real = await this.#realPlace(folder);
    if (real === null) throw gone();
    return new NoteFolder(this.#apart(real));
  }

  /** Null when it is no folder, or does not answer in time. */
  async #realPlace(folder: string): Promise<string | null> {
    const asked = this.#asked.get(folder) ?? realFolder(folder).finally(() => this.#asked.delete(folder));
    this.#asked.set(folder, asked);
    const real = await within(ANSWER_MS, asked);
    return real === LATE ? null : real;
  }

  /** The folder must not hold WL's data nor lie in it, or the AI's workspace could be reached through it. */
  #apart(real: string): string {
    const data = fs.existsSync(this.#dataDir) ? fs.realpathSync.native(this.#dataDir) : path.resolve(this.#dataDir);
    if (holds(real, data) || holds(data, real)) throw bad("不能用 WL 存放数据的文件夹，也不能用包含它的文件夹。");
    return real;
  }
}

export class NoteFolder {
  readonly #folder: string;
  readonly #rename: (from: string, to: string) => void;

  constructor(folder: string, rename: (from: string, to: string) => void = (from, to) => { fs.renameSync(from, to); }) {
    this.#folder = folder;
    this.#rename = rename;
  }

  /** The Markdown files whose path has all of the words, and every folder. `more`: not all could be listed. */
  async find(words: string): Promise<FolderFound> {
    this.#mustExist();
    const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
    const files: string[] = [];
    const folders: string[] = [];
    const end = performance.now() + SEARCH_MS;
    let left = MAX_LOOKED;
    let more = false;
    const waiting = [""];
    for (let at = waiting.shift(); at !== undefined && left >= 0; at = waiting.shift()) {
      let entries: fs.Dirent[] | typeof LATE;
      try {
        entries = await within(Math.max(0, end - performance.now()), fs.promises.readdir(path.join(this.#folder, at), { withFileTypes: true }));
      } catch (error) {
        if (!at) throw failed(error);
        more = true;   // one folder that may not be read does not end the search
        continue;
      }
      if (entries === LATE) {
        if (!at) throw gone();
        more = true;
        break;
      }
      for (const entry of entries) {
        if (--left < 0) { more = true; break; }
        if (entry.name.startsWith(".") || !isSafePart(entry.name)) continue;
        const name = at ? `${at}/${entry.name}` : entry.name;
        if (name.length > MAX_PATH) more = true;
        else if (entry.isDirectory()) { folders.push(name); waiting.push(name); }
        else if (entry.isFile() && isMarkdown(name) && wanted.every((word) => name.toLowerCase().includes(word))) files.push(name);
      }
    }
    return { files: files.toSorted().slice(0, MAX_FOUND), folders: folders.toSorted(), more: more || files.length > MAX_FOUND };
  }

  /**
   * The path as the drive writes it, as far as it is there: on Windows "a.md" and "A.md" are one file, elsewhere they are
   * two. Fails for a path that cannot be used.
   */
  place(name: string): string {
    const parts = this.#locate(name).path.split("/");
    return reading(() => {
      for (let there = parts.length; there > 0; there--) {
        const file = path.join(this.#folder, ...parts.slice(0, there));
        if (fs.existsSync(file)) return [...path.relative(this.#folder, fs.realpathSync.native(file)).split(path.sep), ...parts.slice(there)].join("/");
      }
      return parts.join("/");
    });
  }

  /** Null when there is no such file. */
  read(name: string): FolderFile | null {
    const at = this.#locate(name);
    const content = reading(() => (fs.statSync(at.file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES ? "large" : contentOf(at.file));
    if (content === "large") throw new WlError("data", "file_too_large", `笔记文件夹里的 ${at.path} 超过 2 MB，WL 不处理这么大的笔记。`);
    if (!content) return null;
    try {
      return { path: at.path, version: hashOf(content), text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content) };
    } catch (cause) {
      throw new WlError("data", "file_not_text", `笔记文件夹里的 ${at.path} 不是 UTF-8 文字，WL 读不了。`, { cause });
    }
  }

  /** The version of a file, null when there is none. One that is too large gets a stand-in, which changes when it does. */
  versionOf(name: string): string | null {
    const { file } = this.#locate(name);
    return reading(() => {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return null;
      const content = stat.size > MAX_BYTES ? Buffer.from(`too large: ${stat.size}, ${stat.mtimeMs}`) : contentOf(file);
      return content && hashOf(content);
    });
  }

  /** Puts `text` in the place of the version `expected`, null for a file that is not there yet. Returns the new version. */
  async replace(name: string, text: string, expected: string | null): Promise<string> {
    const at = this.#locate(name);
    const bytes = Buffer.from(text);
    if (bytes.length > MAX_BYTES) throw new WlError("data", "file_too_large", "这一页超过 2 MB，写不过去。");
    if (this.versionOf(name) !== expected) throw changed(at.path);
    const partial = path.join(path.dirname(at.file), `.${randomUUID()}.partial`);
    try {
      fs.mkdirSync(path.dirname(at.file), { recursive: true });
      fs.writeFileSync(partial, bytes);
      const end = performance.now() + PATIENCE_MS;
      for (;;) {
        if (this.versionOf(name) !== expected) throw changed(at.path);   // directly before, also after every wait
        try {
          this.#rename(partial, at.file);
          return hashOf(bytes);
        } catch (error) {
          if (!HELD.has(codeOf(error))) throw error;
          if (performance.now() > end) throw new WlError("resource", "folder_file_busy", `${at.path} 正被别的程序占用，写不进去。等一下再试。`, { retryable: true, cause: error });
        }
        await sleep(PAUSE_MS);
      }
    } catch (error) {
      throw error instanceof WlError ? error : failed(error);
    } finally {
      fs.rmSync(partial, { force: true });
    }
  }

  #mustExist(): void {
    if (!isFolder(this.#folder)) throw gone();
  }

  #locate(name: string): { path: string; file: string } {
    const parts = name.split(/[/\\]/);
    const usable = name.length <= MAX_PATH && isMarkdown(name) && parts.every((part) => isSafePart(part) && !part.startsWith("."));
    if (!usable) throw outside(name);
    this.#mustExist();
    const file = reading(() => follow(this.#folder, parts));
    if (file === null) throw outside(name);
    return { path: parts.join("/"), file };
  }
}

/** Whether two paths, as `place` gives them, are one file. A file that is not there has no spelling of its own to go by. */
export const samePlace = (a: string, b: string, system: string = process.platform): boolean =>
  a === b || (["win32", "darwin"].includes(system) && a.toLowerCase() === b.toLowerCase());

const isMarkdown = (name: string) => /[^/\\]\.md$/i.test(name);

function isFolder(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;   // whatever the reason, it cannot be used
  }
}

/** Whether `inner` is `outer` or lies in it. */
function holds(outer: string, inner: string): boolean {
  const way = path.relative(outer, inner);
  return way !== ".." && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way);
}

async function realFolder(folder: string): Promise<string | null> {
  try {
    const real = await fs.promises.realpath(folder);
    return (await fs.promises.stat(real)).isDirectory() ? real : null;
  } catch {
    return null;   // whatever the reason, it cannot be used
  }
}

const LATE = Symbol("late");
/** What `work` comes to, or LATE. The work itself cannot be stopped. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | typeof LATE> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => { resolve(LATE); }, ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

function reading<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw error instanceof WlError ? error : failed(error);
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
const bad = (why: string) => new WlError("data", "bad_note_folder", why);
const gone = () => new WlError("resource", "note_folder_missing", "打不开笔记文件夹。它可能被移走了，或者所在的磁盘没有连上。", { retryable: true });
const outside = (name: string) => new WlError("data", "outside_note_folder", `不能用这个位置：${JSON.stringify(name.slice(0, 80))}。只能是笔记文件夹里的 .md 文件，例如 网络/ARP.md。`);
const changed = (name: string) => new WlError("logic", "folder_file_changed", `笔记文件夹里的 ${name} 和 WL 记得的不一样。`);
const failed = (cause: unknown) => new WlError("resource", "note_folder_failed", "读写笔记文件夹时出错，请检查权限和磁盘空间。", { retryable: true, cause });
