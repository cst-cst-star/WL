import { vi } from "vitest";

export type Call = { url: string; headers: Headers; body: string };
type Answer = (call: Call, signal: AbortSignal | null) => Response | Promise<Response>;

/** Replaces the network. Every request is recorded; one without an answer here fails the test. */
export function fakeNetwork(answers: Record<string, Answer>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = init.body instanceof URLSearchParams ? init.body.toString() : typeof init.body === "string" ? init.body : "";
    const call = { url, headers: new Headers(init.headers), body };
    calls.push(call);
    const answer = Object.entries(answers).find(([part]) => url.includes(part))?.[1];
    if (!answer) throw new Error(`unexpected request to ${new URL(url).origin}`);
    return answer(call, init.signal ?? null);
  });
  return calls;
}

export const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const sse = (events: Record<string, unknown>[]) => events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
type Item = Record<string, unknown>;
const message = (text: string, annotations: Item[] = []): Item =>
  ({ type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations }] });

/** The closing events of a round whose finished items are `output`. */
const closing = (output: Item[], end: "completed" | "incomplete"): Item[] => [
  ...output.map((done, i) => ({ type: "response.output_item.done", output_index: i, item: done })), {
    type: `response.${end}`,
    response: {
      id: "r1", status: end, output, ...(end === "incomplete" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
      usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 107 },
    },
  }];
const CREATED = { type: "response.created", response: { id: "r1", status: "in_progress" } };
const stream = (body: string | ReadableStream<Uint8Array>) => new Response(body, { headers: { "content-type": "text/event-stream" } });

const words = (parts: string[]): Item[] => [
  { type: "response.output_item.added", output_index: 0, item: { ...message(""), status: "in_progress", content: [] } },
  { type: "response.content_part.added", output_index: 0, content_index: 0, item_id: "m1", part: { type: "output_text", text: "", annotations: [] } },
  ...parts.map((delta) => ({ type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: "m1", delta })),
];

/** An answer in the wire format of the Responses API, sent in `parts`. `end` "cut" stops without the closing event. */
export const answer = (parts: string[], end: "completed" | "incomplete" | "cut" = "completed"): Response =>
  stream(sse([CREATED, ...words(parts), ...(end === "cut" ? [] : closing([message(parts.join(""))], end))]));

/** The same, with a pause of `ms` before every part. */
export function slowAnswer(parts: string[], ms: number): Response {
  const pieces = [[CREATED], ...words(parts).map((event) => [event]), closing([message(parts.join(""))], "completed")];
  return stream(new ReadableStream<Uint8Array>({ async pull(controller) {
    const next = pieces.shift();
    if (!next) return controller.close();
    await new Promise((resolve) => setTimeout(resolve, ms));
    controller.enqueue(new TextEncoder().encode(sse(next)));
  } }));
}

/** A round that ends by asking for tools. */
export function toolCalls(calls: { name: string; input: unknown }[], end: "completed" | "incomplete" = "completed"): Response {
  const items = calls.map(({ name, input }, i) => (
    { type: "function_call", id: `fc_${i}`, call_id: `call_${i}`, name, arguments: JSON.stringify(input), status: "completed" }));
  return stream(sse([CREATED, ...items.flatMap((item, i) => [
    { type: "response.output_item.added", output_index: i, item: { ...item, arguments: "", status: "in_progress" } },
    { type: "response.function_call_arguments.delta", output_index: i, item_id: item.id, delta: item.arguments },
    { type: "response.function_call_arguments.done", output_index: i, item_id: item.id, arguments: item.arguments },
  ]), ...closing(items, end)]));
}

/** An answer written after a web search. */
export function searchedAnswer(query: string, text: string, urls: string[], status = "completed"): Response {
  const search = { type: "web_search_call", id: "ws_1", status, action: { type: "search", query } };
  const annotations = urls.map((url) => ({ type: "url_citation", url, title: "ARP", start_index: 0, end_index: 1 }));
  const at = (event: Item) => ({ ...event, output_index: 1 });
  return stream(sse([CREATED,
    { type: "response.output_item.added", output_index: 0, item: { ...search, status: "in_progress" } },
    { type: "response.output_item.done", output_index: 0, item: search }, ...words([text]).map(at),
    ...annotations.map((annotation, i) => ({ type: "response.output_text.annotation.added", output_index: 1, content_index: 0, item_id: "m1", annotation_index: i, annotation })),
    ...closing([search, message(text, annotations)], "completed").slice(1)]));
}
