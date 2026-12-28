import { expect, test } from "vitest";
import type { StudyEvent } from "../shared/contracts.ts";
import { WlError } from "../server/errors.ts";
import { treeOf } from "../shared/question-tree.ts";
import { PNG, picked, settle, study } from "./fixtures/study.ts";

const NO_WORK = { steps: [], sources: [], files: [], usage: null };
const ask = (text: string) => ({ text, selection: null, quote: null, page: null });
const USED = { input: 10, cached: 4, output: 2 };
const quota = () => new WlError("resource", "quota_exceeded", "额度用完了。");
const code = (name: string) => expect.objectContaining({ code: name }) as unknown;

test("a question is answered under the learner's own setting and nothing else, and is there after a restart", async () => {
  const { service, section, asked, open, store, book } = await study();
  const thread = service.mainThread(section.id);
  expect(service.mainThread(section.id)).toEqual(thread);
  const ids = service.send(thread.id, { text: "为什么", selection: picked({ text: "间接寻址" }), quote: null, page: 2 });
  await settle();
  expect(asked[0]?.request).toMatchObject({ system: "讲完整一些，配上图解、例子和易错点。", webSearch: true });
  expect(asked[0]?.request.turns).toEqual([{ role: "user", text: '<selection page="1">\n间接寻址\n</selection>\n\n为什么', images: [] }]);
  asked[0]?.say("因为 cite"); asked[0]?.say("turn0search1。"); asked[0]?.done();
  await settle();
  expect(open().messages(thread.id)).toEqual([
    { id: ids.userMessageId, threadId: thread.id, order: 0, role: "user", text: "为什么", quote: null, status: "done", error: null, citations: [], ...NO_WORK,
      selection: { id: expect.any(String) as string, page: 1, text: "间接寻址", hasImage: false } },
    { id: ids.assistantMessageId, threadId: thread.id, order: 1, role: "assistant", text: "因为。", status: "done", error: null, citations: [], ...NO_WORK, usage: USED, selection: null, quote: null },
  ]);
  store.saveSetting(book.id, { text: "", webSearch: false });
  service.send(thread.id, ask("再问"));
  await settle();
  expect(asked[1]?.request).toMatchObject({ system: "", webSearch: false });
  expect(asked[1]?.request.turns.map((turn) => turn.text).slice(1)).toEqual(["因为。", "再问"]);
});

test("a side question starts from nothing but what was picked, while the main answer goes on", async () => {
  const { service, section, asked } = await study();
  const main = service.mainThread(section.id);
  service.send(main.id, ask("主线问题"));
  await settle();
  asked[0]?.say("主线回答"); asked[0]?.done();
  await settle();
  service.send(main.id, ask("主线又问"));
  const side = service.openSide(section.id, { messageId: service.messages(main.id)[1]?.id ?? "", quote: "一句话" });
  service.send(side.id, ask("侧面的疑问"));
  await settle();
  expect(asked).toHaveLength(3);
  expect(asked[2]?.request).toMatchObject({ system: "", webSearch: true });
  expect(asked[2]?.request.turns.map((turn) => turn.text)).toEqual(["<quoted_answer>\n一句话\n</quoted_answer>", "侧面的疑问"]);
  expect(asked[2]?.request.tools.map((tool) => tool.name)).not.toContain("search_history");
  asked[2]?.say("侧面的回答"); asked[2]?.done(); asked[1]?.done();
  await settle();
  service.send(main.id, ask("再继续"));
  await settle();
  expect(JSON.stringify(asked[3]?.request.turns)).not.toContain("侧面");
  // It can still be looked up, but only on purpose. The question being answered is not part of the past.
  const past = asked[3]?.use("search_history").text ?? "";
  expect(past).toMatch(/主线问题[^]*侧面的疑问/);
  expect(asked[3]?.use("search_history", { words: "侧面的回答" }).text).toContain("[c2]");
  expect(asked[3]?.use("search_history", { words: "再继续" }).text).toBe("Nothing found.");
});

test("what the AI did is shown at once and kept with the answer", async () => {
  const { service, section, asked, open, book, workspaces } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, { text: "讲", selection: null, quote: null, page: 2 });
  const events: StudyEvent[] = [];
  service.subscribe(id, (event) => events.push(event));
  await settle();
  asked[0]?.say("我先看书。");
  await settle();
  expect(asked[0]?.use("list_contents").text).toContain("looking at page 2");
  expect(asked[0]?.use("read_pages", { from: 1, to: 2 }).text).toContain("第2页的正文");
  asked[0]?.use("write_file", { name: "arp.html", content: "<p>旧</p>" });
  expect(events.at(-1)).toMatchObject({ type: "message", message: { status: "streaming", text: "我先看书。", steps: [{ kind: "contents" }, { kind: "pages", from: 1, to: 2 }, { kind: "write" }] } });
  asked[0]?.round(5);
  asked[0]?.send({ type: "search", query: "ARP", url: null, failed: true });
  for (const title of ["ARP", "又一次"]) asked[0]?.send({ type: "source", source: { url: "https://example.org/", title } });
  asked[0]?.say("![图](arp.html)"); asked[0]?.done();
  await settle();
  const version = workspaces.of(book.id).freeze("arp.html")?.version;
  expect(open().messages(id)[1]).toMatchObject({
    status: "done", text: "我先看书。\n\n![图](arp.html)", usage: USED, sources: [{ url: "https://example.org/", title: "ARP" }], files: [{ name: "arp.html", version }],
    steps: [{ kind: "contents" }, { kind: "pages" }, { kind: "write", name: "arp.html" }, { kind: "web", query: "ARP", failed: true }],
  });
});

test("a file an answer refers to stays as it was, also when it was written earlier", async () => {
  const { service, section, asked, book, workspaces } = await study();
  const { id } = service.mainThread(section.id);
  const space = workspaces.of(book.id);
  const old = space.write("图/a.svg", "<svg/>");
  service.send(id, ask("讲"));
  await settle();
  asked[0]?.say("![一](sandbox:/mnt/data/%E5%9B%BE/a.svg) [二](none.html) [三](https://example.org/a.svg)"); asked[0]?.done();
  await settle();
  space.write("图/a.svg", "<svg>新</svg>");
  expect(service.messages(id)[1]?.files).toEqual([old]);
});

test("stopping in the middle of the work keeps the words, the steps and what was used", async () => {
  const { service, section, asked, open } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("讲"));
  await settle();
  asked[0]?.use("read_pages", { from: 1, to: 1 }); asked[0]?.round();
  await settle();
  await service.stop(id);
  expect(open().messages(id)[1]).toMatchObject({ status: "interrupted", text: "", steps: [{ kind: "pages", from: 1, to: 1 }], usage: USED });
});

test("a side question that was closed is kept with what it started from", async () => {
  const { service, section, asked, store, book } = await study();
  const side = service.openSide(section.id, { selection: picked({ image: PNG }) });
  service.openSide(section.id, { selection: picked() });   // opened, never asked
  service.send(side.id, ask("问一"));
  await settle();
  asked[0]?.say("答到一半");
  await settle();
  await service.stop(side.id);
  const [kept, ...others] = store.pastConversations(book.id);
  expect(others).toEqual([]);
  expect(kept).toMatchObject({ messages: [{ text: "问一" }, { text: "答到一半", status: "interrupted" }] });
  expect(kept?.thread).toMatchObject({ kind: "side", origin: { selection: { page: 1, text: "选中的话", hasImage: true } } });
});

test("a picture picked at the start of a side question reaches the model and can be shown again", async () => {
  const { service, section, asked } = await study();
  const side = service.openSide(section.id, { selection: picked({ image: PNG }) });
  service.send(side.id, ask("图里是什么"));
  await settle();
  expect(asked[0]?.request.turns.flatMap((turn) => turn.images)).toEqual([PNG]);
  const id = side.origin && "selection" in side.origin ? side.origin.selection.id : "";
  expect(service.selectionImage(id).toString("base64")).toBe("iVBORw0KGgo=");
  expect(() => service.selectionImage("nope")).toThrow(code("selection_missing"));
});

test("asking twice while an answer is being written leaves one question", async () => {
  const { service, section, asked } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("一"));
  expect(() => service.send(id, ask("一"))).toThrow(code("thread_busy"));
  expect(service.messages(id)).toHaveLength(2);
  await settle();
  asked[0]?.say("好"); asked[0]?.done();
  await settle();
  service.send(id, ask("二"));
  expect(service.messages(id)).toHaveLength(4);
});

test("a third side question waits for one of two to end, and can be stopped while it waits; the main conversation goes on", async () => {
  const { service, section, asked } = await study();
  const sides = Array.from({ length: 4 }, () => service.openSide(section.id, { selection: picked() }));
  sides.forEach((side, i) => service.send(side.id, ask(`问${i}`)));
  service.send(service.mainThread(section.id).id, ask("主线"));
  await settle();
  expect(asked.map(({ request }) => request.turns.at(-1)?.text)).toEqual(["问0", "问1", "主线"]);
  await service.stop(sides[2]?.id ?? "");
  expect(service.messages(sides[2]?.id ?? "")[1]).toMatchObject({ status: "interrupted" });
  asked[1]?.done();
  await settle();
  expect(asked).toHaveLength(4);
  expect(asked[3]?.request.turns.at(-1)?.text).toBe("问3");
});

test("the AI finds the section in view first, and where its side questions started", async () => {
  const { service, section, other, asked } = await study();
  const answer = async (thread: string, text: string) => {
    const ids = service.send(thread, ask(text));
    await settle();
    asked.at(-1)?.say(`答${text}`); asked.at(-1)?.done();
    await settle();
    return ids.assistantMessageId;
  };
  await answer(service.mainThread(other.id).id, "别节的问题");
  const main = service.mainThread(section.id);
  const first = await answer(main.id, "怎么工作");
  await answer(main.id, "又一个");
  const side = service.openSide(section.id, { messageId: first, quote: "工作" });
  const deeper = await answer(side.id, "侧一");
  await answer(service.openSide(section.id, { messageId: deeper, quote: "侧" }).id, "侧二");
  service.send(main.id, ask("整理"));
  await settle();
  const lines = asked.at(-1)?.use("search_history").text.split("\n") ?? [];
  expect(lines).toHaveLength(4);
  expect(lines[0]).toMatch(/^\[c1\] main conversation.*怎么工作/);
  expect(lines[1]).toMatch(/^\[c2\] side.*about "工作" in the answer to "怎么工作" in c1: 侧一/);
  expect(lines[2]).toMatch(/^\[c3\] side.*about "侧" in the answer to "侧一" in c2: 侧二/);
  expect(lines[3]).toMatch(/^\[c4\] main conversation.*别节的问题/);
  // The side question that started inside another one was given the marked words and nothing of what came before.
  const inner = asked.find(({ request }) => request.turns.at(-1)?.text === "侧二")?.request;
  expect(inner?.turns.map((turn) => turn.text)).toEqual(["<quoted_answer>\n侧\n</quoted_answer>", "侧二"]);
  expect(inner?.system).toBe("");
  expect(inner?.tools.map((tool) => tool.name)).not.toContain("search_history");
});

test("the AI is told the same beginning as the tree shows, also when the stored one is damaged", async () => {
  const { service, section, other, asked, db } = await study();
  const elsewhere = service.send(service.mainThread(other.id).id, ask("别节的问题"));
  const main = service.mainThread(section.id);
  const first = service.send(main.id, ask("怎么工作"));
  await settle();
  asked[0]?.say("别节的回答"); asked[0]?.done(); asked[1]?.say("用广播"); asked[1]?.done();
  await settle();
  const side = service.openSide(section.id, { messageId: first.assistantMessageId, quote: "广播" });
  service.send(side.id, ask("是什么"));
  await settle();
  asked[2]?.say("发给所有人"); asked[2]?.done();
  await settle();
  db.prepare("UPDATE threads SET message_id = ? WHERE id = ?").run(elsewhere.assistantMessageId, side.id);
  expect(treeOf(service.questions(section.id)).map(({ text }) => text)).toEqual(["怎么工作", "是什么"]);
  service.send(main.id, ask("整理"));
  await settle();
  expect(asked[3]?.use("search_history").text).toMatch(/\[c2\] side question, section "[^"]*", about "广播": 是什么/);
});

test("the questions of a section tell where they came from, how often they were followed up and how they ended", async () => {
  const { service, section, asked, open } = await study();
  const main = service.mainThread(section.id);
  const first = service.send(main.id, ask("怎么工作"));
  await settle();
  asked[0]?.say("用广播");
  const side = service.openSide(section.id, { messageId: first.assistantMessageId, quote: "广播" });   // while that is still being written
  const second = service.send(side.id, ask("是什么"));
  const book159 = service.openSide(section.id, { selection: picked({ text: "高速缓存" }) });
  service.send(book159.id, ask("解释"));
  service.openSide(section.id, null);   // nothing was asked in it
  await settle();
  expect(service.questions(section.id).map(({ status }) => status)).toEqual(["answering", "answering", "answering"]);
  asked[0]?.done(); asked[1]?.say("发给所有人"); asked[1]?.done(); asked[2]?.fail(quota());
  await settle();
  const third = service.send(side.id, ask("再细一点"));
  service.send(main.id, { ...ask("过期"), quote: { messageId: first.assistantMessageId, quote: "用" } });
  await settle();
  const rows = service.questions(section.id);
  expect(rows).toMatchObject([
    { threadId: main.id, kind: "main", messageId: first.userMessageId, text: "怎么工作", about: null, from: null, answers: [first.assistantMessageId], followUps: 0, status: "done" },
    { threadId: side.id, kind: "side", messageId: second.userMessageId, text: "是什么", about: { quote: "广播" }, from: first.assistantMessageId, answers: [second.assistantMessageId, third.assistantMessageId], followUps: 1, status: "answering" },
    { threadId: book159.id, kind: "side", text: "解释", about: { page: 1, text: "高速缓存" }, from: null, followUps: 0, status: "unfinished" },
    { threadId: main.id, text: "过期", about: { quote: "用" }, from: null, status: "answering" },
  ]);
  expect(rows.map(({ order }) => order)).toEqual(rows.map(({ order }) => order).toSorted((a, b) => a - b));
  expect(open().questions(section.id).map(({ status }) => status)).toEqual(["done", "unfinished", "unfinished", "unfinished"]);   // after a crash
  expect(service.thread(side.id)).toEqual(side);
  expect(() => service.questions("none")).toThrow(code("section_missing"));
});

test("text is saved while it arrives, and what a crash leaves is marked interrupted at the next start", async () => {
  const { service, section, asked, open } = await study({ saveEveryMs: 20 });
  const { id } = service.mainThread(section.id);
  service.send(id, ask("讲"));
  await settle();
  asked[0]?.say("第一句。");
  await new Promise((done) => setTimeout(done, 40));
  expect(service.messages(id)[1]).toMatchObject({ status: "streaming", text: "第一句。" });
  expect(open().messages(id)[1]).toMatchObject({ status: "interrupted", text: "第一句。", error: { retryable: true } });
});

test("stopping keeps what had arrived", async () => {
  const { service, section, asked } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("讲"));
  await settle();
  asked[0]?.say("一半");
  await settle();
  await service.stop(id);
  expect(asked[0]?.request.signal.aborted).toBe(true);
  expect(service.messages(id)[1]).toMatchObject({ status: "interrupted", text: "一半", error: { code: "stopped" } });
  await service.stop(id);   // nothing to stop is not an error
});

test("a failed answer keeps the question; trying again uses it instead of adding another", async () => {
  const { service, section, asked, texts } = await study();
  const { id } = service.mainThread(section.id);
  const { userMessageId, assistantMessageId } = service.send(id, ask("难题"));
  await settle();
  asked[0]?.fail(quota());
  await settle();
  expect(service.messages(id)).toMatchObject([{ id: userMessageId, text: "难题" }, { status: "failed", error: { code: "quota_exceeded", message: "额度用完了。", retryable: false } }]);
  service.retry(assistantMessageId);
  expect(service.messages(id)[1]).toMatchObject({ status: "streaming", error: null, text: "" });
  expect(() => service.retry(assistantMessageId)).toThrow(code("thread_busy"));
  await settle();
  expect(texts(1).match(/难题/g)).toHaveLength(1);
  asked[1]?.say("解"); asked[1]?.done();
  await settle();
  expect(service.messages(id)).toHaveLength(2);
  expect(() => service.retry(assistantMessageId)).toThrow(code("nothing_to_retry"));
});

test("an answer broken off half-way is interrupted, and only the last one can be tried again", async () => {
  const { service, section, asked } = await study();
  const { id } = service.mainThread(section.id);
  const first = service.send(id, ask("一"));
  await settle();
  asked[0]?.say("半"); asked[0]?.fail(new WlError("network", "stream_interrupted", "断开了。", { retryable: true }));
  await settle();
  expect(service.messages(id)[1]).toMatchObject({ status: "interrupted", text: "半", error: { code: "stream_interrupted" } });
  service.send(id, ask("二"));
  await service.stop(id);
  expect(() => service.retry(first.assistantMessageId)).toThrow(code("nothing_to_retry"));
  expect(() => service.retry("nope")).toThrow(code("message_missing"));
});

test("an answer without any words is a failure", async () => {
  const { service, section, asked } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("一"));
  await settle();
  asked[0]?.done();
  await settle();
  expect(service.messages(id)[1]).toMatchObject({ status: "failed", error: { code: "empty_answer", retryable: true } });
});

test("an unforeseen failure ends the answer instead of leaving it streaming, and is logged", async () => {
  const { service, section, asked, logged } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("一"));
  await settle();
  asked[0]?.fail(new TypeError("secret 正文") as unknown as WlError);
  await settle();
  expect(service.messages(id)[1]).toMatchObject({ status: "failed", error: { code: "internal" } });
  expect(logged.join()).toContain("TypeError");
  expect(logged.join()).not.toContain("secret");
});

test("whoever listens gets everything first and then only what is added; leaving does not stop the answer", async () => {
  const { service, section, asked } = await study();
  const { id } = service.mainThread(section.id);
  const early: StudyEvent[] = [];
  const leave = service.subscribe(id, (event) => early.push(event));
  const { assistantMessageId } = service.send(id, ask("讲"));
  await settle();
  asked[0]?.say("甲");
  await settle();
  leave();
  asked[0]?.say("乙");
  await settle();
  const late: StudyEvent[] = [];
  service.subscribe(id, (event) => late.push(event));
  asked[0]?.say("丙 cite"); asked[0]?.done();
  await settle();
  expect(early.map((event) => event.type)).toEqual(["snapshot", "message", "message", "delta"]);
  expect(late[0]).toMatchObject({ type: "snapshot", messages: [{ text: "讲" }, { text: "甲乙", status: "streaming" }] });
  expect(late.slice(1)).toMatchObject([{ type: "delta", messageId: assistantMessageId, text: "丙" }, { type: "delta", text: " cite" },
    { type: "message", message: { status: "done", text: "甲乙丙 cite" } }]);
});

test("each answer leaves one line in the log, without any words of the conversation", async () => {
  const { service, section, asked, logged } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("机密问题"));
  await settle();
  asked[0]?.say("机密回答"); asked[0]?.use("search_book", { words: "机密词" }); asked[0]?.use("write_file", { name: "机密名.md", content: "x" }); asked[0]?.done();
  await settle();
  expect(logged).toHaveLength(1);
  expect(JSON.parse(logged[0] ?? "")).toEqual({
    event: "answer", kind: "main", outcome: "done", code: null, ms: expect.any(Number) as number, first_ms: expect.any(Number) as number, input: 10, cached: 4, output: 2, rounds: 1, tools: 2,
  });
  expect(logged[0]).not.toContain("机密");
});

test("things that do not belong together are refused", async () => {
  const { service, section, other } = await study();
  const main = service.mainThread(section.id);
  expect(() => service.mainThread("nope")).toThrow(code("section_missing"));
  expect(() => service.messages("nope")).toThrow(code("thread_missing"));
  expect(() => service.send(main.id, { text: "x", selection: picked({ page: 9 }), quote: null, page: null })).toThrow(code("bad_selection"));
  expect(() => service.send(main.id, { text: "x", selection: picked({ blockIds: ["nope"] }), quote: null, page: null })).toThrow(code("bad_selection"));
  service.send(main.id, ask("x"));
  const question = service.messages(main.id)[0]?.id ?? "";
  expect(() => service.openSide(section.id, { messageId: question, quote: "x" })).toThrow(code("bad_origin"));
  expect(() => service.openSide(other.id, { messageId: service.messages(main.id)[1]?.id ?? "", quote: "x" })).toThrow(code("bad_origin"));
  const elsewhere = service.mainThread(other.id);
  expect(() => service.send(elsewhere.id, { ...ask("x"), quote: { messageId: service.messages(main.id)[1]?.id ?? "", quote: "x" } })).toThrow(code("bad_origin"));
  expect(service.messages(elsewhere.id)).toEqual([]);
});

test("a side question can start from nothing at all, and still knows nothing of the main conversation", async () => {
  const { service, section, asked, store, book } = await study();
  service.send(service.mainThread(section.id).id, ask("主线问题"));
  const side = service.openSide(section.id, null);
  expect(side).toMatchObject({ kind: "side", origin: null });
  service.send(side.id, ask("随便问问"));
  await settle();
  expect(asked[1]?.request.system).toBe("");
  expect(asked[1]?.request.turns).toEqual([{ role: "user", text: "随便问问", images: [] }]);
  expect(asked[1]?.request.tools.map((tool) => tool.name)).not.toContain("search_history");
  expect(store.pastConversations(book.id).map(({ thread }) => thread.kind)).toEqual(["main", "side"]);
});

test("words of an answer can be asked about in the main conversation, and stay with that question", async () => {
  const { service, section, asked, open } = await study();
  const { id } = service.mainThread(section.id);
  const { assistantMessageId } = service.send(id, ask("讲"));
  await settle();
  asked[0]?.say("间接寻址需要两次访存。"); asked[0]?.done();
  await settle();
  const quote = { messageId: assistantMessageId, quote: "两次访存" };
  service.send(id, { ...ask("为什么"), quote });
  await settle();
  const sent = "<quoted_answer>\n两次访存\n</quoted_answer>\n\n为什么";
  expect(asked[1]?.request.turns.at(-1)?.text).toBe(sent);
  asked[1]?.say("因为"); asked[1]?.done();
  await settle();
  expect(open().messages(id)[2]).toMatchObject({ text: "为什么", quote, selection: null });
  service.send(id, ask("继续"));
  await settle();
  expect(asked[2]?.request.turns[2]?.text).toBe(sent);
});

test("a section of one's own that was only opened can still be removed", async () => {
  const { service, library, book } = await study();
  const [own] = library.replaceManualSections(book.id, [], [{ title: "自己的", startPage: 1, endPage: 1 }]);
  if (!own) throw new Error("the section was not stored");
  const thread = service.mainThread(own.id);
  expect(library.replaceManualSections(book.id, [{ id: own.id, title: own.title, startPage: 1, endPage: 1 }], [])).toEqual([]);   // opened, never used
  expect(() => service.messages(thread.id)).toThrow(code("thread_missing"));
});

test("a section of one's own that has a conversation cannot be removed, and the conversation stays", async () => {
  const { service, library, book } = await study();
  const [own] = library.replaceManualSections(book.id, [], [{ title: "自己的", startPage: 1, endPage: 1 }]);
  if (!own) throw new Error("the section was not stored");
  const thread = service.mainThread(own.id);
  const base = [{ id: own.id, title: own.title, startPage: 1, endPage: 1 }];
  service.send(thread.id, ask("问"));
  expect(() => library.replaceManualSections(book.id, base, [])).toThrow(code("section_in_use"));
  expect(service.messages(thread.id)).toHaveLength(2);
});

test("trying again never leaves less than there was", async () => {
  const { service, section, asked, open } = await study({ saveEveryMs: 1 });
  const { id } = service.mainThread(section.id);
  const { assistantMessageId } = service.send(id, ask("讲"));
  const broken = () => new WlError("network", "offline", "连不上。", { retryable: true });
  await settle();
  asked[0]?.say("很长的前半段。"); asked[0]?.fail(broken());
  await settle();
  const before = { status: "interrupted", text: "很长的前半段。" };
  service.retry(assistantMessageId);
  expect(service.messages(id)[1]).toMatchObject({ status: "streaming", text: "" });
  expect(open().messages(id)[1]).toMatchObject(before);   // WL ends here
  await settle();
  asked[1]?.say("短");
  await settle();
  expect(open().messages(id)[1]).toMatchObject(before);
  asked[1]?.fail(broken());
  await settle();
  expect(service.messages(id)[1]).toMatchObject({ ...before, error: { code: "offline" } });
  service.retry(assistantMessageId);
  await settle();
  asked[2]?.say("完整"); asked[2]?.done();
  await settle();
  expect(open().messages(id)[1]).toMatchObject({ status: "done", text: "完整" });
});

test("an answer that could not be stored is logged as such", async () => {
  const { db, service, section, asked, logged } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("讲"));
  await settle();
  db.exec("CREATE TRIGGER full BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  asked[0]?.say("好"); asked[0]?.done();
  await settle();
  expect(JSON.parse(logged.at(-1) ?? "")).toMatchObject({ event: "answer", outcome: "interrupted", code: "store_failed" });
});

test("trying again keeps what an answer without words had done, unless the new one does more", async () => {
  const { service, section, asked, open } = await study();
  const { id } = service.mainThread(section.id);
  const { assistantMessageId } = service.send(id, ask("讲"));
  await settle();
  asked[0]?.use("write_file", { name: "a.html", content: "<p>1</p>" });
  await settle();
  await service.stop(id);
  service.retry(assistantMessageId);
  await settle();
  asked[1]?.fail(new WlError("network", "offline", "连不上。", { retryable: true }));
  await settle();
  expect(open().messages(id)[1]).toMatchObject({ steps: [{ kind: "write", name: "a.html" }], files: [{ name: "a.html" }], error: { code: "offline" } });
});

test("the answer being written is not one of the earlier conversations", async () => {
  const { service, section, asked } = await study({ saveEveryMs: 1 });
  const { id } = service.mainThread(section.id);
  service.send(id, ask("讲"));
  await settle();
  asked[0]?.say("正在写的开头");
  await settle();
  await new Promise((done) => setTimeout(done, 20));
  expect(asked[0]?.use("search_history", { words: "开头" }).text).toBe("Nothing found.");
});

test("a mark that was cut off with the answer is not kept", async () => {
  const { service, section, asked, open } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("讲"));
  await settle();
  asked[0]?.say("见表 citeturn0sea"); asked[0]?.fail(new WlError("network", "offline", "连不上。", { retryable: true }));
  await settle();
  expect(open().messages(id)[1]).toMatchObject({ status: "interrupted", text: "见表" });
});

test("a complete answer keeps its last words, whatever they look like", async () => {
  const { service, section, asked } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("讲"));
  await settle();
  asked[0]?.say("它写成 citeturn"); asked[0]?.done();
  await settle();
  expect(service.messages(id)[1]).toMatchObject({ status: "done", text: "它写成 citeturn" });
});

test("what a crash left of an answer is part of the conversation from then on", async () => {
  const { service, section, asked, store } = await study();
  const { id } = service.mainThread(section.id);
  const { assistantMessageId } = store.addQuestion(id, "先问", null, null, 1, null);
  store.update(assistantMessageId, { text: "写到一半", citations: [], steps: [], sources: [], files: [], usage: null, status: "streaming", error: null });
  service.send(id, ask("最后一句是什么意思"));
  await settle();
  expect(asked[0]?.request.turns.map(({ text }) => text)).toEqual(["先问", "写到一半", "最后一句是什么意思"]);
});

test("the note that is open when a question is asked is known to its answer, also when it is tried again", async () => {
  const { service, section, workspaces, book, asked } = await study();
  workspaces.of(book.id).save("notes/ARP.md", "一");
  const { id } = service.mainThread(section.id);
  const { assistantMessageId } = service.send(id, { text: "问", selection: null, quote: null, page: 1, note: "ARP" });
  await settle();
  expect(asked[0]?.use("list_files").text).toContain("open beside");
  asked[0]?.fail(new WlError("network", "offline", "连不上。", { retryable: true }));
  await settle();
  service.retry(assistantMessageId);
  await settle();
  expect(asked[1]?.use("list_files").text).toContain("open beside");
});

test("what the AI did to a note is stored with its answer", async () => {
  const { service, section, asked, store } = await study();
  const { id } = service.mainThread(section.id);
  const { assistantMessageId } = service.send(id, { text: "记", selection: null, quote: null, page: 1 });
  await settle();
  asked[0]?.use("write_file", { name: "notes/ARP.md", content: "一" });
  asked[0]?.say("好"); asked[0]?.done();
  await settle();
  expect(store.message(assistantMessageId).steps).toEqual([{ kind: "write", name: "notes/ARP.md", failed: false, change: { before: null, after: expect.stringMatching(/^[0-9a-f]{64}$/) as string } }]);
});

test("a change of a note stays with the answer when it is tried again, whichever attempt is shown", async () => {
  const { service, section, asked, logged } = await study();
  const { id } = service.mainThread(section.id);
  const { assistantMessageId } = service.send(id, { text: "记", selection: null, quote: null, page: 1 });
  const cut = () => new WlError("network", "stream_interrupted", "断开了。", { retryable: true });
  const pages = () => service.messages(id)[1]?.steps.flatMap((step) => step.kind === "write" && step.change ? [step.name] : []);
  await settle();
  asked[0]?.use("write_file", { name: "notes/一.md", content: "一" });
  asked[0]?.say("一段比较长的话。"); asked[0]?.fail(cut());
  await settle();
  service.retry(assistantMessageId);
  await settle();
  expect(pages()).toEqual(["notes/一.md"]);
  asked[1]?.use("write_file", { name: "notes/二.md", content: "二" });
  asked[1]?.say("短。"); asked[1]?.fail(cut());
  await settle();
  expect(service.messages(id)[1]?.text).toBe("一段比较长的话。");
  expect(pages()).toEqual(["notes/一.md", "notes/二.md"]);
  service.retry(assistantMessageId);
  await settle();
  asked[2]?.say("完整的回答。"); asked[2]?.done();
  await settle();
  expect(service.messages(id)[1]).toMatchObject({ text: "完整的回答。", status: "done" });
  expect(logged.map((line) => (JSON.parse(line) as { tools: number }).tools)).toEqual([1, 1, 0]);   // each attempt counts its own
  expect(pages()).toEqual(["notes/一.md", "notes/二.md"]);
});

test("a change of a note is stored with the answer at once, so that a crash does not separate them", async () => {
  const { service, section, asked, store } = await study();
  const { id } = service.mainThread(section.id);
  const { assistantMessageId } = service.send(id, { text: "记", selection: null, quote: null, page: 1 });
  await settle();
  asked[0]?.use("write_file", { name: "notes/一.md", content: "一" });
  expect(store.message(assistantMessageId).steps).toMatchObject([{ kind: "write", change: { before: null } }]);
});
