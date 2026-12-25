/** What WL needs from a language model. `adapters/pi.ts` provides it; nothing else knows which library is behind it. */
import type { ModelInfo } from "../../shared/contracts.ts";

export type ChatTurn = { role: "user" | "assistant"; text: string; /** data URLs */ images: string[] };
export type ModelRequest = { system: string; turns: ChatTurn[]; signal: AbortSignal };
export type ModelEvent = { type: "delta"; text: string } | { type: "done"; usage: { input: number; cached: number; output: number } };

export interface ModelClient {
  /** Fails with a WlError. The caller decides whether to ask again: nothing is retried here. */
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
  models(): Promise<ModelInfo[]>;
  /** Does not use the network. */
  status(): Promise<{ connected: boolean; provider: string; model: string | null }>;
  login(onUrl: (url: string) => void, signal: AbortSignal): Promise<void>;
  logout(): Promise<void>;
  selectModel(id: string): Promise<void>;
}
