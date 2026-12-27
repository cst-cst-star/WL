import { expect, test } from "vitest";
import type { ModelClient } from "../server/tutor/model.ts";
import { WlError } from "../server/errors.ts";
import { authRoutes } from "../server/http/auth.ts";
import { errorResponse } from "../server/http/respond.ts";

const URL_ = "https://auth.openai.com/authorize?state=secret";

/** A client whose sign-in waits until the test finishes it. */
function setup() {
  const logged: string[] = [];
  const state = { connected: false, model: "m1", logins: 0, finish: (_error?: WlError) => {} };
  const client: ModelClient = {
    stream: () => { throw new Error("not used"); },
    models: () => Promise.resolve([{ id: "m1", name: "M 1" }]),
    status: () => Promise.resolve({ connected: state.connected, provider: "openai", model: state.model }),
    login: (onUrl, signal) => new Promise((resolve, reject) => {
      state.logins += 1;
      state.finish = (error) => { if (error) reject(error); else { state.connected = true; resolve(); } };
      signal.addEventListener("abort", () => reject(new WlError("logic", "stopped", "已停止。")));
      setTimeout(() => onUrl(URL_), 5);
    }),
    logout: () => { state.connected = false; return Promise.resolve(); },
    selectModel: (id) => { state.model = id; return Promise.resolve(); },
  };
  const app = authRoutes({ models: client, log: (event, fields = {}) => { logged.push(JSON.stringify({ event, ...fields })); } });
  app.onError((error, c) => { if (error instanceof WlError) return errorResponse(c, error); throw error; });
  const send = async (method: string, url: string, body?: unknown) => {
    const response = await app.request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
    return { status: response.status, body: response.status === 204 ? null : await response.json() as unknown };
  };
  return { state, logged, send };
}
const settle = () => new Promise((done) => setTimeout(done, 5));

test("signing in returns the address at once and the outcome is seen by asking again", async () => {
  const { state, logged, send } = setup();
  expect(await send("GET", "/auth")).toEqual({ status: 200, body: { connected: false, provider: "openai", model: "m1", signingIn: false, problem: null } });
  expect(await send("POST", "/auth/login")).toEqual({ status: 200, body: { url: URL_ } });
  expect((await send("GET", "/auth")).body).toMatchObject({ connected: false, signingIn: true });
  state.finish();
  await settle();
  expect((await send("GET", "/auth")).body).toMatchObject({ connected: true, signingIn: false, problem: null });
  expect(logged).toEqual(['{"event":"login_done"}']);
});

test("asking to sign in twice gives the same page instead of a second sign-in", async () => {
  const { state, send } = setup();
  const answers = await Promise.all([send("POST", "/auth/login"), send("POST", "/auth/login")]);
  expect(answers.map((answer) => answer.body)).toEqual([{ url: URL_ }, { url: URL_ }]);
  expect(state.logins).toBe(1);
});

test("a sign-in that fails later says why until the next one starts, and its address is not logged", async () => {
  const { state, logged, send } = setup();
  await send("POST", "/auth/login");
  state.finish(new WlError("network", "region_unsupported", "换一个网络。", { retryable: true }));
  await settle();
  expect((await send("GET", "/auth")).body).toMatchObject({ signingIn: false, problem: "换一个网络。" });
  expect(logged).toEqual(['{"event":"login_failed","code":"region_unsupported"}']);
  await send("POST", "/auth/login");
  expect((await send("GET", "/auth")).body).toMatchObject({ signingIn: true, problem: null });
});

test("a sign-in that fails before it has an address fails the request", async () => {
  const { state, send } = setup();
  const answer = send("POST", "/auth/login");
  await Promise.resolve();
  state.finish(new WlError("resource", "login_busy", "端口被占用。", { retryable: true }));
  expect(await answer).toMatchObject({ status: 503, body: { error: { code: "login_busy", retryable: true } } });
});

test("signing out ends a waiting sign-in without calling that a problem", async () => {
  const { send } = setup();
  await send("POST", "/auth/login");
  expect((await send("DELETE", "/auth")).status).toBe(204);
  await settle();
  expect((await send("GET", "/auth")).body).toMatchObject({ connected: false, signingIn: false, problem: null });
});

test("models are listed and one is chosen", async () => {
  const { send } = setup();
  expect((await send("GET", "/models")).body).toEqual([{ id: "m1", name: "M 1" }]);
  expect((await send("PUT", "/models/selected", { id: "m2" })).status).toBe(204);
  expect((await send("GET", "/auth")).body).toMatchObject({ model: "m2" });
  expect((await send("PUT", "/models/selected", {})).status).toBe(400);
});
