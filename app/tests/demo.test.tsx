// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileRef } from "../shared/contracts.ts";
import { ApiFailure, checkFile } from "../web/api.ts";
import { Markdown } from "../web/Markdown.tsx";

vi.mock("../web/api.ts", async (original) => ({ ...await original<typeof import("../web/api.ts")>(), checkFile: vi.fn() }));
const check = vi.mocked(checkFile);

const FILE: FileRef = { name: "arp.html", version: "b".repeat(64) };
const TEXT = "前文\n\n![ARP 过程](arp.html)\n\n后文";
const frame = () => document.querySelector("iframe");
const button = (name: string) => screen.getByRole("button", { name });
const start = async () => {
  await userEvent.click(button("运行"));
  await vi.waitFor(() => { expect(frame()).not.toBeNull(); });
};

// jsdom cannot fill the screen.
let filling: Element | null = null;
const show = (element: Element | null) => {
  filling = element;
  document.dispatchEvent(new Event("fullscreenchange"));
};
const enter = vi.fn(function (this: Element) { show(this); return Promise.resolve(); });
const leave = vi.fn(() => { show(null); return Promise.resolve(); });
Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => filling });
document.exitFullscreen = leave;
HTMLElement.prototype.requestFullscreen = enter;

beforeEach(() => {
  filling = null;
  vi.clearAllMocks();
  check.mockReset().mockResolvedValue(null);
});
afterEach(cleanup);

test("a page the AI wrote waits until the learner starts it", async () => {
  render(<Markdown text={TEXT} files={[FILE]} />);
  expect(screen.getByText("ARP 过程")).toBeTruthy();
  expect(frame()).toBeNull();
  expect(check).not.toHaveBeenCalled();
  await start();
  expect(check).toHaveBeenCalledWith(FILE);
  const page = frame()!;
  expect(page.title).toBe("ARP 过程");
  expect(page.getAttribute("sandbox")).toBe("allow-scripts");
  expect(page.hasAttribute("allow")).toBe(false);
  expect(page.getAttribute("src")).toBe(`/api/files/${FILE.version}/arp.html/content`);
  const link = screen.getByRole<HTMLAnchorElement>("link", { name: "在新标签页打开" });
  expect([link.getAttribute("href"), link.target, link.rel]).toEqual([`/api/files/${FILE.version}/arp.html`, "_blank", "noopener noreferrer"]);
});

test.each(["https://evil.example/a.html", `/api/files/${FILE.version}/arp.html/content`, `${location.origin}/api/books`, "none.html"])("%s cannot be run", (address) => {
  render(<Markdown text={`![x](${address})`} files={[FILE]} />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(frame()).toBeNull();
});

test("a link to a page stays a link, and the ending may be written in capitals", () => {
  render(<Markdown text={"[打开](arp.html)\n\n![大写](a.HTM)"} files={[FILE, { name: "a.HTM", version: "c".repeat(64) }]} />);
  expect(screen.getByRole("link", { name: "打开" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "运行" })).toHaveLength(1);
});

test("a running page is not loaded again while the answer goes on", async () => {
  const { rerender } = render(<Markdown text={TEXT} files={[FILE]} arriving />);
  await start();
  const page = frame();
  const files = [{ ...FILE }];
  rerender(<Markdown text={`${TEXT}，还有`} files={files} arriving />);
  rerender(<Markdown text={`${TEXT}，还有\n\n一段`} files={files} arriving />);
  rerender(<Markdown text={`${TEXT}，还有\n\n一段`} files={[{ ...FILE }]} />);
  expect(frame()).toBe(page);
});

test("a page that was written again waits to be started again", async () => {
  const { rerender } = render(<Markdown text={TEXT} files={[FILE]} />);
  await start();
  await userEvent.click(button("放大"));
  rerender(<Markdown text={TEXT} files={[{ ...FILE, version: "d".repeat(64) }]} />);
  expect(frame()).toBeNull();
  expect(button("运行")).toBeTruthy();
  expect(leave).toHaveBeenCalledOnce();
});

test("a page written again while it is being checked is not started", async () => {
  let found: (value: null) => void = () => undefined;
  check.mockReturnValue(new Promise((resolve) => { found = resolve; }));
  const { rerender } = render(<Markdown text={TEXT} files={[FILE]} />);
  await userEvent.click(button("运行"));
  expect(button("正在打开").hasAttribute("disabled")).toBe(true);
  rerender(<Markdown text={TEXT} files={[{ ...FILE, version: "d".repeat(64) }]} />);
  await act(async () => { found(null); await Promise.resolve(); });
  expect(frame()).toBeNull();
  expect(button("运行")).toBeTruthy();
});

test.each(["running", "being checked"])("a page that was %s does not start by itself when its old version comes back", async (state) => {
  let found: (value: null) => void = () => undefined;
  if (state === "being checked") check.mockReturnValue(new Promise((resolve) => { found = resolve; }));
  const { rerender } = render(<Markdown text={TEXT} files={[FILE]} />);
  await userEvent.click(button("运行"));
  rerender(<Markdown text={TEXT} files={[{ ...FILE, version: "d".repeat(64) }]} />);
  rerender(<Markdown text={TEXT} files={[FILE]} />);
  await act(async () => { found(null); await Promise.resolve(); });
  expect(frame()).toBeNull();
  expect(button("运行")).toBeTruthy();
});

test("stopping takes the page away, and it can be started afresh", async () => {
  render(<Markdown text={TEXT} files={[FILE]} />);
  await start();
  await userEvent.click(button("停止"));
  expect(frame()).toBeNull();
  await start();
});

test("a page can fill the screen and come back", async () => {
  render(<Markdown text={TEXT} files={[FILE]} />);
  await start();
  const page = frame();
  await userEvent.click(button("放大"));
  expect(filling?.contains(page)).toBe(true);
  await userEvent.click(button("缩回"));
  expect(leave).toHaveBeenCalledOnce();
  expect(button("放大")).toBeTruthy();
  expect(frame()).toBe(page);
});

test("a browser that cannot fill the screen says so", async () => {
  enter.mockRejectedValueOnce(new TypeError("no"));
  render(<Markdown text={TEXT} files={[FILE]} />);
  await start();
  await userEvent.click(button("放大"));
  expect(await screen.findByText("这个浏览器放大不了，请在新标签页打开。")).toBeTruthy();
  expect(frame()).not.toBeNull();
});

test("Escape in a full-screen page does not close the side question around it", async () => {
  const outside = vi.fn();
  render(<div onKeyDown={outside}><Markdown text={TEXT} files={[FILE]} /></div>);
  await start();
  await userEvent.click(button("放大"));
  fireEvent.keyDown(button("缩回"), { key: "Escape" });
  expect(leave).toHaveBeenCalledOnce();
  expect(outside).not.toHaveBeenCalled();
  fireEvent.keyDown(button("放大"), { key: "Escape" });
  expect(outside).toHaveBeenCalledOnce();
});

test("a page that cannot be opened says why", async () => {
  check.mockRejectedValueOnce(new ApiFailure("not_found", "找不到这个文件。", false));
  render(<Markdown text={TEXT} files={[FILE]} />);
  await userEvent.click(button("运行"));
  expect(await screen.findByText("这个演示打不开：找不到这个文件。")).toBeTruthy();
  expect(frame()).toBeNull();
  for (const words of ["前文", "后文"]) expect(screen.getByText(words)).toBeTruthy();
  await userEvent.click(button("重试"));
  await vi.waitFor(() => { expect(frame()).not.toBeNull(); });
});
