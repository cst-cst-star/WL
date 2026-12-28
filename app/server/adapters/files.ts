/** What every adapter that touches files of the learner or the AI needs: safe names, bounded reading, versions. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MAX_BYTES = 2 * 1024 * 1024;
/** Names Windows gives to devices, or reads as something else than the file they seem to be. Refused everywhere, so that a folder can be moved. */
const UNSAFE = /[<>:"|?*\p{Cc}]|[. ]$|^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;

/** Whether one part of a path can be used on every system, and leads nowhere else. */
export const isSafePart = (part: string): boolean => part !== "" && part !== ".." && !UNSAFE.test(part);

/** Where safe parts lead inside a folder. Null when a link or a file lies on the way, so that it could be somewhere else. */
export function follow(folder: string, parts: string[]): string | null {
  let file = folder;
  for (const [i, part] of parts.entries()) {
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return path.join(folder, ...parts);
    if (stat.isSymbolicLink() || (i < parts.length - 1 && !stat.isDirectory())) return null;
  }
  return file;
}

/** Asked before reading, so that a huge file is never loaded. */
export const sizeOf = (file: string): number => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;

export function contentOf(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (["ENOENT", "EISDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

export const hashOf = (content: Buffer): string => createHash("sha256").update(content).digest("hex");
