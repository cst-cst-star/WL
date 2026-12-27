import { Hono } from "hono";
import { html } from "hono/html";
import type { Workspaces } from "../adapters/workspace.ts";
import { WlError } from "../errors.ts";

/**
 * Files written by the AI are not trusted. "sandbox" takes a page out of WL's origin, so it cannot read WL's data; the rest
 * keeps it from loading or sending anything.
 */
const ISOLATED = [
  "sandbox allow-scripts", "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src data: blob:",
  "font-src data:", "media-src data: blob:", "frame-ancestors 'self'",
].join("; ");
/**
 * Nothing in a page's own policy stops it from opening another address in its place, with data in that address. The page
 * around a frame can: `frame-src` holds for everywhere the frame goes. So pages that can run scripts open only inside this one.
 */
const FRAME = ["default-src 'none'", "frame-src 'self'", "style-src 'unsafe-inline'", "base-uri 'none'", "frame-ancestors 'none'"].join("; ");
const ACTIVE = new Set(["html", "htm", "svg"]);
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp",
};

const extensionOf = (name: string) => /\.(\w+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

export function fileRoutes({ files }: { files: Pick<Workspaces, "version"> }): Hono {
  const contentOf = (version: string) => {
    const content = files.version(version);
    if (!content) throw new WlError("data", "not_found", "找不到这个文件。");
    return new Uint8Array(content);
  };
  const headersFor = (name: string) => ({
    "content-type": TYPES[extensionOf(name)] ?? "text/plain; charset=utf-8", "content-security-policy": ISOLATED, "referrer-policy": "no-referrer",
  });
  return new Hono()
    .get("/files/:version/:name", (c) => {
      const { version, name } = c.req.param();
      const content = contentOf(version);
      if (!ACTIVE.has(extensionOf(name))) return c.body(content, 200, { ...headersFor(name), "cache-control": "private, max-age=31536000, immutable" });
      const source = `/api/files/${version}/${encodeURIComponent(name)}/content`;
      return c.html(html`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${name}</title><style>html, body, iframe { margin: 0; width: 100%; height: 100%; border: 0; display: block; }</style></head><body><iframe sandbox="allow-scripts" src="${source}" title="${name}"></iframe></body></html>`,
        200, { "content-security-policy": FRAME, "referrer-policy": "no-referrer" });
    })
    .get("/files/:version/:name/content", (c) => {
      const { version, name } = c.req.param();
      const use = c.req.header("sec-fetch-dest");
      // As a picture an SVG runs no scripts and loads nothing, so an answer can show it without a frame.
      if (use !== "iframe" && !(use === "image" && extensionOf(name) === "svg")) throw new WlError("logic", "forbidden", "这个文件只能从回答里的链接打开。");
      // Not cached: a cached copy would open in a tab without asking here.
      return c.body(contentOf(version), 200, { ...headersFor(name), "cache-control": "no-store" });
    });
}
