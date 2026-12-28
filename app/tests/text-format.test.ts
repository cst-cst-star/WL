import { expect, test } from "vitest";
import { isNote, noteFile, notePage } from "../shared/notes.ts";
import { joinFormat, splitFormat } from "../shared/text-format.ts";

test.each(["", "a", "a\nb\n", "a\r\nb\r\n", "\uFEFFa\r\nb", "\uFEFF", "a\r\nb\nc", "a\rb", "a\r\nb\r", "\r\n", "a\r\r\nb"])("%j comes back byte for byte", (text) => {
  const { body, format } = splitFormat(text);
  expect(joinFormat(body, format)).toBe(text);
});

test("a file from Windows is edited with plain line ends, and new lines get its own", () => {
  const { body, format } = splitFormat("\uFEFFa\r\nb\r\n");
  expect([body, format]).toEqual(["a\nb\n", { bom: true, eol: "\r\n" }]);
  expect(joinFormat("a\nx\nb\n", format)).toBe("\uFEFFa\r\nx\r\nb\r\n");
  expect(splitFormat("a\r\nb\nc")).toEqual({ body: "a\r\nb\nc", format: { bom: false, eol: "mixed" } });
});

test("notes are the Markdown files of one folder, in whatever way their name is written", () => {
  for (const file of ["notes/ARP.md", "./notes/ARP.md", "notes\\ARP.md", ".\\notes\\网络\\ARP.MD", "Notes/a.md"]) expect(isNote(file), file).toBe(true);
  for (const file of ["ARP.md", "notes/arp.html", "notes/.md", "x/notes/a.md", "notes.md"]) expect(isNote(file), file).toBe(false);
  expect(noteFile("网络/ARP")).toBe("notes/网络/ARP.md");
  expect(notePage("notes\\网络\\ARP.MD")).toBe("网络/ARP");
});
