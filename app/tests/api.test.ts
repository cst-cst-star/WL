import { afterEach, expect, test, vi } from "vitest";
import { api } from "../web/api.ts";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("a request that gets no answer ends with an explanation", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) =>
    new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason as Error))));
  const ended = expect(api.listBooks()).rejects.toMatchObject({ code: "timeout", retryable: true });
  await vi.advanceTimersByTimeAsync(31_000);
  await ended;
});

test("an answer in an unknown shape is reported, not thrown as a program error", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json([{ nonsense: true }])));
  await expect(api.listBooks()).rejects.toMatchObject({ code: "bad_answer" });
});

test.each([["stalls", "timeout"], ["breaks off", "offline"]])("an answer that %s halfway can be asked for again", async (how, code) => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => Promise.resolve(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("["));
      if (how === "stalls") signal!.addEventListener("abort", () => controller.error(signal!.reason));
      else controller.error(new TypeError("network error"));
    },
  }))));
  const ended = expect(api.listBooks()).rejects.toMatchObject({ code, retryable: true });
  await vi.advanceTimersByTimeAsync(31_000);
  await ended;
});
