import type { Book } from "../../shared/contracts.ts";
import { pageLines } from "../adapters/pdf.ts";
import { blocksFromLines } from "./native-text.ts";
import type { PageParser } from "./queue.ts";

/** `fileOf` gives the verified path of a book. Books with embedded text are read directly; only scanned ones need MinerU. */
export function pageParser(mineru: PageParser, fileOf: (book: Book) => Promise<string>): PageParser {
  return async (book, first, last, signal) => {
    const file = await fileOf(book);
    if (book.kind === "scanned") return mineru({ ...book, path: file }, first, last, signal);
    return (await pageLines(file, first, last)).flatMap((lines, i) => blocksFromLines(lines, first + i));
  };
}
