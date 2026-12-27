import { expect, test } from "vitest";
import type { StudyEvent } from "../shared/contracts.ts";
import { WlError } from "../server/errors.ts";
import { PNG, picked, settle, study } from "./fixtures/study.ts";

const NO_WORK = { steps: [], sources: [], files: [], usage: null };
const ask = (text: string) => ({ text, selection: null, page: null });
const quota = () => new WlError("resource", "quota_exceeded", "额度用完了。");
const code = (name: string) => expect.objectContaining({ code: name }) as unknown;

test("a question is answered, its citations become pages, and both are there after a restart", async () => {
  const { service, section, asked, open, texts } = await study();
  const thread = service.mainThread(section.id);
  expect(service.mainThread(section.id)).toEqual(thread);
  const ids = service.send(thread.id, { text: "为什么", selection: picked({ text: "间接寻址" }), page: null });
  await settle();
  expect(texts(0)).toContain("[b2] 第2页的正文");
  expect(texts(0)).not.toContain("第4页");
  expect(texts(0)).toContain("间接寻址");
  asked[0]?.say("因为[b"); asked[0]?.say("2]。"); asked[0]?.done();
  await settle();
  expect(open().messages(thread.id)).toEqual([
    { id: ids.userMessageId, threadId: thread.id, order: 0, role: "user", text: "为什么", status: "done", error: null, citations: [], ...NO_WORK,
      selection: { id: expect.any(String) as string, page: 1, text: "间接寻址", hasImage: false } },
    { id: ids.assistantMessageId, threadId: thread.id, order: 1, role: "assistant", text: "因为（p.2）。", status: "done", error: null, citations: [{ ref: "b2", page: 2 }], ...NO_WORK, selection: null },
  ]);
});

test("a side question is answered while the main one still is; it sees the main conversation, never the other way round", async () => {
  const { service, section, asked, texts } = await study();
  const main = service.mainThread(section.id);
  service.send(main.id, ask("主线问题"));
  await settle();
  asked[0]?.say("主线回答"); asked[0]?.done();
  await settle();
  service.send(main.id, ask("继续"));
  const side = service.openSide(section.id, { messageId: service.messages(main.id)[1]?.id ?? "", quote: "回答的一部分" });
  service.send(side.id, ask("侧面的疑问"));
  await settle();
  expect(asked).toHaveLength(3);
  expect(texts(2)).toMatch(/主线回答[^]*回答的一部分[^]*侧面的疑问/);
  asked[2]?.say("侧面的回答"); asked[2]?.done(); asked[1]?.done();
  await settle();
  service.send(main.id, ask("再继续"));
  await settle();
  expect(texts(3)).toContain("主线问题");
  expect(texts(3)).not.toContain("侧面");
});

test("side questions are listed with what they started from; one that was never asked is not", async () => {
  const { service, section, other } = await study();
  const first = service.openSide(section.id, { selection: picked({ image: PNG }) });
  service.openSide(section.id, { selection: picked() });
  service.send(first.id, ask("问一"));
  expect(service.listSides(section.id)).toEqual([{ question: "问一", thread: first }]);
  expect(first).toMatchObject({ kind: "side", origin: { selection: { page: 1, text: "选中的话", hasImage: true } } });
  expect(service.listSides(other.id)).toEqual([]);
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

test("a fourth answer waits for one of three to end, and can be stopped while it waits", async () => {
  const { service, section, asked } = await study();
  const sides = Array.from({ length: 5 }, () => service.openSide(section.id, { selection: picked() }));
  sides.forEach((side, i) => service.send(side.id, ask(`问${i}`)));
  await settle();
  expect(asked).toHaveLength(3);
  await service.stop(sides[3]?.id ?? "");
  expect(service.messages(sides[3]?.id ?? "")[1]).toMatchObject({ status: "interrupted" });
  asked[1]?.done();
  await settle();
  expect(asked).toHaveLength(4);
  expect(asked[3]?.request.turns.at(-1)?.text).toBe("问4");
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
  asked[0]?.say("丙[b1]"); asked[0]?.done();
  await settle();
  expect(early.map((event) => event.type)).toEqual(["snapshot", "message", "message", "delta"]);
  expect(late[0]).toMatchObject({ type: "snapshot", messages: [{ text: "讲" }, { text: "甲乙", status: "streaming" }] });
  expect(late.slice(1)).toMatchObject([{ type: "delta", messageId: assistantMessageId, text: "丙" }, { type: "delta", text: "（p.1）" },
    { type: "message", message: { status: "done", text: "甲乙丙（p.1）", citations: [{ page: 1 }] } }]);
});

test("each answer leaves one line in the log, without any words of the conversation", async () => {
  const { service, section, asked, logged } = await study();
  const { id } = service.mainThread(section.id);
  service.send(id, ask("机密问题"));
  await settle();
  asked[0]?.say("机密回答"); asked[0]?.done();
  await settle();
  expect(logged).toHaveLength(1);
  expect(JSON.parse(logged[0] ?? "")).toEqual({
    event: "answer", kind: "main", outcome: "done", code: null, ms: expect.any(Number) as number, first_ms: expect.any(Number) as number, input: 10, cached: 4, output: 2,
  });
});

test("things that do not belong together are refused", async () => {
  const { service, section, other } = await study();
  const main = service.mainThread(section.id);
  expect(() => service.mainThread("nope")).toThrow(code("section_missing"));
  expect(() => service.messages("nope")).toThrow(code("thread_missing"));
  expect(() => service.send(main.id, { text: "x", selection: picked({ page: 9 }), page: null })).toThrow(code("bad_selection"));
  expect(() => service.send(main.id, { text: "x", selection: picked({ blockIds: ["nope"] }), page: null })).toThrow(code("bad_selection"));
  service.send(main.id, ask("x"));
  const question = service.messages(main.id)[0]?.id ?? "";
  expect(() => service.openSide(section.id, { messageId: question, quote: "x" })).toThrow(code("bad_origin"));
  expect(() => service.openSide(other.id, { messageId: service.messages(main.id)[1]?.id ?? "", quote: "x" })).toThrow(code("bad_origin"));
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
  asked[0]?.say("很长的前半段[b1]。"); asked[0]?.fail(broken());
  await settle();
  const before = { status: "interrupted", text: "很长的前半段（p.1）。", citations: [{ ref: "b1", page: 1 }] };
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
  expect(open().messages(id)[1]).toMatchObject({ status: "done", text: "完整", citations: [] });
});

test("a citation that had arrived when the answer broke off is kept, half of one is not", async () => {
  const { service, section, asked } = await study();
  const side = () => service.openSide(section.id, { selection: picked() }).id;
  const [whole, half] = [side(), side()];
  for (const id of [whole, half]) service.send(id, ask("问"));
  await settle();
  const cut = () => new WlError("network", "stream_interrupted", "断开了。", { retryable: true });
  asked[0]?.say("结论[b2]"); asked[0]?.fail(cut());
  asked[1]?.say("结论[b1][b"); asked[1]?.fail(cut());
  await settle();
  expect(service.messages(whole)[1]).toMatchObject({ text: "结论（p.2）", citations: [{ ref: "b2", page: 2 }] });
  expect(service.messages(half)[1]).toMatchObject({ text: "结论（p.1）" });
});

test("a side question sees the last three complete rounds, whatever the main conversation is doing", async () => {
  const { service, section, asked, texts } = await study();
  const main = service.mainThread(section.id);
  for (let i = 0; i < 4; i++) {
    service.send(main.id, ask(`主问${i}`));
    await settle();
    asked[i]?.say(`主答${i}`); asked[i]?.done();
    await settle();
  }
  service.send(main.id, ask("主问4"));
  service.send(service.openSide(section.id, { selection: picked() }).id, ask("侧"));
  await settle();
  expect(texts(5).match(/主[问答]\d/g)).toEqual(["主问1", "主答1", "主问2", "主答2", "主问3", "主答3"]);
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
