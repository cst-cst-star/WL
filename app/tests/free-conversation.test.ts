import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import type { Book, Message, Note, Section, Thread } from "../shared/contracts.ts";
import { piClient } from "../server/adapters/pi.ts";
import { Workspaces } from "../server/adapters/workspace.ts";
import { openDb } from "../server/db.ts";
import { createApp } from "../server/http/app.ts";
import { ShelfStore } from "../server/library/shelf.ts";
import { LibraryStore } from "../server/library/store.ts";
import { NoteFolderService } from "../server/notes/folder-service.ts";
import { NotesService } from "../server/notes/service.ts";
import { NoteLinks } from "../server/notes/store.ts";
import { ParseQueue } from "../server/parsing/queue.ts";
import { StudyService } from "../server/study/service.ts";
import { StudyStore } from "../server/study/store.ts";
import { answer, fakeNetwork, json, searchedAnswer, toolCalls } from "./fixtures/fake-openai.ts";
import { makePdf } from "./fixtures/make-pdf.ts";
import { tempDir, writeFile } from "./fixtures/temp.ts";

afterEach(() => vi.unstubAllGlobals());

const SETTING = "讲完整一些，配上图解、例子和易错点。";
/** Everything WL is made of except the network, the page and MinerU. */
function start(dir: string) {
  const db = openDb(path.join(dir, "wl.db"));
  const library = new LibraryStore(db);
  const log = () => undefined;
  const queue = new ParseQueue({ db, library, log, parser: (_book, first, last) => Promise.resolve(
    Array.from({ length: last - first + 1 }, (_, i) => ({ page: first + i, order: 0, type: "text" as const, bbox: [0, 0, 1, 1] as [number, number, number, number], text: `第${first + i}页讲 ARP`, parser: "fake" }))) });
  queue.start();
  const workspaces = new Workspaces(path.join(dir, "workspaces"), path.join(dir, "file-versions"));
  const models = piClient({ accountFile: path.join(dir, "account.json"), provider: "openai", model: null, log });
  const study = new StudyService({ store: new StudyStore(db, path.join(dir, "selections")), library, models, log, workspaces, blocks: (id, first, last) => queue.blocks(id, first, last) });
  const links = new NoteLinks(db);
  const folder = new NoteFolderService({ library, workspaces, links, dataDir: dir });
  const app = createApp({ library, shelf: new ShelfStore(db), queue, models, study, folder, notes: new NotesService({ library, workspaces, links }), files: workspaces, log, webDir: dir });
  const send = async <T>(method: string, url: string, body?: unknown): Promise<T> => {
    const response = await app.request(`/api${url}`, { method, headers: { host: "127.0.0.1:4870", ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect(response.ok, `${method} ${url}: ${response.status}`).toBe(true);
    return (response.status === 204 ? undefined : await response.json()) as T;
  };
  const answered = (thread: string) => vi.waitFor(() => {
    const last = study.messages(thread).at(-1) as Message;
    expect(last.status).toBe("done");
    return last;
  }, 15_000);
  return { app, queue, study, send, answered, workspaces, stop: async () => { await Promise.all([queue.stop(), study.stopAll()]); db.close(); } };
}

test("a conversation from the setting to a restart sends the model nothing that the learner did not write or pick", async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "account.json"), JSON.stringify({ deviceId: "0b9c2f0e-6d4b-4c55-9d2e-0f4a3a1d7c11", models: {}, credentials: { openai: { type: "oauth", access: "t", refresh: "r", expires: Date.now() + 3_600_000, clientId: "c" } } }));
  const answers = [
    () => toolCalls([{ name: "list_contents", input: {} }, { name: "read_pages", input: { from: 1, to: 2 } }]),
    () => toolCalls([{ name: "write_file", input: { name: "arp.html", content: "<script>fetch('/api/books')</script>" } }]),
    () => searchedAnswer("ARP", "主线回答 citeturn0search1\n\n![过程](arp.html)", ["https://example.org/arp"]),
    () => answer(["侧面回答"]), () => answer(["接着答"]),
  ];
  const calls = fakeNetwork({ "/v1/models": () => json({ models: [{ slug: "gpt-6.2-sol", display_name: "GPT", visibility: "list" }] }), "/v1/responses": () => (answers.shift() as () => Response)() });
  type Item = { type?: string; role?: string; content?: string | { text?: string }[] };
  /** All the words of a request that are not results of tools. */
  const words = (at: number) => (JSON.parse(calls.filter((call) => call.url.endsWith("/v1/responses"))[at]?.body ?? "") as { input: Item[] }).input
    .flatMap(({ role, content }) => role && content ? [[role, typeof content === "string" ? content : content.map((part) => part.text).join("")]] : []);

  let wl = start(dir);
  const pdf = writeFile(dir, "网络.pdf", makePdf([{ lines: ["x"] }, { lines: ["y"] }], [{ title: "ARP 协议", page: 1 }]));
  const book = await wl.send<Book>("POST", "/books", { path: pdf });
  const [section] = await wl.send<Section[]>("GET", `/books/${book.id}/sections`);
  await wl.send("POST", `/sections/${section?.id}/open`);
  await vi.waitFor(() => expect(wl.queue.blocks(book.id, 1, 2)).toHaveLength(2));
  const { main } = await wl.send<{ main: Thread }>("GET", `/sections/${section?.id}/threads`);

  const vault = path.join(tempDir(), "我的笔记库");
  fs.mkdirSync(vault);
  fs.writeFileSync(path.join(vault, "日记.md"), "只给自己看");
  await wl.send("PUT", "/note-folder", { folder: vault });
  const { version } = await wl.send<Note>("PUT", `/books/${book.id}/notes/ARP`, { text: "我记的", base: null });
  await wl.send("POST", `/books/${book.id}/notes/ARP/send`, { folder: fs.realpathSync.native(vault), path: "发出去的/ARP.md", base: version });

  await wl.send("POST", `/threads/${main.id}/messages`, { text: "ARP 是什么？", selection: null, quote: null, page: 1, note: "ARP" });
  const first = await wl.answered(main.id);
  expect(first).toMatchObject({
    text: "主线回答\n\n![过程](arp.html)", sources: [{ url: "https://example.org/arp" }], files: [{ name: "arp.html" }], usage: { input: 180, cached: 120, output: 21 },
    steps: [{ kind: "contents" }, { kind: "pages", from: 1, to: 2 }, { kind: "write" }, { kind: "web", query: "ARP" }],
  });
  for (const at of [0, 1, 2]) expect(words(at)).toEqual([["developer", SETTING], ["user", "ARP 是什么？"]]);
  const page = await wl.app.request(`/api/files/${first.files[0]?.version}/arp.html/content`, { headers: { host: "127.0.0.1:4870", "sec-fetch-dest": "iframe" } });
  expect(page.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts; default-src 'none'/);

  const side = await wl.send<Thread>("POST", `/sections/${section?.id}/sides`, { messageId: first.id, quote: "主线" });
  await wl.send("POST", `/threads/${side.id}/messages`, { text: "再短一点", selection: null, quote: null, page: 1 });
  await wl.answered(side.id);
  expect(words(3)).toEqual([["user", "<quoted_answer>\n主线\n</quoted_answer>"], ["user", "再短一点"]]);
  await wl.send("POST", `/threads/${side.id}/stop`);
  await wl.send("PUT", `/books/${book.id}/setting`, { text: "", webSearch: false });
  await wl.stop();

  wl = start(dir);
  onTestFinished(() => wl.stop());
  await wl.send("POST", `/threads/${main.id}/messages`, { text: "继续", selection: null, quote: null, page: 2 });
  await wl.answered(main.id);
  expect(words(4)).toEqual([["user", "ARP 是什么？"], ["assistant", "主线回答\n\n![过程](arp.html)"], ["user", "继续"]]);
  expect(calls.at(-1)?.body).not.toContain("web_search");
  for (const { body } of calls) expect(body ?? "").not.toMatch(/我的笔记库|日记|只给自己看|发出去的/);   // the AI never hears of the notes folder
  expect(fs.readdirSync(vault, { recursive: true }).map(String).toSorted()).toEqual(["发出去的", path.join("发出去的", "ARP.md"), "日记.md"].toSorted());
  expect(wl.study.messages(main.id)).toHaveLength(4);
}, 60_000);
