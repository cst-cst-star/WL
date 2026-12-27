import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { piClient } from "../server/adapters/pi.ts";
import type { AgentTool, ModelEvent, ModelRequest } from "../server/tutor/model.ts";
import { answer, fakeNetwork, json, searchedAnswer, slowAnswer, toolCalls } from "./fixtures/fake-openai.ts";
import { tempDir } from "./fixtures/temp.ts";

const TOKEN = "secret-access-token";
const REFRESH = "secret-refresh-token";
const HOUR = 3_600_000;
const PLAN = { models: [
  { slug: "gpt-new", display_name: "GPT New", visibility: "list" }, { slug: "gpt-6.2-sol", display_name: "GPT-6.2", visibility: "list" },
  { slug: "internal", display_name: "Internal", visibility: "hide" },
] };
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function setup(options: { signedIn?: boolean; expires?: number; provider?: string; model?: string | null; limits?: { rounds?: number; ms?: number; silenceMs?: number } } = {}) {
  const dir = tempDir();
  const file = path.join(dir, "account.json");
  if (options.signedIn ?? true) {
    fs.writeFileSync(file, JSON.stringify({ deviceId: "0b9c2f0e-6d4b-4c55-9d2e-0f4a3a1d7c11", models: {}, credentials: {
      openai: { type: "oauth", access: TOKEN, refresh: REFRESH, expires: options.expires ?? Date.now() + HOUR, clientId: "c1" },
    } }));
  }
  const logged: string[] = [];
  const open = () => piClient({
    accountFile: file, provider: options.provider ?? "openai", model: options.model ?? null, limits: options.limits,
    log: (event, fields = {}) => { logged.push(JSON.stringify({ event, ...fields })); },
  });
  return { client: open(), open, file, logged };
}

const USED = { input: 60, cached: 40, output: 7 };
const ask = (over: Partial<ModelRequest> = {}): ModelRequest =>
  ({ system: "讲课", turns: [{ role: "user", text: "什么是间址", images: [] }], tools: [], webSearch: false, signal: new AbortController().signal, ...over });

async function collect(events: AsyncIterable<ModelEvent>) {
  const got: ModelEvent[] = [];
  let error: unknown = null;
  try { for await (const event of events) got.push(event); } catch (caught) { error = caught; }
  return { got, error };
}

test("an answer arrives in pieces, and the request stores nothing at the provider", async () => {
  const calls = fakeNetwork({ "/v1/models": () => json(PLAN), "/v1/responses": () => answer(["间接", "寻址"]) });
  const { got, error } = await collect(setup().client.stream(ask({ turns: [
    { role: "user", text: "一", images: [] }, { role: "assistant", text: "二", images: [] },
    { role: "user", text: "三", images: ["data:image/png;base64,QUJD"] },
  ] })));
  expect(error).toBeNull();
  expect(got).toEqual([{ type: "delta", text: "间接" }, { type: "delta", text: "寻址" }, { type: "round", usage: USED }, { type: "done", usage: USED, rounds: 1 }]);
  const request = calls.find((call) => call.url.endsWith("/v1/responses"));
  expect(request?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  const body = JSON.parse(request?.body ?? "") as { input: { role: string; content: unknown }[] };
  expect(body).toMatchObject({ model: "gpt-6.2-sol", store: false, stream: true, text: { verbosity: "high" }, reasoning: { effort: "medium" } });
  expect(body.input.map((turn) => turn.role)).toEqual(["developer", "user", "assistant", "user"]);
  expect(JSON.stringify(body.input[0])).toContain("讲课");
  expect(body.input[3]?.content).toEqual([
    { type: "input_text", text: "三" }, expect.objectContaining({ type: "input_image", image_url: "data:image/png;base64,QUJD" }),
  ]);
});

type Body = { input: Record<string, unknown>[]; tools?: { type: string }[] };
const bodies = (calls: { url: string; body: string }[]) => calls.filter((call) => call.url.endsWith("/v1/responses")).map((call) => JSON.parse(call.body) as Body);
/** Answers the requests for an answer one after another; the last one again and again. */
function plan(...answers: (() => Response)[]) {
  let next = 0;
  return fakeNetwork({ "/v1/models": () => json(PLAN), "/v1/responses": () => (answers[Math.min(next++, answers.length - 1)] as () => Response)() });
}
const tool = (name: string, run: AgentTool["run"]): AgentTool =>
  ({ name, description: `the ${name} tool`, parameters: { type: "object", properties: { n: { type: "number" } }, required: ["n"] }, run });

test("without a setting nothing is sent but the conversation", async () => {
  const calls = plan(() => answer(["好"]));
  await collect(setup().client.stream(ask({ system: "" })));
  expect(bodies(calls)[0]?.input).toEqual([{ role: "user", content: [{ type: "input_text", text: "什么是间址" }] }]);
});

test("the web is searched only when it is switched on, and what was searched and found is passed on", async () => {
  const calls = plan(() => searchedAnswer("ARP 协议", "见网页", ["https://example.org/arp", "javascript:alert(1)"]));
  const { client } = setup();
  const { got } = await collect(client.stream(ask({ webSearch: true })));
  expect(got).toContainEqual({ type: "search", query: "ARP 协议", url: null, failed: false });
  expect(got.filter((event) => event.type === "source").map((event) => event.source.url)).toEqual(["https://example.org/arp"]);
  await collect(client.stream(ask()));
  expect(bodies(calls).map((body) => JSON.stringify(body).includes('"web_search"'))).toEqual([true, false]);
  const { headers } = calls.findLast(({ url }) => url.endsWith("/v1/responses")) ?? {};
  expect(headers?.get("user-agent")).toMatch(/^pi\/[\d.]+ \([^@]*\)$/);
  // Apart from the sign-in itself, nothing says who is asking.
  expect([...(headers?.keys() ?? [])].filter((name) => !/^(?:accept|authorization|content-type|user-agent|x-stainless-.*)$/.test(name))).toEqual([]);
});

test("tools the model asks for are run one after another, and it goes on with their results", async () => {
  const calls = plan(() => toolCalls([{ name: "read", input: { n: 1 } }, { name: "look", input: { n: 2 } }]), () => answer(["答"]));
  const ran: unknown[] = [];
  const tools = [tool("read", (input) => { ran.push(input); return { text: "第一页", failed: false }; }), tool("look", (input) => { ran.push(input); return { text: "没有这一页", failed: true }; })];
  const { got, error } = await collect(setup().client.stream(ask({ tools })));
  expect(error).toBeNull();
  expect(ran).toEqual([{ n: 1 }, { n: 2 }]);
  expect(got).toEqual([{ type: "round", usage: USED }, { type: "delta", text: "答" },
    { type: "round", usage: { input: 120, cached: 80, output: 14 } }, { type: "done", usage: { input: 120, cached: 80, output: 14 }, rounds: 2 }]);
  const [first, second] = bodies(calls);
  expect(JSON.stringify(first)).toContain("the read tool");
  expect(second?.input.filter((item) => item.type === "function_call").map((item) => item.name)).toEqual(["read", "look"]);
  expect(second?.input.filter((item) => item.type === "function_call_output").map((item) => JSON.stringify(item.output))).toEqual([expect.stringContaining("第一页"), expect.stringContaining("没有这一页")]);
  // The start of a request stays as it was, so the service can reuse what it has already read.
  expect(second?.input.slice(0, first?.input.length)).toEqual(first?.input);
});

test("a tool that does not exist, or a call cut off half-way, is not run, and the model hears of it", async () => {
  const ran: unknown[] = [];
  const tools = [tool("read", (input) => { ran.push(input); return { text: "页", failed: false }; })];
  const calls = plan(() => toolCalls([{ name: "delete_all", input: { n: 1 } }]), () => toolCalls([{ name: "read", input: { n: 1 } }], "incomplete"), () => answer(["答"]));
  expect((await collect(setup().client.stream(ask({ tools })))).error).toBeNull();
  expect(ran).toEqual([]);
  expect(bodies(calls)[2]?.input.filter((item) => item.type === "function_call_output")).toHaveLength(2);
});

test("a model that never stops asking for tools is ended", async () => {
  const calls = plan(() => toolCalls([{ name: "read", input: { n: 1 } }]));
  const { got, error } = await collect(setup({ limits: { rounds: 3 } }).client.stream(ask({ tools: [tool("read", () => ({ text: "页", failed: false }))] })));
  expect(error).toMatchObject({ code: "too_many_rounds", retryable: true });
  expect(got.filter((event) => event.type === "round")).toHaveLength(3);
  expect(bodies(calls)).toHaveLength(3);
});

test("stopping while a tool runs keeps the next one from running", async () => {
  const stop = new AbortController();
  const ran: string[] = [];
  const calls = plan(() => toolCalls([{ name: "one", input: { n: 1 } }, { name: "two", input: { n: 1 } }]), () => answer(["答"]));
  const tools = [tool("one", () => { ran.push("one"); stop.abort(); return { text: "", failed: false }; }), tool("two", () => { ran.push("two"); return { text: "", failed: false }; })];
  expect((await collect(setup().client.stream(ask({ tools, signal: stop.signal })))).error).toMatchObject({ code: "stopped" });
  expect(ran).toEqual(["one"]);
  expect(bodies(calls)).toHaveLength(1);
});

test("an answer may take long as long as something arrives; the whole of it has a limit too", async () => {
  // Wide margins: a busy computer must not decide this.
  plan(() => slowAnswer(Array.from("一二三四五六七八九十"), 100), () => slowAnswer(Array.from("长".repeat(60)), 100));
  const slow = await collect(setup({ limits: { silenceMs: 800 } }).client.stream(ask()));
  expect(slow.error).toBeNull();
  const { got, error } = await collect(setup({ limits: { ms: 1500 } }).client.stream(ask()));
  expect(error).toMatchObject({ code: "model_timeout" });
  expect(got.length).toBeGreaterThan(0);
});

test("the models the plan offers are listed without the hidden ones, and one pi does not know can be used", async () => {
  const calls = fakeNetwork({ "/v1/models": () => json(PLAN), "/v1/responses": () => answer(["好"]) });
  const { client, open } = setup();
  expect(await client.models()).toEqual([{ id: "gpt-new", name: "GPT New" }, { id: "gpt-6.2-sol", name: "GPT-6.2" }]);
  await client.selectModel("gpt-new");
  expect(await open().status()).toEqual({ connected: true, provider: "openai", model: "gpt-new" });
  expect((await collect(open().stream(ask()))).error).toBeNull();
  expect(JSON.parse(calls.at(-1)?.body ?? "")).toMatchObject({ model: "gpt-new" });
  await expect(client.selectModel("internal")).rejects.toMatchObject({ code: "model_unknown" });
});

test("without the usual model the first one offered is used", async () => {
  const calls = fakeNetwork({ "/v1/models": () => json({ models: [PLAN.models[0]] }), "/v1/responses": () => answer(["好"]) });
  await collect(setup().client.stream(ask()));
  expect(JSON.parse(calls.at(-1)?.body ?? "")).toMatchObject({ model: "gpt-new" });
});

test("a list of models in another shape is an error, not an empty list", async () => {
  fakeNetwork({ "/v1/models": () => json({ data: [{ id: "x" }] }) });
  await expect(setup().client.models()).rejects.toMatchObject({ category: "model", code: "models_unreadable" });
});

const refusal = (status: number, code: string) => () => json({ error: { code, message: `${code} for ${TOKEN}`, type: "x" } }, status);
test.each([
  ["403 for the region", refusal(403, "unsupported_country_region_territory"), "region_unsupported", "network", true],
  ["a used-up plan", refusal(429, "subscription_sharing_usage_limit_exceeded"), "quota_exceeded", "resource", false],
  ["a used-up workspace plan", refusal(429, "subscription_sharing_workplace_individual_usage_limit_exceeded"), "quota_exceeded", "resource", false],
  ["401", refusal(401, "invalid_token"), "login_expired", "data", false],
  ["too many requests", refusal(429, "rate_limit_exceeded"), "rate_limited", "network", true],
  ["a failing service", refusal(503, "overloaded"), "service_failed", "network", true],
  ["a refused request", refusal(400, "bad"), "request_refused", "model", false],
  ["a stream without its end", () => answer(["一半"], "cut"), "stream_interrupted", "network", true],
  ["an answer cut at the length limit", () => answer(["一半"], "incomplete"), "answer_too_long", "model", false],
  ["no connection", () => Promise.reject(new TypeError("fetch failed")), "offline", "network", true],
])("%s is reported as what it is, once, without the token", async (_name, respond, code, category, retryable) => {
  const calls = fakeNetwork({ "/v1/models": () => json(PLAN), "/v1/responses": respond });
  const { client, logged } = setup();
  const { error } = await collect(client.stream(ask()));
  expect(error).toMatchObject({ code, category, retryable });
  expect(calls.filter((call) => call.url.endsWith("/v1/responses"))).toHaveLength(1);
  const { message, stack, cause } = error as Error;
  expect(JSON.stringify([message, stack, String(cause), logged])).not.toContain(TOKEN);
});

const hang = (_call: unknown, signal: AbortSignal | null) => new Promise<Response>((_, reject) => {
  signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
});

test("stopping and taking too long are told apart", async () => {
  fakeNetwork({ "/v1/models": () => json(PLAN), "/v1/responses": hang });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 30);
  expect((await collect(setup().client.stream(ask({ signal: stop.signal })))).error).toMatchObject({ code: "stopped" });
  expect((await collect(setup({ limits: { silenceMs: 30 } }).client.stream(ask()))).error).toMatchObject({ code: "model_timeout", retryable: true });
});

test("an old sign-in is renewed once for two answers at the same time, and the new one is kept", async () => {
  const calls = fakeNetwork({
    "/oauth/token": () => json({ access_token: "new-access", refresh_token: "new-refresh", scope: "chatgpt.tokens.use.direct", expires_in: 3600 }),
    "/v1/models": () => json(PLAN), "/v1/responses": () => answer(["好"]),
  });
  const { client, file } = setup({ expires: 0 });
  const results = await Promise.all([collect(client.stream(ask())), collect(client.stream(ask()))]);
  expect(results.map((result) => result.error)).toEqual([null, null]);
  expect(calls.filter((call) => call.url.includes("/oauth/token"))).toHaveLength(1);
  expect(fs.readFileSync(file, "utf8")).toContain("new-refresh");
});

test.each([
  ["invalid_grant", 400, "login_expired"], ["unsupported_country_region_territory", 403, "region_unsupported"], ["server_error", 500, "service_failed"],
])("a renewal refused with %s says so and keeps the sign-in", async (reason, status, code) => {
  fakeNetwork({ "/oauth/token": () => json({ error: reason, seen: REFRESH }, status) });
  const { client, file, logged } = setup({ expires: 0 });
  const { error } = await collect(client.stream(ask()));
  expect(error).toMatchObject({ code });
  expect(JSON.stringify([(error as Error).stack, String((error as Error).cause), logged])).not.toContain(REFRESH);
  expect(fs.readFileSync(file, "utf8")).toContain(REFRESH);
});

test("signed out, a paid key in the environment is not used instead of the plan", async () => {
  vi.stubEnv("OPENAI_API_KEY", "sk-paid");
  const calls = fakeNetwork({});
  const { client } = setup({ signedIn: false });
  expect(await client.status()).toMatchObject({ connected: false, provider: "openai" });
  expect((await collect(client.stream(ask()))).error).toMatchObject({ code: "not_connected" });
  await expect(client.models()).rejects.toMatchObject({ code: "not_connected" });
  expect(calls).toEqual([]);
});

test("another service works with the key from the environment, and only after a model was chosen", async () => {
  const calls = fakeNetwork({});
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  const { client } = setup({ provider: "deepseek" });
  expect(await client.status()).toEqual({ connected: false, provider: "deepseek", model: null });
  expect((await collect(client.stream(ask()))).error).toMatchObject({ code: "key_missing", retryable: false });
  vi.stubEnv("DEEPSEEK_API_KEY", "sk-deep");
  expect(await client.status()).toMatchObject({ connected: true });
  expect((await collect(client.stream(ask()))).error).toMatchObject({ code: "model_not_chosen" });
  expect(calls).toEqual([]);
  await client.selectModel((await client.models())[0]?.id ?? "");
  expect((await collect(client.stream(ask({ webSearch: true })))).error).toMatchObject({ code: "offline" });
  expect(calls.length).toBeGreaterThan(0);
  for (const { body } of calls) expect(body).not.toMatch(/web_search|verbosity|reasoning/);   // only ChatGPT is known to take these
  expect(new Set(calls.map((call) => new URL(call.url).host))).toEqual(new Set(["api.deepseek.com"]));
  await expect(client.login(() => {}, new AbortController().signal)).rejects.toMatchObject({ code: "login_not_needed" });
});

test("an unknown service is refused at the start", () => {
  expect(() => setup({ provider: "nonsense" })).toThrow(expect.objectContaining({ code: "bad_config" }));
});

/** What the browser does at the end of the sign-in page. */
const comeBack = (query: Record<string, string>) => new Promise<number>((resolve, reject) => {
  http.get(`http://127.0.0.1:1455/auth/callback?${new URLSearchParams(query).toString()}`, (response) => { response.resume(); resolve(response.statusCode ?? 0); }).on("error", reject);
});

test("signing in names WL, keeps one device id, and stores the result; signing out removes it", async () => {
  fakeNetwork({ "/oauth/token": () => json({ access_token: TOKEN, refresh_token: REFRESH, id_token: "i", scope: "chatgpt.tokens.use.direct", expires_in: 3600 }) });
  const { client, logged } = setup({ signedIn: false });
  const devices: (string | null)[] = [];
  for (let i = 0; i < 2; i++) {
    await client.login((url) => {
      const query = new URL(url).searchParams;
      expect(query.get("agent_name_hint")).toBe("WL");
      devices.push(query.get("ext_agent_host_id"));
      void comeBack({ code: "c", state: query.get("state") ?? "", client_id: "issued" });
    }, new AbortController().signal);
    expect(await client.status()).toMatchObject({ connected: true });
  }
  expect(devices[0]).toMatch(/^urn:uuid:/);
  expect(devices[1]).toBe(devices[0]);
  await client.logout();
  expect(await client.status()).toMatchObject({ connected: false });
  expect(logged.join()).not.toMatch(/secret|auth\.openai\.com/);
});

test("a declined sign-in and a cancelled one are reported, and the next one can start", async () => {
  const { client } = setup({ signedIn: false });
  await expect(client.login((url) => {
    void comeBack({ error: "access_denied", state: new URL(url).searchParams.get("state") ?? "" });
  }, new AbortController().signal)).rejects.toMatchObject({ code: "login_declined" });
  const stop = new AbortController();
  await expect(client.login(() => { setTimeout(() => stop.abort(), 10); }, stop.signal)).rejects.toMatchObject({ code: "stopped" });
});

test("a search that failed says so", async () => {
  plan(() => searchedAnswer("ARP", "没查到", [], "failed"));
  const { got } = await collect(setup().client.stream(ask({ webSearch: true })));
  expect(got).toContainEqual({ type: "search", query: "ARP", url: null, failed: true });
});
