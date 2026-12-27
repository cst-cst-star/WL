import { Hono } from "hono";
import type { Workspaces } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";

/**
 * Files written by the AI are not trusted. "sandbox" takes a page out of WL's origin, so it cannot read WL's data; the rest
 * keeps it from loading or sending anything.
 */
const ISOLATED = [
  "sandbox allow-scripts", "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src data: blob:",
  "font-src data:", "media-src data: blob:",
].join("; ");
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp",
};

export function fileRoutes({ files }: { files: Pick<Workspaces, "version"> }): Hono {
  return new Hono().get("/files/:version/:name", (c) => {
    const content = files.version(c.req.param("version"));
    if (!content) throw new WlError("data", "not_found", "找不到这个文件。");
    const extension = /\.(\w+)$/.exec(c.req.param("name"))?.[1]?.toLowerCase() ?? "";
    return c.body(new Uint8Array(content), 200, {
      "content-type": TYPES[extension] ?? "text/plain; charset=utf-8", "content-security-policy": ISOLATED, "referrer-policy": "no-referrer",
      "cache-control": "private, max-age=31536000, immutable",
    });
  });
}
