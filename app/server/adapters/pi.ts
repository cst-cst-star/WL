/** The only door to language models. Provider messages can quote tokens, so they are classified here and never passed on. */
import { createModels, type Api, type AssistantMessage, type AuthContext, type Context, type Credential, type Model, type MutableModels, type Provider } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { z } from "zod";
import type { ModelInfo } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";
import type { Log } from "../log.ts";
import { AccountFile } from "./credentials.ts";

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

/** Reached with the learner's ChatGPT plan, never with an API key. */
const CHATGPT = "openai";
const DEFAULT_MODEL = "gpt-6.2-sol";
const ANSWER_TIMEOUT_MS = 180_000;
const LIST_TIMEOUT_MS = 20_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;

const PlanModels = z.object({ models: z.array(z.object({ slug: z.string(), display_name: z.string(), visibility: z.string() })) });
const SignIn = z.looseObject({ type: z.literal("oauth"), access: z.string(), refresh: z.string(), expires: z.number() });
const isSignIn = (value: unknown): value is Credential => SignIn.safeParse(value).success;

type Options = {
  accountFile: string; provider: string; /** Overrides the choice made on the page. */ model: string | null; log: Log; answerTimeoutMs?: number;
};

export function piClient(options: Options): ModelClient {
  const provider = builtinProviders().find((candidate) => candidate.id === options.provider);
  if (!provider) throw new WlError("data", "bad_config", `设置有误。WL_PROVIDER：没有“${options.provider}”这个服务。`);
  return new PiClient(options, provider);
}

class PiClient implements ModelClient {
  readonly #options: Options;
  readonly #provider: Provider;
  readonly #account: AccountFile<Credential>;
  readonly #pi: MutableModels;
  /** The plan's models, kept while signed in. */
  #offered: ModelInfo[] | null = null;

  constructor(options: Options, provider: Provider) {
    this.#options = options;
    this.#provider = provider;
    this.#account = new AccountFile(options.accountFile, isSignIn, options.log);
    // Without a sign-in pi would take OPENAI_API_KEY from the environment, and the learner would pay without knowing.
    const nothing: AuthContext = { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) };
    this.#pi = createModels({ credentials: this.#account, ...(this.#onPlan ? { authContext: nothing } : {}) });
    this.#pi.setProvider(provider);
  }

  get #onPlan(): boolean { return this.#provider.id === CHATGPT; }

  async *stream(request: ModelRequest): AsyncGenerator<ModelEvent> {
    const over = new AbortController();
    const limit = AbortSignal.timeout(this.#options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS);
    const signal = AbortSignal.any([request.signal, limit, over.signal]);
    let begun = false;
    try {
      await this.#key(signal);
      const model = await this.#model(signal);
      for await (const event of this.#pi.streamSimple(model, toContext(request, model), { signal, maxRetries: 0 })) {
        if (event.type === "start") begun = true;
        else if (event.type === "text_delta") yield { type: "delta", text: event.delta };
        else if (event.type === "error") throw new Error(event.error.errorMessage);
        else if (event.type === "done") {
          if (event.reason === "length") throw new WlError("model", "answer_too_long", "回答太长，被截断了。可以让它分几次讲。");
          const { input, cacheRead, output } = event.message.usage;
          yield { type: "done", usage: { input, cached: cacheRead, output } };
          return;
        }
      }
      throw new Error("the stream has no end");
    } catch (error) {
      throw explain(error, { stopped: request.signal.aborted, late: limit.aborted, begun });
    } finally {
      over.abort();   // the reader may leave early; the provider must not go on writing
    }
  }

  async models(): Promise<ModelInfo[]> {
    if (!this.#onPlan) return this.#pi.getModels(this.#provider.id).map(({ id, name }) => ({ id, name }));
    const limit = AbortSignal.timeout(LIST_TIMEOUT_MS);
    try {
      return await this.#planModels(limit);
    } catch (error) {
      throw explain(error, { stopped: false, late: limit.aborted, begun: false });
    }
  }

  async status() {
    const connected = this.#onPlan ? await this.#account.read(CHATGPT) !== undefined : await this.#pi.checkAuth(this.#provider.id) !== undefined;
    return { connected, provider: this.#provider.id, model: await this.#chosen() ?? (this.#onPlan ? this.#usual() : null) };
  }

  async login(onUrl: (url: string) => void, signal: AbortSignal): Promise<void> {
    if (!this.#onPlan) throw new WlError("logic", "login_not_needed", "这个服务用环境变量里的 key，不需要登录。");
    const deviceId = await this.#account.deviceId();
    const limit = AbortSignal.timeout(LOGIN_TIMEOUT_MS);
    try {
      await this.#pi.login(CHATGPT, "oauth", {
        signal: AbortSignal.any([signal, limit]),
        // pi also offers to paste the final address by hand; WL only waits for the browser to come back.
        prompt: (prompt) => new Promise((_, reject) => {
          prompt.signal?.addEventListener("abort", () => reject(new Error("the browser came back or the sign-in ended")), { once: true });
        }),
        notify: (event) => { if (event.type === "auth_url") onUrl(event.url); },
      }, { agentName: "WL", getDeviceId: () => deviceId });
      this.#offered = null;
    } catch (error) {
      if (limit.aborted) throw new WlError("network", "login_timeout", "等了 5 分钟还没有完成登录，请重新登录。", { retryable: true });
      throw explain(error, { stopped: signal.aborted, late: false, begun: false });
    }
  }

  async logout(): Promise<void> {
    await this.#account.delete(this.#provider.id);
    this.#offered = null;
  }

  async selectModel(id: string): Promise<void> {
    if (!(await this.models()).some((model) => model.id === id)) throw new WlError("data", "model_unknown", "没有这个模型，请重新选择。");
    await this.#account.chooseModel(this.#provider.id, id);
  }

  /** The key for one request, renewed when it is about to expire. Asked for first, because pi hides why a renewal failed. */
  async #key(signal: AbortSignal): Promise<string | undefined> {
    const found = await this.#pi.getAuth(this.#provider.id, { signal });
    if (found) return found.auth.apiKey;
    throw this.#onPlan ? new WlError("data", "not_connected", "还没有登录 ChatGPT。请先登录，再提问。")
      : new WlError("data", "key_missing", `没有找到 ${this.#provider.name} 的 key。请设置它的环境变量，再重新启动 WL。`);
  }

  async #chosen(): Promise<string | null> {
    return this.#options.model ?? await this.#account.chosenModel(this.#provider.id);
  }

  #usual(): string {
    return !this.#offered || this.#offered.some((model) => model.id === DEFAULT_MODEL) ? DEFAULT_MODEL : this.#offered[0]?.id ?? DEFAULT_MODEL;
  }

  async #model(signal: AbortSignal): Promise<Model<Api>> {
    let id = await this.#chosen();
    if (!id && this.#onPlan) {
      // The list only helps to choose. If it cannot be read, the usual model is asked, and its refusal says what is wrong.
      if (!this.#offered) await this.#planModels(AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)])).catch(() => undefined);
      id = this.#usual();
    }
    if (!id) throw new WlError("data", "model_not_chosen", "还没有选择模型。请先在书架页的“AI 连接”里选一个。");
    const known = this.#pi.getModel(this.#provider.id, id);
    if (known) return known;
    // The service may offer a model newer than pi's catalogue: it gets the settings of one pi knows.
    const similar = (this.#onPlan ? this.#pi.getModel(CHATGPT, DEFAULT_MODEL) : undefined) ?? this.#pi.getModels(this.#provider.id)[0];
    if (!similar) throw new WlError("data", "model_unknown", "没有这个模型，请重新选择。");
    return { ...similar, id, name: id };
  }

  async #planModels(signal: AbortSignal): Promise<ModelInfo[]> {
    const key = await this.#key(signal);
    const response = await fetch("https://api.openai.com/v1/models", { headers: { authorization: `Bearer ${key}` }, signal });
    if (!response.ok) throw new Error(`error (${response.status}): ${await response.text()}`);
    const list = PlanModels.safeParse(await response.json().catch((error: unknown) => { if (!(error instanceof SyntaxError)) throw error; }));
    if (!list.success) throw new WlError("model", "models_unreadable", "看不懂服务返回的模型列表，可能需要更新 WL。");
    this.#offered = list.data.models.filter((model) => model.visibility === "list").map((model) => ({ id: model.slug, name: model.display_name }));
    return this.#offered;
  }
}

function toContext({ system, turns }: ModelRequest, model: Model<Api>): Context {
  return {
    systemPrompt: system,
    messages: turns.map((turn) => turn.role === "user"
      ? { role: "user", timestamp: 0, content: [{ type: "text", text: turn.text }, ...turn.images.map(toImage)] }
      : earlierAnswer(turn.text, model)),
  };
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

/** Turns any failure into one the learner can act on. The original is dropped, not attached: it can hold a token. */
function explain(error: unknown, { stopped, late, begun }: { stopped: boolean; late: boolean; begun: boolean }): WlError {
  const chain: unknown[] = [];
  for (let e = error; e && chain.length < 6; e = e instanceof Error ? e.cause : null) chain.push(e);
  if (stopped) return new WlError("logic", "stopped", "已停止。");
  const own = chain.find((e) => e instanceof WlError);
  if (own) return own;
  if (late) return new WlError("network", "model_timeout", "模型太久没有答完，已中断。请重试。", { retryable: true });

  const text = chain.map((e) => e instanceof Error ? e.message : "").join("\n");
  const status = Number(/(?:error|failed) \((\d{3})\)/.exec(text)?.[1] ?? 0);
  if (/unsupported_country_region_territory/.test(text)) {
    return new WlError("network", "region_unsupported", "OpenAI 不接受当前网络所在的地区。请换一个网络，再重试。", { retryable: true });
  }
  if (/subscription_sharing_\w*usage_limit_exceeded/.test(text)) {
    return new WlError("resource", "quota_exceeded", "ChatGPT 套餐的额度用完了，等额度恢复后再试。WL 不会改用付费的 key。");
  }
  if (/authorization failed/.test(text)) return new WlError("data", "login_declined", "登录没有完成：网页上没有同意授权。");
  if (/EADDRINUSE|Port \d+ is in use/.test(text)) {
    return new WlError("resource", "login_busy", "登录要用的端口 1455 被占用，可能是 Codex 正在登录。关掉它再试。", { retryable: true });
  }
  if (status === 401 || /invalid_grant|reconnect ChatGPT/.test(text)) return new WlError("data", "login_expired", "登录（或 key）已失效，请重新登录，或检查 key。");
  if (status === 429) return new WlError("network", "rate_limited", "问得太快，服务暂时不接受。请过一会儿重试。", { retryable: true });
  if (status >= 500) return new WlError("network", "service_failed", `模型服务出了问题（${status}），请过一会儿重试。`, { retryable: true });
  if (status) return new WlError("model", "request_refused", `模型服务拒绝了这个请求（${status}）。可以换一个模型再试。`);
  if (begun) return new WlError("network", "stream_interrupted", "回答到一半断开了，请重试。", { retryable: true });
  return new WlError("network", "offline", "连不上模型服务，请检查网络后重试。", { retryable: true });
}
