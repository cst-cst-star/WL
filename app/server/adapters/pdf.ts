/** Everything the server reads from a PDF itself: page count, bookmarks and embedded text. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getDocument, Util, VerbosityLevel, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { BookKind, OutlineItem, PositionedLine } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";

const SAMPLE_PAGES = 10;
const MIN_CHARACTERS = 20;
const PDFJS = path.dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")));
/** pdf.js joins this to a file name itself, and expects "/" at the end on every platform. */
const resource = (name: string) => `${path.join(PDFJS, name).replaceAll("\\", "/")}/`;

export async function inspectPdf(file: string): Promise<{ pageCount: number; kind: BookKind; outline: OutlineItem[] }> {
  return withPdf(file, async (pdf) => ({
    pageCount: pdf.numPages, kind: await kindOf(pdf), outline: await readOutline(pdf),
  }));
}

/** The text lines of pages `first`..`last`, one array per page, in the order the PDF stores them. */
export async function pageLines(file: string, first: number, last: number): Promise<PositionedLine[][]> {
  return withPdf(file, async (pdf) => {
    const pages: PositionedLine[][] = [];
    for (let n = first; n <= last; n++) pages.push(await linesOf(await pdf.getPage(n)));
    return pages;
  });
}

async function withPdf<T>(file: string, work: (pdf: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const head = Buffer.alloc(1024);
  const handle = await fs.promises.open(file).catch((cause: unknown) => {
    throw new WlError("data", "file_missing", `打不开这个文件：${file}`, { cause });
  });
  try {
    await handle.read(head, 0, head.length, 0);
  } finally {
    await handle.close();
  }
  if (!head.includes("%PDF-")) throw new WlError("data", "not_pdf", "这不是 PDF 文件。");

  const task = getDocument({
    url: pathToFileURL(file).href,   // read in ranges: a scanned book can be hundreds of megabytes
    disableAutoFetch: true, disableStream: true, verbosity: VerbosityLevel.ERRORS,
    cMapUrl: resource("cmaps"), standardFontDataUrl: resource("standard_fonts"), wasmUrl: resource("wasm"),
  });
  try {
    return await work(await task.promise);
  } catch (cause) {
    if (cause instanceof WlError) throw cause;
    if (cause instanceof Error && cause.name === "PasswordException") {
      throw new WlError("data", "pdf_password", "这个 PDF 有密码，请先去掉密码再导入。", { cause });
    }
    throw new WlError("data", "pdf_unreadable", "这个 PDF 已损坏或格式不受支持，无法读取。", { cause });
  } finally {
    await task.destroy();
  }
}

async function kindOf(pdf: PDFDocumentProxy): Promise<BookKind> {
  const count = Math.min(SAMPLE_PAGES, pdf.numPages);
  let withText = 0;
  for (let i = 0; i < count; i++) {
    const lines = await linesOf(await pdf.getPage(1 + Math.floor((i * pdf.numPages) / count)));
    const characters = lines.reduce((sum, line) => sum + line.text.replace(/\s/g, "").length, 0);
    if (characters >= MIN_CHARACTERS) withText++;
  }
  return withText * 2 > count ? "text" : "scanned";
}

type Bookmark = Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>[number];

async function readOutline(pdf: PDFDocumentProxy): Promise<OutlineItem[]> {
  const items: OutlineItem[] = [];
  const visit = async (bookmarks: Bookmark[], level: number): Promise<void> => {
    for (const bookmark of bookmarks) {
      const page = await pageOf(pdf, bookmark.dest);
      if (page !== null) items.push({ title: bookmark.title, level, page });
      await visit(bookmark.items as Bookmark[], level + 1);
    }
  };
  // The type says getOutline always returns a list; a PDF without bookmarks gives null.
  await visit((await pdf.getOutline()) ?? [], 1);
  return items;
}

/** null when the bookmark does not lead to a page of this book, e.g. a web link or a broken reference. */
async function pageOf(pdf: PDFDocumentProxy, dest: Bookmark["dest"]): Promise<number | null> {
  try {
    const target: unknown = (typeof dest === "string" ? await pdf.getDestination(dest) : dest)?.[0];
    if (typeof target === "number") return target + 1;
    if (typeof target !== "object" || target === null) return null;
    return 1 + await pdf.getPageIndex(target as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
  } catch {
    return null;
  }
}

type Piece = { text: string; x0: number; x1: number; baseline: number; height: number };

async function linesOf(page: PDFPageProxy): Promise<PositionedLine[]> {
  const viewport = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  const lines: Piece[] = [];
  let current: Piece | null = null;
  for (const item of items) {
    if (!("str" in item)) continue;
    const [a, b, c, d, x, baseline] = Util.transform(viewport.transform, item.transform) as [number, number, number, number, number, number];
    const height = Math.hypot(c, d);
    const upright = a > 0 && Math.abs(b) < 0.05 * a;   // skips watermarks printed at an angle
    if (upright && item.str.trim()) {
      const piece = { text: item.str, x0: x, x1: x + item.width, baseline, height };
      if (current && continues(current, piece)) current = append(lines, current, piece);
      else lines.push(current = piece);
    }
    if (item.hasEOL) current = null;
  }
  page.cleanup();
  const unit = (value: number) => Math.min(1, Math.max(0, value));
  return lines.map((line) => ({
    text: line.text.replace(/\s+/g, " ").trim(),
    bbox: [unit(line.x0 / viewport.width), unit((line.baseline - 0.8 * line.height) / viewport.height),
      unit(line.x1 / viewport.width), unit((line.baseline + 0.2 * line.height) / viewport.height)],
  }));
}

/** Same line: about the same baseline (sub- and superscripts included) and no jump back or to another column. */
function continues(line: Piece, next: Piece): boolean {
  const size = Math.max(line.height, next.height);
  const gap = next.x0 - line.x1;
  return Math.abs(next.baseline - line.baseline) < 0.5 * size && gap > -size && gap < 3 * size;
}

function append(lines: Piece[], line: Piece, next: Piece): Piece {
  const spaced = next.x0 - line.x1 > 0.2 * Math.max(line.height, next.height);
  const larger = next.height > line.height ? next : line;
  const joined = { text: line.text + (spaced ? " " : "") + next.text, x0: line.x0, x1: Math.max(line.x1, next.x1), baseline: larger.baseline, height: larger.height };
  lines[lines.length - 1] = joined;
  return joined;
}
