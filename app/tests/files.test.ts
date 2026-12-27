import { expect, test } from "vitest";
import { fileNameOf, filesIn } from "../shared/files.ts";

test.each([
  ["arp.html", "arp.html"], ["./图/a.svg", "图/a.svg"], ["%E5%9B%BE/a.svg", "图/a.svg"], ["sandbox:/mnt/data/arp.html", "arp.html"], ["sandbox:/arp.html", "arp.html"],
  ["https://example.org/a.svg", null], ["data:text/html,x", null], ["//example.org/a", null], ["/api/books", null], ["#part", null], ["100%.html", null], ["", null],
])("%j means the file %j", (address, name) => expect(fileNameOf(address)).toBe(name));

test("every file an answer points to is found once", () => {
  expect(filesIn('![一](arp.html) [二](<a b.html>) [三](arp.html "标题") [四](https://example.org/x)')).toEqual(["arp.html", "a b.html"]);
});
