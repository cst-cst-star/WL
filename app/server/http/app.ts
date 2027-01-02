import path from "node:path";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { routePath } from "hono/route";
import type { Workspaces } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";
import type { ShelfStore } from "../library/shelf.ts";
import type { LibraryStore } from "../library/store.ts";
import { framesOf, type Log } from "../log.ts";
import type { ParseQueue } from "../parsing/queue.ts";
import type { NoteFolderService } from "../notes/folder-service.ts";
import type { NotesService } from "../notes/service.ts";
import type { StudyService } from "../study/service.ts";
import type { ModelClient } from "../tutor/model.ts";
import { authRoutes } from "./auth.ts";
import { bookRoutes } from "./books.ts";
import { fileRoutes } from "./files.ts";
import { errorResponse } from "./respond.ts";
import { noteFolderRoutes } from "./note-folder.ts";
import { noteRoutes } from "./notes.ts";
import { shelfRoutes } from "./shelf.ts";
import { threadRoutes } from "./threads.ts";

const PDFJS_DIR = path.dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")));
export const PORT = 4870;
const HOST = `127.0.0.1:${PORT}`;

// Scripts only from WL itself: the page shows text written by a model and taken from books. PDF.js needs WebAssembly.
// `frame-src` also keeps a page of the AI inside an answer from leading its frame to another address.
const CONTENT_POLICY = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self' data:", "worker-src 'self' blob:", "frame-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join("; ");

export type Deps = { library: LibraryStore; shelf: ShelfStore; queue: ParseQueue; models: ModelClient; study: StudyService; notes: NotesService; folder: NoteFolderService; files: Pick<Workspaces, "version">; log: Log; webDir: string };

export function createApp(deps: Deps): Hono {
  const app = new Hono();

  // Another website open in the same browser must not reach the books or the signed-in account through this server.
  app.use(async (c, next) => {
    const origin = c.req.header("origin");
    if (c.req.header("host") !== HOST || (origin !== undefined && origin !== `http://${HOST}`)) {
      throw new WlError("logic", "forbidden", `只接受本机页面的请求。请在浏览器打开 http://${HOST}`);
    }
    await next();
    // A file written by the AI brings a stricter policy of its own.
    if (!c.res.headers.has("content-security-policy")) c.header("content-security-policy", CONTENT_POLICY);
    c.header("x-content-type-options", "nosniff");
  });

  app.route("/api", bookRoutes(deps));
  app.route("/api", shelfRoutes(deps));
  app.route("/api", authRoutes(deps));
  app.route("/api", threadRoutes(deps));
  app.route("/api", noteRoutes(deps));
  app.route("/api", noteFolderRoutes(deps));
  app.route("/api", fileRoutes(deps));
  app.all("/api/*", () => { throw new WlError("data", "not_found", "没有这个接口。"); });
  // Fonts, character maps and decoders PDF.js fetches while drawing; a scanned book cannot be shown without the decoders.
  for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    app.use(`/pdfjs/${folder}/*`, serveStatic({ root: PDFJS_DIR, rewriteRequestPath: (url) => url.replace(/^\/pdfjs/, "") }));
  }
  app.use(serveStatic({ root: deps.webDir }));
  app.notFound((c) => c.text("没有这个页面。", 404));

  app.onError((error, c) => {
    if (error instanceof WlError) return errorResponse(c, error);
    // Where it happened, but neither the address nor the message: both can hold what the user typed, or a secret.
    deps.log("unexpected_error", { method: c.req.method, path: routePath(c), name: error.name, at: framesOf(error) });
    return errorResponse(c, new WlError("logic", "internal", "程序内部错误，详情见运行 WL 的窗口。"));
  });
  return app;
}
