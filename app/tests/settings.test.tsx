// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { AuthStatus } from "../shared/contracts.ts";
import { ApiFailure, type Api } from "../web/api.ts";
import { Settings } from "../web/Settings.tsx";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const URL_ = "https://auth.openai.com/authorize";

function setup(first: Partial<AuthStatus>, over: Partial<Api> = {}) {
  const state: { auth: AuthStatus } = { auth: { connected: false, provider: "openai", model: "a", signingIn: false, problem: null, ...first } };
  const open = vi.fn();
  vi.stubGlobal("open", open);
  const api = {
    auth: () => Promise.resolve(state.auth),
    login: vi.fn(() => { state.auth = { ...state.auth, signingIn: true, problem: null }; return Promise.resolve({ url: URL_ }); }),
    logout: vi.fn(() => { state.auth = { ...state.auth, connected: false }; return Promise.resolve(undefined); }),
    models: () => Promise.resolve([{ id: "a", name: "模型 A" }, { id: "b", name: "模型 B" }]),
    selectModel: vi.fn((id: string) => { state.auth = { ...state.auth, model: id }; return Promise.resolve(undefined); }),
    ...over,
  };
  render(<Settings api={api as unknown as Api} pollMs={5} />);
  return { api, open, state };
}

test("signing in opens the page, offers a link in case it was blocked, and notices when it is done", async () => {
  const { open, state } = setup({});
  await userEvent.click(await screen.findByRole("button", { name: "登录 ChatGPT" }));
  expect(open).toHaveBeenCalledWith(URL_, "_blank", "noopener");
  expect((await screen.findByRole("link", { name: "打开登录页" })).getAttribute("href")).toBe(URL_);
  state.auth = { ...state.auth, connected: true, signingIn: false };
  await screen.findByText("已登录 ChatGPT");
  expect(screen.queryByRole("link")).toBeNull();
});

test("a sign-in that failed shows why and can be repeated", async () => {
  const { state } = setup({});
  await userEvent.click(await screen.findByRole("button", { name: "登录 ChatGPT" }));
  state.auth = { ...state.auth, signingIn: false, problem: "换一个网络。" };
  expect((await screen.findByRole("alert")).textContent).toBe("换一个网络。");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "登录 ChatGPT" }).disabled).toBe(false);
});

test("signed in, a model can be chosen, and signing out goes back to the start", async () => {
  const { api } = setup({ connected: true });
  const choice = await screen.findByLabelText<HTMLSelectElement>("模型");
  await waitFor(() => expect(choice.value).toBe("a"));
  await userEvent.selectOptions(choice, "b");
  expect(api.selectModel).toHaveBeenCalledWith("b");
  await waitFor(() => expect(choice.value).toBe("b"));
  await userEvent.click(screen.getByRole("button", { name: "退出登录" }));
  await screen.findByRole("button", { name: "登录 ChatGPT" });
});

test("an expired sign-in found while listing models can be renewed on the spot", async () => {
  const { api } = setup({ connected: true }, { models: () => Promise.reject(new ApiFailure("login_expired", "登录已失效。", false)) });
  expect((await screen.findByRole("alert")).textContent).toBe("登录已失效。");
  await userEvent.click(screen.getByRole("button", { name: "重新登录" }));
  expect(api.login).toHaveBeenCalled();
});

test("another service has no sign-in; it names the missing key", async () => {
  setup({ provider: "deepseek", model: null });
  await screen.findByText(/没有找到 deepseek 的 key/);
  expect(screen.queryByRole("button")).toBeNull();
});

test("the model shown is the one that will be used, also when the usual one is not offered", async () => {
  const { state } = setup({ connected: true, model: "usual" }, { models: () => {
    state.auth = { ...state.auth, model: "b" };   // the server learns from the list that it has to use another one
    return Promise.resolve([{ id: "b", name: "模型 B" }]);
  } });
  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("模型").value).toBe("b"));
});
