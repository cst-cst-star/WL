import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import type { Book } from "../shared/contracts.ts";
import { mineruParser } from "../server/adapters/mineru.ts";
import { WlError } from "../server/errors.ts";
import { tempDir } from "./fixtures/temp.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-mineru.ts", import.meta.url));
const readable = (book: Book) => Promise.resolve(book.path);
const never = new AbortController().signal;

function setup(mode: string, options: { timeoutMs?: number; command?: string } = {}) {
  const dir = tempDir();
  const pidFile = path.join(dir, "pid");
  const workDir = path.join(dir, "tmp");
  const parse = mineruParser({
    command: options.command ?? process.execPath, prefixArgs: [FAKE], workDir,
    env: { ...process.env, FAKE_MINERU: mode, FAKE_PID_FILE: pidFile }, timeoutMs: () => options.timeoutMs ?? 20_000,
  });
  const book: Book = { id: "b", title: "t", path: path.join(dir, "我的 书.pdf"), sha256: "", pageCount: 40, kind: "scanned" };
  const leftovers = () => fs.existsSync(workDir) ? fs.readdirSync(workDir) : [];
  return { parse, book, leftovers, pidFile };
}

const alive = (pid: number) => {
  try { return process.kill(pid, 0); } catch { return false; }
};

test("runs MinerU on the page range and removes its output file", async () => {
  const { parse, book, leftovers } = setup("ok");
  const blocks = await parse(book, 11, 20, never);
  expect(blocks.map((b) => b.page)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  expect(JSON.parse(blocks[0]!.text)).toEqual(["parse", book.path, "-o", expect.any(String), "-p", "11-20", "--tier", "standard", "-f", "middle_json"]);
  expect(leftovers()).toEqual([]);
});

test("a command that does not exist is reported as missing", async () => {
  const { parse, book } = setup("ok", { command: "no-such-mineru" });
  await expect(parse(book, 1, 1, never)).rejects.toMatchObject({ category: "resource", code: "mineru_missing", retryable: false });
});

test.each([
  ["OSError: [Errno 28] No space left on device", "disk_full", false],
  ["磁盘空间不足。", "disk_full", false],
  ["torch.OutOfMemoryError: CUDA out of memory.", "mineru_oom", true],
])("%s is recognised", async (output, code, retryable) => {
  const { parse, book, leftovers } = setup(output);
  await expect(parse(book, 1, 1, never)).rejects.toMatchObject({ category: "resource", code, retryable });
  expect(leftovers()).toEqual([]);
});

test("any other failure tells how to see the reason, and shows none of MinerU's own output", async () => {
  const { parse, book } = setup("ValueError: token=abc123 https://host/model?key=abc123");
  const error = await parse(book, 3, 4, never).then(() => null, (e: unknown) => e as Error);
  expect(error).toMatchObject({ code: "mineru_failed" });
  expect(error?.message).toContain("-p 3-4");
  expect(error?.message).not.toMatch(/abc123|ValueError/);
});

test("mentioning models earlier in the output does not blame them for a later failure", async () => {
  const { parse, book } = setup("model weights loaded from huggingface cache\nValueError: malformed page");
  await expect(parse(book, 1, 1, never)).rejects.toMatchObject({ code: "mineru_failed" });
});

test.each(["silent", "bad-json"])("success without usable output is a failure: %s", async (mode) => {
  const { parse, book } = setup(mode);
  await expect(parse(book, 1, 1, never)).rejects.toMatchObject({ code: "mineru_output" });
});

test("a run that takes too long is ended", async () => {
  const { parse, book, pidFile } = setup("hang", { timeoutMs: 1500 });
  await expect(parse(book, 1, 1, never)).rejects.toMatchObject({ code: "mineru_timeout", retryable: true });
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 3000 });
});

test("stopping WL ends a running MinerU", async () => {
  const { parse, book, pidFile } = setup("hang");
  const stop = new AbortController();
  const run = parse(book, 1, 1, stop.signal);
  const ended = expect(run).rejects.toMatchObject({ code: "mineru_stopped" });
  await vi.waitFor(() => expect(fs.readFileSync(pidFile, "utf8")).not.toBe(""), { timeout: 5000 });
  stop.abort();
  await ended;
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 3000 });
});

test("a book with embedded text is read without MinerU", async () => {
  const { pageParser } = await import("../server/parsing/page-parser.ts");
  const { makePdf } = await import("./fixtures/make-pdf.ts");
  const file = path.join(tempDir(), "a.pdf");
  fs.writeFileSync(file, makePdf([{ lines: ["one"] }, { lines: ["two"] }, { lines: ["three"] }]));
  const mineru = vi.fn(() => Promise.resolve([]));
  const book: Book = { id: "b", title: "t", path: file, sha256: "", pageCount: 3, kind: "text" };
  expect((await pageParser(mineru, readable)(book, 2, 3, never)).map((b) => [b.page, b.text])).toEqual([[2, "two"], [3, "three"]]);
  expect(mineru).not.toHaveBeenCalled();
  await pageParser(mineru, readable)({ ...book, kind: "scanned" }, 2, 3, never);
  expect(mineru).toHaveBeenCalledWith(expect.objectContaining({ kind: "scanned" }), 2, 3, never);
});

test("a book whose file is missing or changed is reported before MinerU starts", async () => {
  const { pageParser } = await import("../server/parsing/page-parser.ts");
  const mineru = vi.fn(() => Promise.resolve([]));
  const book: Book = { id: "b", title: "t", path: "/gone.pdf", sha256: "", pageCount: 3, kind: "scanned" };
  const gone = new WlError("resource", "book_file_missing", "找不到");
  await expect(pageParser(mineru, () => Promise.reject(gone))(book, 1, 1, never)).rejects.toBe(gone);
  expect(mineru).not.toHaveBeenCalled();
});

test.each(["OSError: We couldn't connect to 'https://huggingface.co' to load the files", "FileNotFoundError: model weights not found"])(
  "missing models are explained and pause the book: %s", async (output) => {
    const { parse, book } = setup(output);
    await expect(parse(book, 1, 1, never)).rejects.toMatchObject({ category: "resource", code: "mineru_models", retryable: false });
  });

test("a work folder that cannot be made is a resource problem", async () => {
  const dir = tempDir();
  const blocked = path.join(dir, "file");
  fs.writeFileSync(blocked, "");
  const parse = mineruParser({ command: process.execPath, prefixArgs: [FAKE], workDir: path.join(blocked, "tmp") });
  const { book } = setup("ok");
  await expect(parse(book, 1, 1, never)).rejects.toMatchObject({ category: "resource", code: "work_dir", retryable: false });
});

test("the command offered for copying never contains the file's name, which could hold shell code", async () => {
  const { parse, book } = setup("ValueError: odd");
  const error = await parse({ ...book, path: "/books/$(calc) `calc` 'x'.pdf" }, 1, 1, never).then(() => null, (e: unknown) => e as Error);
  expect(error).toMatchObject({ code: "mineru_failed" });
  expect(error?.message).not.toMatch(/calc|\$\(/);
});

test("missing models are recognised when MinerU says more afterwards", async () => {
  const { parse, book } = setup("FileNotFoundError: model weights not found\nWARNING: worker 1 shut down");
  await expect(parse(book, 1, 1, never)).rejects.toMatchObject({ category: "resource", code: "mineru_models", retryable: false });
});
