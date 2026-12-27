// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ApiFailure, type Api } from "../web/api.ts";
import { BookSettings } from "../web/BookSettings.tsx";

afterEach(cleanup);

function setup(over: Partial<Api> = {}, provider = "openai") {
  const api = {
    setting: vi.fn(() => Promise.resolve({ text: "讲完整一些", webSearch: true, folder: "D:\\wl\\workspaces\\b" })),
    saveSetting: vi.fn(() => Promise.resolve(undefined)),
    auth: () => Promise.resolve({ connected: true, provider, model: "m", signingIn: false, problem: null }), ...over,
  };
  const onSaved = vi.fn();
  render(<BookSettings api={api as unknown as Api} bookId="b" onSaved={onSaved} />);
  return { api, onSaved };
}
const box = () => screen.findByLabelText<HTMLTextAreaElement>(/^给 AI 的设定/);

test("the setting is shown as it is sent, and can be emptied", async () => {
  const { api, onSaved } = setup();
  const input = await box();
  expect(input.value).toBe("讲完整一些");
  expect(screen.getByText(/D:\\wl\\workspaces\\b/)).toBeTruthy();
  await userEvent.clear(input);
  await userEvent.click(screen.getByRole("checkbox", { name: /联网/ }));
  await userEvent.click(screen.getByRole("button", { name: "保存设定" }));
  expect(api.saveSetting).toHaveBeenCalledWith("b", { text: "", webSearch: false });
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
});

test("a setting that could not be saved stays in the box, with the reason", async () => {
  const { onSaved } = setup({ saveSetting: () => Promise.reject(new ApiFailure("offline", "连不上 WL。", true)) });
  await userEvent.type(await box(), "，多举例");
  await userEvent.click(screen.getByRole("button", { name: "保存设定" }));
  expect((await screen.findByRole("alert")).textContent).toContain("连不上 WL。");
  expect((await box()).value).toBe("讲完整一些，多举例");
  expect(onSaved).not.toHaveBeenCalled();
});

test("a setting that cannot be read is not replaced by an empty one", async () => {
  const setting = vi.fn<Api["setting"]>().mockRejectedValueOnce(new ApiFailure("offline", "连不上 WL。", true)).mockResolvedValue({ text: "旧的", webSearch: true, folder: "" });
  setup({ setting });
  await screen.findByText(/连不上 WL。/);
  expect(screen.queryByRole("button", { name: "保存设定" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
  expect((await box()).value).toBe("旧的");
});

test("with another service it says that there is no web search", async () => {
  setup({}, "deepseek");
  await screen.findByText(/只有用 ChatGPT 登录时才能联网/);
});

test("nothing can be changed while it is being saved, so nothing gets lost", async () => {
  setup({ saveSetting: () => new Promise(() => {}) });
  const input = await box();
  await userEvent.click(screen.getByRole("button", { name: "保存设定" }));
  expect(input.disabled).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /联网/ }).disabled).toBe(true);
});
