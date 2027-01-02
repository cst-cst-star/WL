import fs from "node:fs";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { ManualSection } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import type { ShelfStore } from "../library/shelf.ts";
import type { LibraryStore } from "../library/store.ts";
import type { ParseQueue } from "../parsing/queue.ts";
import { check, errorResponse, readBody } from "./respond.ts";

const ImportBody = z.object({ path: z.string(), folderId: z.string().nullish() });
const SectionsBody = z.object({ base: z.array(ManualSection), sections: z.array(ManualSection) });
const PageNumber = z.coerce.number().int().min(1);
const PageRange = z.object({ first: PageNumber, last: PageNumber });

export function bookRoutes({ library, shelf, queue }: { library: LibraryStore; shelf: ShelfStore; queue: ParseQueue }): Hono {
  return new Hono()
    .get("/books", (c) => c.json(library.listBooks()))
    .post("/books", async (c) => {
      const { path, folderId } = await readBody(c, ImportBody);
      if (folderId != null) shelf.folder(folderId);   // refused before anything is added
      const book = await library.importBook(path);
      queue.resume(book.id);   // a book imported again from a new place may have been paused
      if (folderId != null) shelf.moveBook(book.id, folderId);   // none chosen: a known book stays where it is
      return c.json(book, 201);
    })
    .get("/books/:id/file", async (c) => sendFile(c, await library.bookFile(c.req.param("id"))))
    .get("/books/:id/sections", (c) => c.json(library.listSections(c.req.param("id"))))
    .put("/books/:id/sections", async (c) => {
      const id = c.req.param("id");
      const { base, sections } = await readBody(c, SectionsBody);
      library.replaceManualSections(id, base, sections);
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
  const { size } = await fs.promises.stat(file);
  const headers = { "accept-ranges": "bytes", "content-type": "application/pdf", "cache-control": "no-cache" };
  const range = parseRange(c.req.header("range"), size);
  if (range === "invalid") {
    c.header("content-range", `bytes */${size}`);
    return errorResponse(c, new WlError("data", "bad_range", "请求的范围超出了文件。"));
  }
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
