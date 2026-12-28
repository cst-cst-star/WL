import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Note, SaveNote } from "../shared/contracts.ts";
import { ApiFailure } from "../web/api.ts";
import { OpenPage, type PageState } from "../web/notes/open-page.ts";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A server with one page. Versions count up. */
function setup(text = "一") {
  let count = 1;
  const file: { note: Note | null } = { note: { name: "ARP", version: "v1", text, files: [] } };
  const sent: SaveNote[] = [];
  const refuse = (code: string) => Promise.reject(new ApiFailure(code, "这一页刚被改过。", false));
  const write = (now: string) => file.note = { name: "ARP", version: `v${++count}`, text: now, files: [] };
  const api = {
    note: vi.fn(() => file.note ? Promise.resolve(file.note) : refuse("note_missing")),
    saveNote: vi.fn((_book: string, _name: string, save: SaveNote): Promise<Note> => {
      sent.push(save);
      return save.base === (file.note?.version ?? null) ? Promise.resolve(write(save.text)) : refuse("note_changed");
    }),
  };
  const states: PageState[] = [];
  const shown: string[] = [];
  let composing = false;
  const page = new OpenPage(api, "b", file.note as Note, { onState: (state) => states.push(state), onText: (body) => shown.push(body), busy: () => composing });
  const state = () => states.at(-1);
  return { api, file, sent, write, states, state, shown, page, compose: (now: boolean) => { composing = now; } };
}
const second = () => vi.advanceTimersByTimeAsync(1000);
const offline = () => Promise.reject(new ApiFailure("offline", "连不上 WL。", true));

test("typing is saved once it pauses for a second", async () => {
  const { page, sent, state } = setup();
  page.edited("一二");
  await vi.advanceTimersByTimeAsync(900);
  page.edited("一二三");
  await vi.advanceTimersByTimeAsync(900);
  expect(sent).toEqual([]);
  expect([state()?.status, page.unsaved]).toEqual(["waiting", true]);
  await second();
  expect(sent).toEqual([{ text: "一二三", base: "v1" }]);
  expect([state()?.status, page.unsaved]).toEqual(["saved", false]);
});

test("only one save runs at a time, and what was typed meanwhile follows", async () => {
  const { page, api, sent, file } = setup();
  let let1Go: () => void = () => undefined;
  const save = api.saveNote.getMockImplementation()!;
  api.saveNote.mockImplementationOnce(async (...args) => { await new Promise<void>((resolve) => { let1Go = resolve; }); return save(...args); });
  page.edited("甲");
  const first = page.flush();
  page.edited("甲乙");
  const again = page.flush();
  await second();
  expect(api.saveNote).toHaveBeenCalledTimes(1);
  let1Go();
  await Promise.all([first, again]);
  expect(sent.map(({ text }) => text)).toEqual(["甲", "甲乙"]);
  expect(file.note?.text).toBe("甲乙");
});

test("a page that could not be saved keeps its words and can be tried again", async () => {
  const { page, api, state, file } = setup();
  api.saveNote.mockImplementationOnce(offline);
  page.edited("二");
  await second();
  expect(state()).toMatchObject({ status: "failed", problem: "连不上 WL。" });
  expect(page.unsaved).toBe(true);
  await page.flush();
  expect(state()?.status).toBe("saved");
  expect(file.note?.text).toBe("二");
});

test("a save whose answer got lost is not a conflict with itself", async () => {
  const { page, api, state } = setup();
  const save = api.saveNote.getMockImplementation()!;
  api.saveNote.mockImplementationOnce(async (...args) => { await save(...args); return offline(); });
  page.edited("二");
  await second();
  expect(state()?.status).toBe("failed");
  await page.flush();
  expect(state()?.status).toBe("saved");
  page.edited("三");
  await second();
  expect(state()?.status).toBe("saved");
});

test("a change from elsewhere comes in when nothing is unsaved", async () => {
  const { page, write, shown, api, sent } = setup();
  await page.seen("v1");
  expect(api.note).not.toHaveBeenCalled();
  await page.seen(write("AI 写的").version);
  expect(shown).toEqual(["AI 写的"]);
  page.edited("AI 写的，我接着写");
  await second();
  expect(sent).toEqual([{ text: "AI 写的，我接着写", base: "v2" }]);
});

test("nothing comes in while a word is being composed, or typed while it was on its way", async () => {
  const { page, write, shown, compose, api, state } = setup();
  const { version } = write("AI 写的");
  compose(true);
  await page.seen(version);
  expect(shown).toEqual([]);
  compose(false);
  let arrive: () => void = () => undefined;
  const load = api.note.getMockImplementation()!;
  api.note.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { arrive = resolve; }); return load(); });
  const coming = page.seen(version);
  page.edited("我写的");
  arrive();
  await coming;
  expect(shown).toEqual([]);
  await second();
  expect(state()).toMatchObject({ status: "conflict", theirs: { text: "AI 写的" } });
});

test.each(["mine", "theirs"] as const)("a change from elsewhere never replaces unsaved words: the learner chooses %s", async (which) => {
  const { page, write, shown, state, sent, file } = setup();
  page.edited("我写的");
  await page.seen(write("AI 写的").version);
  expect(state()).toMatchObject({ status: "conflict", theirs: { text: "AI 写的", version: "v2" } });
  expect([shown, page.unsaved]).toEqual([[], true]);
  await second();
  await page.flush();
  expect(sent).toHaveLength(1);   // not again before the learner has chosen
  await page.choose(which);
  expect(state()?.status).toBe("saved");
  expect(file.note?.text).toBe(which === "mine" ? "我写的" : "AI 写的");
  expect(shown).toEqual(which === "mine" ? [] : ["AI 写的"]);
});

test("words typed while a conflict comes to light are part of it", async () => {
  const { page, write, api, sent, state } = setup();
  write("AI 写的");
  const load = api.note.getMockImplementation()!;
  api.note.mockImplementationOnce(() => { page.edited("我写的，还有"); return load(); });
  page.edited("我写的");
  await second();
  await second();
  expect(sent.map(({ text }) => text)).toEqual(["我写的", "我写的，还有"]);   // the server keeps every text it refuses
  expect(state()?.status).toBe("conflict");
});

test("a page that is gone closes, unless it holds unsaved words", async () => {
  const one = setup();
  await one.page.seen(null);   // an old list
  expect(one.state()?.status).not.toBe("gone");
  one.file.note = null;
  await one.page.seen(null);
  expect(one.state()?.status).toBe("gone");

  const two = setup();
  two.page.edited("我写的");
  two.file.note = null;
  await two.page.seen(null);
  expect(two.state()).toMatchObject({ status: "conflict", theirs: null });
  await two.page.choose("mine");
  expect(two.file.note).toMatchObject({ text: "我写的" });
  expect(two.state()?.status).toBe("saved");
});

test("a page with a BOM and Windows line ends is saved byte for byte but for the change", async () => {
  const { page, sent } = setup("\uFEFF一\r\n二\r\n");
  expect(page.text).toBe("一\n二\n");
  page.edited("一\n新\n二\n");
  await second();
  expect(sent[0]?.text).toBe("\uFEFF一\r\n新\r\n二\r\n");
});

test("a word that is still being composed is not saved by the clock, but leaving saves all there is", async () => {
  const { page, sent, compose } = setup();
  compose(true);
  page.edited("一ni hao");
  await vi.advanceTimersByTimeAsync(5000);
  expect(sent).toEqual([]);
  page.edited("一你好");
  compose(false);
  await second();
  expect(sent).toEqual([{ text: "一你好", base: "v1" }]);
  compose(true);
  page.edited("一你好ma");
  await page.flush();
  expect(sent.at(-1)?.text).toBe("一你好ma");
});

test("a change from elsewhere waits for the word being composed, also when something is unsaved", async () => {
  const { page, write, sent, compose, state } = setup();
  compose(true);
  page.edited("一ni");
  await page.seen(write("AI 写的").version);
  await second();
  expect([sent, state()?.status]).toEqual([[], "waiting"]);
  page.edited("一你");
  compose(false);
  await second();
  expect(state()?.status).toBe("conflict");
});

test("while a save is on its way, a word being composed is neither saved after it nor broken off by its refusal", async () => {
  const { page, api, sent, compose, write, state } = setup();
  const save = api.saveNote.getMockImplementation()!;
  let arrive: () => void = () => undefined;
  const slowly = async (...args: Parameters<typeof save>) => { await new Promise<void>((resolve) => { arrive = resolve; }); return save(...args); };
  api.saveNote.mockImplementationOnce(slowly);
  page.edited("一二");
  await second();
  compose(true);
  page.edited("一二ni");
  arrive();
  await second();
  expect(sent.map(({ text }) => text)).toEqual(["一二"]);
  page.edited("一二你");
  compose(false);
  api.saveNote.mockImplementationOnce(slowly);
  await second();
  compose(true);
  page.edited("一二你ha");
  write("AI 写的");
  arrive();
  await second();
  expect(state()?.status).toBe("waiting");
  compose(false);
  await second();
  expect(state()?.status).toBe("conflict");
});

test("text taken back while its save is on its way still counts as unsaved", async () => {
  const { page, api, file } = setup();
  const save = api.saveNote.getMockImplementation()!;
  let arrive: () => void = () => undefined;
  api.saveNote.mockImplementationOnce(async (...args) => { await new Promise<void>((resolve) => { arrive = resolve; }); return save(...args); });
  page.edited("一二");
  await second();
  page.edited("一");
  expect(page.unsaved).toBe(true);
  arrive();
  await second();
  await second();
  expect(file.note?.text).toBe("一");
  expect(page.unsaved).toBe(false);
});

test("a changed page that cannot be read says so instead of passing for saved, until it can be", async () => {
  const { page, api, state, write, shown } = setup();
  const { version } = write("AI 写的");
  api.note.mockImplementationOnce(offline);
  await page.seen(version);
  expect(state()).toBeUndefined();   // the next look asks again
  api.note.mockImplementationOnce(() => Promise.reject(new ApiFailure("file_too_large", "这个文件太大了。", false)));
  await page.seen(version);
  expect(state()).toMatchObject({ status: "failed", problem: "这个文件太大了。" });
  await page.seen(version);
  expect([state()?.status, shown]).toEqual(["saved", ["AI 写的"]]);
});

test("nothing is saved during a conflict, also when a pause was running as it came to light", async () => {
  const { page, api, sent, write, state } = setup();
  const save = api.saveNote.getMockImplementation()!;
  let arrive: () => void = () => undefined;
  api.saveNote.mockImplementationOnce(async (...args) => { await new Promise<void>((resolve) => { arrive = resolve; }); return save(...args); });
  page.edited("一二");
  await second();
  page.edited("一二三");
  page.edited("一二");
  write("AI 写的");
  arrive();
  await vi.advanceTimersByTimeAsync(3000);
  expect(state()?.status).toBe("conflict");
  expect(sent).toHaveLength(1);
});
