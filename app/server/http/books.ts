import fs from "node:fs";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { ManualSection } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import type { LibraryStore } from "../library/store.ts";
import type { ParseQueue } from "../parsing/queue.ts";
import { check, readBody } from "./respond.ts";

const ImportBody = z.object({ path: z.string() });
const SectionsBody = z.object({ sections: z.array(ManualSection).max(2000) });
const PageNumber = z.coerce.number().int().min(1);
const PageRange = z.object({ first: PageNumber, last: PageNumber });

export function bookRoutes({ library, queue }: { library: LibraryStore; queue: ParseQueue }): Hono {
  return new Hono()
    .get("/books", (c) => c.json(library.listBooks()))
    .post("/books", async (c) => {
      const book = await library.importBook((await readBody(c, ImportBody)).path);
      queue.resume(book.id);   // a book imported again from a new place may have been paused
      return c.json(book, 201);
    })
    .get("/books/:id/file", (c) => sendFile(c, library.getBook(c.req.param("id")).path))
    .get("/books/:id/sections", (c) => c.json(library.listSections(c.req.param("id"))))
    .put("/books/:id/sections", async (c) => {
      const id = c.req.param("id");
      library.replaceManualSections(id, (await readBody(c, SectionsBody)).sections);
      return c.json(library.listSections(id));
    })
    .get("/books/:id/progress", (c) => c.json(queue.progress(c.req.param("id"))))
    .get("/books/:id/blocks", (c) => {
      const { first, last } = check(PageRange, c.req.query());
      return c.json(queue.blocks(c.req.param("id"), first, last));
    })
    .post("/books/:id/pages/:page/retry", (c) => {
      queue.retry(c.req.param("id"), check(PageNumber, c.req.param("page")));
      return c.body(null, 204);
    })
    .post("/books/:id/resume", (c) => {
      queue.resume(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/sections/:id/open", (c) => {
      queue.prioritize(c.req.param("id"));
      return c.body(null, 204);
    });
}

/** Sends a PDF, or the part the viewer asked for: a scanned book is too large to load whole. */
async function sendFile(c: Context, file: string): Promise<Response> {
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat?.isFile()) throw new WlError("data", "file_missing", `找不到教材文件：${file}。如果移动过它，请从新位置重新导入一次，进度会保留。`);
  const size = stat.size;
  const headers = { "accept-ranges": "bytes", "content-type": "application/pdf", "cache-control": "no-cache" };
  const range = parseRange(c.req.header("range"), size);
  if (range === "invalid") return c.body(null, 416, { "content-range": `bytes */${size}` });
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
  return c.body(body, range ? 206 : 200, {
    ...headers, "content-length": String(end - start + 1),
    ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
  });
}

/** null: send everything, as HTTP asks for ranges this server does not support. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end ? "invalid" : { start, end };
}
