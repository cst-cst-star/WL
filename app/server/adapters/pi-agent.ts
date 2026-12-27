/** Runs pi's agent loop for one question, and turns what happens in it into WL's own events. */
import { runAgentLoop, type AgentTool as PiTool, type StreamFn } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Message, Model, SystemMessage } from "@earendil-works/pi-ai";
import { z } from "zod";
import { WebSource, type Usage } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import type { AgentTool, ChatTurn, ModelEvent, ModelRequest } from "../tutor/model.ts";

type Run = {
  request: Pick<ModelRequest, "system" | "turns" | "tools" | "webSearch">; model: Model<Api>; stream: StreamFn; signal: AbortSignal; rounds: number;
  /** On the ChatGPT plan: only that service is known to take these settings. */
  onPlan: boolean;
  emit: (event: ModelEvent) => void;
  /** `true` whenever something arrives, `false` when nothing is being waited for. */
  waiting: (arrived: boolean) => void;
};

export async function runAgent({ request, model, stream, signal, rounds, onPlan, emit, waiting }: Run): Promise<void> {
  const tools = request.tools.map(toPiTool);
  const turns = request.turns.map((turn) => toMessage(turn, model));
  // At the very start, so that it stays in place from one question to the next and the service can reuse it.
  const start: SystemMessage[] = request.system || tools.length ? [{ role: "system", content: request.system, toolsAdded: request.tools.map(declared), timestamp: 0 }] : [];
  const usage: Usage = { input: 0, cached: 0, output: 0 };
  let round = 0;
  let endless = false;

  const messages = await runAgentLoop(turns.slice(-1), { messages: [...start, ...turns.slice(0, -1)], tools }, {
    model, maxRetries: 0, toolExecution: "sequential", convertToLlm: (all) => all, ...(onPlan ? {
      reasoning: "medium" as const, onPayload: (payload: unknown) => withPlanSettings(payload, request.webSearch),
      onProviderStreamEvent: (event: unknown) => {
        waiting(true);
        found(event).forEach(emit);
      },
    } : {}),
    finishTurn: ({ message, toolResults }) => {
      round += 1;
      usage.input += message.usage.input;
      usage.cached += message.usage.cacheRead;
      usage.output += message.usage.output;
      if (message.stopReason === "error" || message.stopReason === "aborted") return undefined;
      emit({ type: "round", usage: { ...usage } });
      endless = toolResults.length > 0 && round >= rounds;
      return endless ? { action: "end" } : undefined;
    },
  }, (event) => {
    if (event.type === "message_update") {
      waiting(true);
      if (event.assistantMessageEvent.type === "text_delta") emit({ type: "delta", text: event.assistantMessageEvent.delta });
    } else if (event.type === "message_end") waiting(false);
  }, signal, stream);

  const last = messages.findLast((message) => message.role === "assistant");
  if (!last) throw new Error("the loop ended without an answer");
  if (last.stopReason === "error" || last.stopReason === "aborted") throw new Error(last.errorMessage);
  if (last.stopReason === "length") throw new WlError("model", "answer_too_long", "回答太长，被截断了。可以让它分几次讲。");
  if (endless) throw new WlError("logic", "too_many_rounds", `AI 连续查了 ${rounds} 轮还没有答完，已停下。可以缩小范围再问。`, { retryable: true });
  emit({ type: "done", usage, rounds: round });
}

const declared = ({ name, description, parameters }: AgentTool) => ({ name, description, parameters });
const toPiTool = (tool: AgentTool): PiTool => ({
  ...declared(tool), label: tool.name,
  execute: (_id, input) => {
    const { text, failed } = tool.run(input);
    return Promise.resolve({ content: [{ type: "text", text }], details: {}, isError: failed });
  },
});

const Payload = z.looseObject({ tools: z.array(z.unknown()).optional(), text: z.looseObject({}).optional() });
function withPlanSettings(payload: unknown, webSearch: boolean): unknown {
  const body = Payload.parse(payload);
  return { ...body, text: { ...body.text, verbosity: "high" }, ...(webSearch ? { tools: [...body.tools ?? [], { type: "web_search" }] } : {}) };
}

const SearchCall = z.object({
  type: z.literal("response.output_item.done"),
  item: z.object({ type: z.literal("web_search_call"), status: z.string().nullish(), action: z.object({ query: z.string().nullish(), queries: z.array(z.string()).nullish(), url: z.string().nullish() }).nullish() }),
});
const Annotation = z.object({ type: z.literal("response.output_text.annotation.added"), annotation: z.object({ type: z.literal("url_citation"), url: z.string(), title: z.string().nullish() }) });

/** What pi leaves out of its own events: the web searches, and the pages an answer names. */
function found(event: unknown): ModelEvent[] {
  const search = SearchCall.safeParse(event);
  if (search.success) {
    const { action, status } = search.data.item;
    return [{ type: "search", query: action?.query ?? action?.queries?.[0] ?? null, url: action?.url ?? null, failed: status === "failed" }];
  }
  const cited = Annotation.safeParse(event);
  if (!cited.success) return [];
  const { url, title } = cited.data.annotation;
  const source = WebSource.safeParse({ url, title: title?.trim() || url });
  return source.success ? [{ type: "source", source: source.data }] : [];
}

function toMessage(turn: ChatTurn, model: Model<Api>): Message {
  return turn.role === "user" ? { role: "user", timestamp: 0, content: [{ type: "text", text: turn.text }, ...turn.images.map(toImage)] } : earlierAnswer(turn.text, model);
}

function toImage(url: string) {
  const [, mimeType, data] = /^data:(image\/\w+);base64,(.+)$/s.exec(url) ?? [];
  if (!mimeType || !data) throw new WlError("logic", "bad_image", "图片的格式不对。");
  return { type: "image" as const, mimeType, data };
}

/** pi wants the bookkeeping of an answer too; WL keeps only the text, so the rest is empty. */
const earlierAnswer = (text: string, model: Model<Api>): AssistantMessage => ({
  role: "assistant", content: [{ type: "text", text }], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: 0,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
