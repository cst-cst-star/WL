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
const item = (text: string) => ({ type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] });

/** An answer in the wire format of the Responses API, sent in `parts`. `end` "cut" stops without the closing event. */
export function answer(parts: string[], end: "completed" | "incomplete" | "cut" = "completed"): Response {
  const text = parts.join("");
  const events: Record<string, unknown>[] = [
    { type: "response.created", response: { id: "r1", status: "in_progress" } },
    { type: "response.output_item.added", output_index: 0, item: { ...item(""), status: "in_progress", content: [] } },
    { type: "response.content_part.added", output_index: 0, content_index: 0, item_id: "m1", part: { type: "output_text", text: "", annotations: [] } },
    ...parts.map((delta) => ({ type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: "m1", delta })),
  ];
  if (end !== "cut") {
    events.push({ type: "response.output_item.done", output_index: 0, item: item(text) }, {
      type: `response.${end}`,
      response: {
        id: "r1", status: end, output: [item(text)], ...(end === "incomplete" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
        usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 107 },
      },
    });
  }
  return new Response(sse(events), { headers: { "content-type": "text/event-stream" } });
}
