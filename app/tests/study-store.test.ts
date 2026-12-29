import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { StudyStore } from "../server/study/store.ts";
import { tempDir } from "./fixtures/temp.ts";

const PRESET = "讲完整一些，配上图解、例子和易错点。";

/** A database as version 5 of WL left it: a question about page 2, its answer, and a side question about the answer. */
function olderDatabase(): string {
  const file = path.join(tempDir(), "wl.db");
  const db = new DatabaseSync(file);
  for (const sql of MIGRATIONS.slice(0, 5)) db.exec(sql);
  db.exec(`PRAGMA user_version = 5;
    INSERT INTO books (id, title, path, sha256, page_count, kind, added_at) VALUES ('b', '网络', '/b.pdf', 'x', 9, 'text', '2026'), ('b2', '组成', '/c.pdf', 'y', 9, 'text', '2026');
    INSERT INTO sections VALUES ('s', 'b', '第一节', 1, 0, 1, 3, 'outline'), ('s2', 'b', '第二节', 1, 1, 4, 9, 'outline'), ('other', 'b2', '别的书', 1, 0, 1, 9, 'outline');
    INSERT INTO threads (id, section_id, kind, ord) VALUES ('main', 's', 'main', 0);
    INSERT INTO messages (id, thread_id, ord, role, text, status, citations) VALUES
      ('q', 'main', 0, 'user', '什么是 ARP？', 'done', '[]'), ('a', 'main', 1, 'assistant', '地址解析协议（p.2）。', 'done', '[{"ref":"b1","page":2}]');
    INSERT INTO threads (id, section_id, kind, ord, message_id, quote) VALUES ('side', 's', 'side', 1, 'a', '地址解析');
    INSERT INTO messages (id, thread_id, ord, role, text, status) VALUES ('sq', 'side', 0, 'user', '解析什么？', 'done');`);
  db.close();
  return file;
}

function open(file = olderDatabase()) {
  const db = openDb(file);
  onTestFinished(() => db.close());
  return new StudyStore(db, path.join(path.dirname(file), "selections"));
}

test("an older database keeps its conversations and gains the setting", () => {
  const store = open();
  expect(store.messages("main")).toMatchObject([
    { text: "什么是 ARP？", quote: null, steps: [], sources: [], files: [], usage: null },
    { text: "地址解析协议（p.2）。", status: "done", citations: [{ ref: "b1", page: 2 }], steps: [], usage: null },
  ]);
  expect(store.thread("side").origin).toEqual({ messageId: "a", quote: "地址解析" });
  expect([store.viewedPage("q"), store.openNote("q")]).toEqual([null, null]);
  expect(store.setting("b")).toEqual({ text: PRESET, webSearch: true });
});

test("an emptied setting stays empty, and belongs to one book", () => {
  const store = open();
  store.saveSetting("b", { text: "", webSearch: false });
  expect(store.setting("b")).toEqual({ text: "", webSearch: false });
  expect(store.setting("b2")).toEqual({ text: PRESET, webSearch: true });
  expect(() => store.setting("none")).toThrow(expect.objectContaining({ code: "book_missing" }));
});

test("steps, sources, files and usage come back as they were stored, and so does the page in view", () => {
  const store = open();
  const { userMessageId, assistantMessageId } = store.addQuestion("main", "再讲讲", null, null, 7, "ARP");
  const ending = {
    text: "好", status: "done" as const, error: null, citations: [],
    steps: [{ kind: "pages" as const, from: 1, to: 2, failed: false }, { kind: "web" as const, query: "ARP", url: null, failed: false }],
    sources: [{ url: "https://example.org/arp", title: "ARP" }], files: [{ name: "图/arp.html", version: "a".repeat(64) }],
    usage: { input: 10, cached: 4, output: 2 },
  };
  store.update(assistantMessageId, ending);
  expect(store.message(assistantMessageId)).toMatchObject(ending);
  expect([store.viewedPage(userMessageId), store.openNote(userMessageId)]).toEqual([7, "ARP"]);
});

test("past conversations are listed in the order they began, without the ones never asked", () => {
  const store = open();
  store.addThread("s2", "main", null);
  store.addQuestion(store.addThread("other", "main", null).id, "别的书的问题", null, null, null, null);
  expect(store.pastConversations("b").map(({ thread, sectionTitle, messages }) => [thread.id, sectionTitle, messages.length]))
    .toEqual([["main", "第一节", 2], ["side", "第一节", 1]]);
});

test("a database of version 7 keeps what its messages were about", () => {
  const file = path.join(tempDir(), "wl.db");
  const old = new DatabaseSync(file);
  for (const sql of MIGRATIONS.slice(0, 7)) old.exec(sql);
  old.exec(`PRAGMA user_version = 7;
    INSERT INTO books (id, title, path, sha256, page_count, kind, added_at) VALUES ('b', '网络', '/b.pdf', 'x', 9, 'text', '2026');
    INSERT INTO sections VALUES ('s', 'b', '第一节', 1, 0, 1, 3, 'outline');
    INSERT INTO threads (id, section_id, kind, ord) VALUES ('main', 's', 'main', 0);
    INSERT INTO messages (id, thread_id, ord, role, text, status, steps) VALUES ('a', 'main', 0, 'assistant', '答', 'done', '[{"kind":"write","name":"arp.html","failed":false}]');
    INSERT INTO messages (id, thread_id, ord, role, text, status, page, quoted_id, quote) VALUES ('q', 'main', 1, 'user', '问', 'done', 7, 'a', '答');`);
  old.close();
  const store = open(file);
  expect(store.messages("main")).toMatchObject([{ text: "答", steps: [{ kind: "write", name: "arp.html", failed: false }] }, { text: "问", quote: { messageId: "a", quote: "答" } }]);
  expect([store.viewedPage("q"), store.openNote("q")]).toEqual([7, null]);
});

test("a database of version 9 gets the order of asking from the order of writing, and keeps the rest", () => {
  const file = path.join(tempDir(), "wl.db");
  const old = new DatabaseSync(file);
  for (const sql of MIGRATIONS.slice(0, 9)) old.exec(sql);
  old.exec(`PRAGMA user_version = 9;
    INSERT INTO books (id, title, path, sha256, page_count, kind, added_at) VALUES ('b', '网络', '/b.pdf', 'x', 9, 'text', '2026');
    INSERT INTO sections VALUES ('s', 'b', '第一节', 1, 0, 1, 3, 'outline'), ('s2', 'b', '第二节', 1, 1, 4, 9, 'outline');
    INSERT INTO threads (id, section_id, kind, ord) VALUES ('main', 's', 'main', 0), ('m2', 's2', 'main', 0);
    INSERT INTO messages (id, thread_id, ord, role, text, status) VALUES ('z', 'main', 0, 'user', '一', 'done'), ('y', 'main', 1, 'assistant', '答一', 'done');
    INSERT INTO threads (id, section_id, kind, ord, message_id, quote) VALUES ('side', 's', 'side', 1, 'y', '答');
    INSERT INTO messages (id, thread_id, ord, role, text, status) VALUES ('x', 'side', 0, 'user', '侧', 'done'), ('w', 'side', 1, 'assistant', '答侧', 'streaming'),
      ('o', 'm2', 0, 'user', '别节', 'done'), ('b', 'main', 2, 'user', '二', 'done'), ('a', 'main', 3, 'assistant', '答二', 'done');`);
  old.close();
  const store = open(file);
  expect(store.questionParts("s").map(({ id, about, from, status }) => [id, about, from, status])).toEqual([
    ["z", null, null, "done"], ["y", null, null, "done"], ["x", { quote: "答" }, "y", "done"], ["w", { quote: "答" }, "y", "streaming"], ["b", null, null, "done"], ["a", null, null, "done"]]);
  store.addQuestion("m2", "新", null, null, null, null);
  store.addQuestion("main", "三", null, null, null, null);
  const orders = (from: StudyStore, section: string) => from.questionParts(section).map(({ order }) => order);
  const numbers = [[1, 2, 3, 4, 6, 7, 10, 11], [5, 8, 9]];
  expect([orders(store, "s"), orders(store, "s2")]).toEqual(numbers);   // asked before the file is opened again
  const again = open(file);
  expect([orders(again, "s"), orders(again, "s2")]).toEqual(numbers);
  expect(store.messages("main").map(({ text }) => text)).toEqual(["一", "答一", "二", "答二", "三", ""]);
});
