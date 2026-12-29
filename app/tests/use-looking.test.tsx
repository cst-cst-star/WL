// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Api } from "../web/api.ts";
import { useFolder } from "../web/notes/use-folder.ts";
import { useNotePages } from "../web/notes/use-note-pages.ts";

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const see = async (state: "visible" | "hidden") => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(0);
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const HOOKS = [
  ["the pages", 2000, (look: () => Promise<unknown>) => { const api = { notes: look } as unknown as Api; return renderHook(() => useNotePages(api, "b")); }],
  ["the folder", 10_000, (look: () => Promise<unknown>) => { const api = { folderView: look } as unknown as Api; return renderHook(() => useFolder(api, "b", true)); }],
] as const;

test.each(HOOKS)("%s are looked up at once, again after a while, and at once when the page is seen again", async (_name, every, start) => {
  const look = vi.fn(() => Promise.resolve({ problem: null }));
  start(look);
  await pass(0);
  expect(look).toHaveBeenCalledTimes(1);
  await pass(every - 1);
  expect(look).toHaveBeenCalledTimes(1);
  await pass(1);
  expect(look).toHaveBeenCalledTimes(2);
  await see("hidden");
  await pass(every * 5);
  expect(look).toHaveBeenCalledTimes(2);
  await see("visible");
  expect(look).toHaveBeenCalledTimes(3);
  await pass(every);
  expect(look).toHaveBeenCalledTimes(4);   // one timer, not two
});

test.each(HOOKS)("%s are left alone once the view is gone, also when a look was still on its way", async (_name, every, start) => {
  let arrive = (_found: object) => {};
  const look = vi.fn(() => new Promise<object>((resolve) => { arrive = resolve; }));
  const { unmount } = start(look);
  await pass(0);
  unmount();
  arrive({ problem: null });
  await see("visible");
  await pass(every * 3);
  expect(look).toHaveBeenCalledTimes(1);
});
