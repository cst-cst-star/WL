// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { drawDiagram } from "../web/diagram.ts";
import { Markdown } from "../web/Markdown.tsx";

vi.mock("../web/diagram.ts", () => ({ drawDiagram: vi.fn() }));   // jsdom has no layout, which drawing needs
const { pictureOf } = await vi.importActual<typeof import("../web/diagram.ts")>("../web/diagram.ts");
const draw = vi.mocked(drawDiagram);

const PICTURE = "data:image/svg+xml,x";
const CODE = "flowchart TD\n  A[主机 A] --> B[主机 B]";
const BLOCK = `\`\`\`mermaid\n${CODE}\n\`\`\``;

beforeEach(() => { draw.mockReset().mockResolvedValue(PICTURE); });
afterEach(cleanup);

test("a picture has the size of its drawing and is well-formed", () => {
  const url = pictureOf('<svg width="100%" viewBox="0 0 360 549.8"><a xlink:href="x"><text>甲<br></text></a></svg>');
  const start = "data:image/svg+xml;charset=utf-8,";
  expect(url.startsWith(start)).toBe(true);
  const picture = new DOMParser().parseFromString(decodeURIComponent(url.slice(start.length)), "image/svg+xml");
  expect(picture.querySelector("parsererror")).toBeNull();
  expect([picture.documentElement.getAttribute("width"), picture.documentElement.getAttribute("height")]).toEqual(["360", "549.8"]);
  expect(picture.documentElement.textContent).toContain("甲");
});

test("a finished mermaid block becomes a picture, other code stays code", async () => {
  const { container } = render(<Markdown text={`前\n\n${BLOCK}\n\n\`\`\`c\nint x;\n\`\`\``} files={[]} />);
  expect((await screen.findByRole<HTMLImageElement>("img", { name: "图解" })).src).toBe(PICTURE);
  expect(draw.mock.calls.map(([code]) => code.trim())).toEqual([CODE]);
  expect(container.textContent).toContain("int x;");
  expect(container.textContent).not.toContain("flowchart");
});

test("a block that is still arriving shows its text and is not drawn", async () => {
  const { container } = render(<Markdown text={`前\n\n\`\`\`mermaid\n${CODE}`} files={[]} arriving />);
  await vi.waitFor(() => expect(container.textContent).toContain("主机 A"));
  expect(draw).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("画不出来");
});

test("a diagram is drawn once while the text after it grows", async () => {
  const { rerender } = render(<Markdown text={BLOCK} files={[]} arriving />);
  const picture = await screen.findByRole("img", { name: "图解" });
  for (const more of ["后", "后面", "后面的字"]) rerender(<Markdown text={`${BLOCK}\n\n${more}`} files={[]} arriving />);
  rerender(<Markdown text={`${BLOCK}\n\n后面的字`} files={[]} />);
  await screen.findByText("后面的字");
  expect(draw).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("img", { name: "图解" })).toBe(picture);
});

test("a diagram that cannot be drawn shows its text", async () => {
  draw.mockRejectedValue(new Error("Parse error"));
  const { container } = render(<Markdown text={`前文\n\n${BLOCK}\n\n后文`} files={[]} />);
  await screen.findByText("这张图画不出来，下面是它的原文。");
  for (const part of ["前文", CODE, "后文"]) expect(container.textContent).toContain(part);
  expect(container.querySelector("img")).toBeNull();
});

test("a click shows a figure in full size and another one brings it back", async () => {
  render(<Markdown text={BLOCK} files={[]} />);
  const figure = await screen.findByRole("button", { name: "图解" });
  const states = [figure.getAttribute("aria-pressed")];
  for (let click = 0; click < 2; click += 1) {
    await userEvent.click(figure);
    states.push(figure.getAttribute("aria-pressed"));
  }
  expect(states).toEqual(["false", "true", "false"]);
});
