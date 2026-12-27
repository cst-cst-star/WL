import { expect, test } from "vitest";
import { fileNameOf, filesIn } from "../shared/files.ts";

test.each([
  ["arp.html", "arp.html"], ["./图/a.svg", "图/a.svg"], ["%E5%9B%BE/a.svg", "图/a.svg"], ["sandbox:/mnt/data/arp.html", "arp.html"], ["sandbox:/arp.html", "arp.html"],
  ["https://example.org/a.svg", null], ["data:text/html,x", null], ["//example.org/a", null], ["/api/books", null], ["#part", null], ["100%.html", null], ["", null],
])("%j means the file %j", (address, name) => expect(fileNameOf(address)).toBe(name));

test("names with brackets are found whole", () => {
  expect(filesIn("![过程](arp(1).html) 和（[二](图(2)/b.svg)）")).toEqual(["arp(1).html", "图(2)/b.svg"]);
});

test("brackets may lie in each other, and one without its partner ends the address", () => {
  expect(filesIn("![a](arp(v(1)).html) [b](x.html) [c](open(.html [d](y.html)")).toEqual(["arp(v(1)).html", "x.html", "y.html"]);
});

test("every file an answer points to is found once", () => {
  expect(filesIn('![一](arp.html) [二](<a b.html>) [三](arp.html "标题") [四](https://example.org/x)')).toEqual(["arp.html", "a b.html"]);
});
