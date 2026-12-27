/** What WL needs from a language model. `adapters/pi.ts` provides it; nothing else knows which library is behind it. */
import type { ModelInfo, Usage, WebSource } from "../../shared/contracts.ts";

export type ChatTurn = { role: "user" | "assistant"; text: string; /** data URLs */ images: string[] };
/** `run` does not throw: a failure is a result, which the model reads and can act on. */
export type AgentTool = {
  name: string; description: string; /** JSON Schema of the input */ parameters: Record<string, unknown>;
  run(input: unknown): { text: string; failed: boolean };
};
/** `system` may be empty: then the model gets no instructions at all. */
export type ModelRequest = { system: string; turns: ChatTurn[]; tools: AgentTool[]; webSearch: boolean; signal: AbortSignal };
/** `usage` counts everything since the question. A round is one request to the model; it takes another one to read what its tools returned. */
export type ModelEvent = { type: "delta"; text: string } | { type: "search"; query: string | null; url: string | null; failed: boolean }
  | { type: "source"; source: WebSource } | { type: "round"; usage: Usage } | { type: "done"; usage: Usage; rounds: number };

export interface ModelClient {
  /** Answers one question, running tools until the model needs no more. Fails with a WlError; the caller decides whether to ask again. */
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
  models(): Promise<ModelInfo[]>;
  /** Does not use the network. */
  status(): Promise<{ connected: boolean; provider: string; model: string | null }>;
  login(onUrl: (url: string) => void, signal: AbortSignal): Promise<void>;
  logout(): Promise<void>;
  selectModel(id: string): Promise<void>;
}
