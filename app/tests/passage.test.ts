import { expect, test } from "vitest";
import { isSafeName } from "../server/adapters/workspace.ts";
import { pageNameFor, passageOf } from "../web/notes/passage.ts";

test("a passage is a quotation whose last line says where it is from", () => {
  expect(passageOf("ARP 用于解析。\n\n第二段\r\n接着\n", { kind: "book", title: "计算机网络", page: 159 }))
    .toBe("> ARP 用于解析。\n>\n> 第二段\n> 接着\n> （《计算机网络》第 159 页）");
  expect(passageOf("两次访存", { kind: "answer", section: "4.2 寻址方式", date: "2026-12-28" })).toBe("> 两次访存\n> （AI 回答，4.2 寻址方式，2026-12-28）");
  expect(passageOf("两次访存", { kind: "side", section: "4.2 寻址方式", date: "2026-12-28" })).toBe("> 两次访存\n> （AI 侧问，4.2 寻址方式，2026-12-28）");
  expect(passageOf("一", { kind: "note", page: "ARP" })).toBe("> 一\n> （笔记：ARP）");
});

test("a table does not swallow the line that says where it is from", () => {
  for (const table of ["| a |\n|---|\n| b |", "<table><tr><td>b</td></tr></table>"]) {
    expect(passageOf(table, { kind: "note", page: "ARP" })).toMatch(/\n>\n> （笔记：ARP）$/);
  }
});

test("a section gives a page name that every system accepts", () => {
  expect(pageNameFor("4.2 寻址方式")).toBe("4.2 寻址方式");
  expect(pageNameFor("TCP/IP: 为什么?")).toBe("TCP-IP- 为什么-");
  for (const title of ["a\\b", "什么是 <T>…", "结尾.", " ", "长".repeat(400), "a\tb", "AUX", "con.1 序"]) expect(isSafeName(pageNameFor(title)), title).toBe(true);
});
