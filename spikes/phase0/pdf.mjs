// Throwaway spike: can PDF.js open and render the large scanned books smoothly?
// Usage: node pdf.mjs "D:\path\book.pdf"
import { spawn } from "node:child_process";
import { createReadStream, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";

const PORT = 4870;
const file = process.argv[2];
if (!file) {
  console.error('用法：node pdf.mjs "PDF 的完整路径"');
  process.exit(2);
}
const size = statSync(file).size;
const here = fileURLToPath(new URL(".", import.meta.url));
const vendor = resolve(here, "node_modules/pdfjs-dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm" };

function sendPdf(req, res) {
  const headers = { "content-type": "application/pdf", "accept-ranges": "bytes", "cache-control": "no-store" };
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end) return res.writeHead(416, { "content-range": `bytes */${size}` }).end();
  if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, { ...headers, "content-length": end - start + 1 });
  // PDF.js cancels the first full request once it knows ranges work; that is not an error.
  pipeline(createReadStream(file, { start, end }), res, () => {});
}

async function handle(req, res) {
  if (req.headers.host !== `127.0.0.1:${PORT}`) return res.writeHead(403).end();
  const path = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
  if (path === "/book.pdf") return sendPdf(req, res);
  if (path === "/result" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    console.log(`\n结果：\n${body}`);
    return res.writeHead(204).end();
  }
  const target = path === "/" ? resolve(here, "pdf.html") : resolve(vendor, `.${path.replace(/^\/pdfjs/, "")}`);
  if (path !== "/" && !(path.startsWith("/pdfjs/") && target.startsWith(vendor + sep))) return res.writeHead(404).end();
  const data = await readFile(target);
  res.writeHead(200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream" }).end(data);
}

createServer((req, res) => {
  handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(404); res.end(); });
}).listen(PORT, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`${(size / 1e6).toFixed(0)} MB，打开 ${url} ，按 Ctrl+C 结束。`);
  if (process.platform === "win32") spawn("rundll32", ["url.dll,FileProtocolHandler", url], { stdio: "ignore" }).on("error", () => {});
});
