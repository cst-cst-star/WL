import { expect, test } from "vitest";
import { Hono } from "hono";
import { StudyEvent, type Message, type Thread } from "../shared/contracts.ts";
import { WlError } from "../server/errors.ts";
import { errorResponse } from "../server/http/respond.ts";
import { threadRoutes } from "../server/http/threads.ts";
import { PNG, picked, settle, study } from "./fixtures/study.ts";

async function setup() {
  const world = await study();
  const app = new Hono().route("/", threadRoutes({ study: world.service }));
  app.onError((error, c) => { if (error instanceof WlError) return errorResponse(c, error); throw error; });
  const send = (method: string, url: string, body?: unknown) =>
    app.request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  const open = async (id: string) => await (await send("GET", `/sections/${id}/threads`)).json() as { main: Thread };
  return { ...world, app, send, open };
}

/** Reads the event stream of a thread as the browser would. */
function listen(response: Response) {
  const events: StudyEvent[] = [];
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  const ended = (async () => {
    let text = "";
    for (;;) {
      const { value, done } = await reader?.read() ?? { value: undefined, done: true };
      if (done) return;
      text += value;
      const parts = text.split("\n\n");
      text = parts.pop() ?? "";
      for (const part of parts) if (part.startsWith("data: ")) events.push(StudyEvent.parse(JSON.parse(part.slice(6))));
    }
  })();
  return { events, leave: async () => { await reader?.cancel(); await ended; } };
}

test("a section opens with its conversation; a question is accepted at once and its answer arrives as events", async () => {
  const { section, asked, send, open } = await setup();
  const opened = await open(section.id);
  expect(Object.keys(opened)).toEqual(["main"]);
  const { main } = opened;
  const response = await send("GET", `/threads/${main.id}/events`);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const { events, leave } = listen(response);
  const accepted = await send("POST", `/threads/${main.id}/messages`, { text: " 讲 ", selection: null, quote: null, page: null });
  expect(accepted.status).toBe(202);
  await settle();
  asked[0]?.say("一\n\n二"); asked[0]?.done();
  await settle();
  expect(events.map((event) => event.type)).toEqual(["snapshot", "message", "message", "delta", "message"]);
  expect(events[1]).toMatchObject({ message: { text: "讲" } });
  expect(events[3]).toMatchObject({ text: "一\n\n二" });
  expect(events[4]).toMatchObject({ message: { status: "done", text: "一\n\n二" } });
  await leave();
});

test("closing the page does not stop the answer", async () => {
  const { service, section, asked, send, open } = await setup();
  const { main } = await open(section.id);
  const { leave } = listen(await send("GET", `/threads/${main.id}/events`));
  await send("POST", `/threads/${main.id}/messages`, { text: "讲", selection: null, quote: null, page: null });
  await settle();
  await leave();
  asked[0]?.say("好"); asked[0]?.done();
  await settle();
  expect(service.messages(main.id)[1]).toMatchObject({ status: "done", text: "好" });
});

test("a side question starts from a selection, and its picture can be fetched", async () => {
  const { section, send } = await setup();
  const created = await send("POST", `/sections/${section.id}/sides`, { selection: picked({ image: PNG }) });
  expect(created.status).toBe(201);
  const side = await created.json() as Thread;
  await send("POST", `/threads/${side.id}/messages`, { text: "图里是什么", selection: null, quote: null, page: null });
  const id = side.origin && "selection" in side.origin ? side.origin.selection.id : "";
  const image = await send("GET", `/selections/${id}/image`);
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe("iVBORw0KGgo=");
});

test("a side question can be opened without an origin, but only when that is said", async () => {
  const { section, send } = await setup();
  const created = await send("POST", `/sections/${section.id}/sides`, null);
  expect([created.status, await created.json()]).toEqual([201, expect.objectContaining({ kind: "side", origin: null })]);
  expect((await send("POST", `/sections/${section.id}/sides`)).status).toBe(400);
});

test("stopping, trying again, and asking while busy", async () => {
  const { section, send, open } = await setup();
  const { main } = await open(section.id);
  await send("POST", `/threads/${main.id}/messages`, { text: "讲", selection: null, quote: null, page: null });
  const busy = await send("POST", `/threads/${main.id}/messages`, { text: "讲", selection: null, quote: null, page: null });
  expect(busy.status).toBe(409);
  expect(await busy.json()).toMatchObject({ error: { code: "thread_busy" } });
  expect((await send("POST", `/threads/${main.id}/stop`)).status).toBe(204);
  const { events, leave } = listen(await send("GET", `/threads/${main.id}/events`));
  await settle();
  const [snapshot] = events;
  const answer: Message | undefined = snapshot?.type === "snapshot" ? snapshot.messages[1] : undefined;
  expect(answer).toMatchObject({ status: "interrupted" });
  expect((await send("POST", `/messages/${answer?.id}/retry`)).status).toBe(204);
  await leave();
});

test("a book's setting is read with the folder of its workspace, and written", async () => {
  const { book, send, workspaces } = await setup();
  const read = async () => await (await send("GET", `/books/${book.id}/setting`)).json() as unknown;
  expect(await read()).toEqual({ text: "讲完整一些，配上图解、例子和易错点。", webSearch: true, folder: workspaces.of(book.id).folder });
  expect((await send("PUT", `/books/${book.id}/setting`, { text: "", webSearch: false })).status).toBe(204);
  expect(await read()).toMatchObject({ text: "", webSearch: false });
  expect((await send("PUT", `/books/${book.id}/setting`, { text: "x" })).status).toBe(400);
  expect((await send("GET", "/books/nope/setting")).status).toBe(404);
});

test.each([
  ["GET", "/sections/nope/threads", undefined, 404], ["GET", "/threads/nope/events", undefined, 404], ["POST", "/threads/nope/stop", undefined, 204],
  ["POST", "/messages/nope/retry", undefined, 404], ["GET", "/selections/..%2F..%2Fx/image", undefined, 404],
  ["POST", "/threads/nope/messages", { text: "  ", selection: null, quote: null, page: null }, 400], ["POST", "/threads/nope/messages", { text: "x" }, 400],
])("%s %s with %j is answered with %i", async (method, url, body, status) => {
  const { send } = await setup();
  expect((await send(method, url, body)).status).toBe(status);
});

test("the questions of a section and one conversation can be asked for", async () => {
  const { service, section, send, open } = await setup();
  const { main } = await open(section.id);
  const { userMessageId } = service.send(main.id, { text: "<b>一</b>", selection: null, quote: null, page: null });
  expect(await (await send("GET", `/sections/${section.id}/questions`)).json()).toMatchObject([{ messageId: userMessageId, text: "<b>一</b>", status: "answering" }]);
  expect(await (await send("GET", `/threads/${main.id}`)).json()).toEqual(main);
  expect((await send("GET", "/sections/none/questions")).status).toBe(404);
  expect((await send("GET", "/threads/none")).status).toBe(404);
});
