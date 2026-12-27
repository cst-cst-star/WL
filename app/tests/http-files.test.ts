import path from "node:path";
import { expect, test } from "vitest";
import { Workspaces } from "../server/adapters/workspace.ts";
import { createApp, type Deps } from "../server/http/app.ts";
import { tempDir } from "./fixtures/temp.ts";

const ISOLATED = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; frame-ancestors 'self'";
const FRAME = "default-src 'none'; frame-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";

function setup() {
  const dir = tempDir();
  const files = new Workspaces(path.join(dir, "workspaces"), path.join(dir, "file-versions"));
  const app = createApp({ files, webDir: dir, log: () => undefined } as unknown as Deps);
  const get = (url: string, headers = {}) => app.request(url, { headers: { host: "127.0.0.1:4870", ...headers } });
  const address = (name: string, content: string) => `/api/files/${files.of("b").write(name, content).version}/${encodeURIComponent(name)}`;
  return { get, address };
}

test("a page written by the AI is served where it can reach nothing", async () => {
  const { get, address } = setup();
  const page = await get(`${address("图/arp.html", "<script>1</script>")}/content`, { "sec-fetch-dest": "iframe" });
  expect(page.status).toBe(200);
  expect(await page.text()).toBe("<script>1</script>");
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(page.headers.get("content-security-policy")).toBe(ISOLATED);
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("x-content-type-options")).toBe("nosniff");
  // What such a page sends has the origin "null".
  expect((await get("/api/books", { origin: "null" })).status).toBe(403);
});

test.each(["图/a.html", "a.HTM", "a.svg", "\"><script>1<script>.html"])("%s opens inside a frame, whose surrounding page keeps it from going elsewhere", async (name) => {
  const { get, address } = setup();
  const url = address("x.html", "<p>1</p>").replace("x.html", encodeURIComponent(name));
  const page = await get(url);
  expect(page.headers.get("content-type")).toMatch(/^text\/html/);
  expect(page.headers.get("content-security-policy")).toBe(FRAME);
  const text = await page.text();
  expect(text).toContain(`<iframe sandbox="allow-scripts" src="${url}/content"`);
  expect(text).not.toContain("<script>");
  // A tab of its own could go anywhere, so the bare content does not open in one.
  expect((await get(`${url}/content`, { "sec-fetch-dest": "document" })).status).toBe(403);
  expect((await get(`${url}/content`)).status).toBe(403);   // a browser that does not say where it opens it
});

test("an SVG can be fetched as a picture, a page cannot", async () => {
  const { get, address } = setup();
  const picture = await get(`${address("图/a.SVG", "<svg/>")}/content`, { "sec-fetch-dest": "image" });
  expect(picture.status).toBe(200);
  expect(await picture.text()).toBe("<svg/>");
  expect(picture.headers.get("content-type")).toBe("image/svg+xml");
  expect(picture.headers.get("content-security-policy")).toBe(ISOLATED);
  expect((await get(`${address("a.html", "<p>1</p>")}/content`, { "sec-fetch-dest": "image" })).status).toBe(403);
});

test.each([["a.PNG", "image/png"], ["a.jpg", "image/jpeg"], ["a.gif", "image/gif"], ["a.webp", "image/webp"],
  ["a.md", "text/plain; charset=utf-8"], ["a.js", "text/plain; charset=utf-8"], ["html", "text/plain; charset=utf-8"]])("%s is served as %s", async (name, type) => {
  const { get, address } = setup();
  const response = await get(address(name, "x"));
  expect(response.headers.get("content-type")).toBe(type);
  expect(response.headers.get("content-security-policy")).toBe(ISOLATED);
});

test.each([`/api/files/${"0".repeat(64)}/a.html`, "/api/files/nope/a.html", "/api/files/..%2F..%2Fwl.db/a.html"])("%s is not found", async (url) => {
  const { get } = setup();
  expect((await get(url)).status).toBe(404);
});
