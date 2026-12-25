import fs from "node:fs";
import { pageLines } from "../adapters/pdf.ts";
import { WlError } from "../errors.ts";
import { blocksFromLines } from "./native-text.ts";
import type { PageParser } from "./queue.ts";

/** Books with embedded text are read directly; only scanned books need MinerU. */
export function pageParser(mineru: PageParser): PageParser {
  return async (book, first, last, signal) => {
    await fs.promises.access(book.path, fs.constants.R_OK).catch((cause: unknown) => {
      throw new WlError("resource", "book_file_missing", `找不到教材文件：${book.path}。如果移动过它，请从新位置重新导入一次，进度会保留。`, { cause });
    });
    if (book.kind === "scanned") return mineru(book, first, last, signal);
    return (await pageLines(book.path, first, last)).flatMap((lines, i) => blocksFromLines(lines, first + i));
  };
}
