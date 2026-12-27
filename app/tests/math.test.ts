import { expect, test } from "vitest";
import { extractFormulas, normalizeBold, normalizeMath } from "../shared/math.ts";

test.each([
  ["\\[\nx^2\n\\]", "$$\nx^2\n$$"],
  ["由 \\(a+b\\) 得", "由 $a+b$ 得"],
  ["由 \\( a \\)、\\(b\\) 得", "由 $a$、$b$ 得"],
  ["`\\[x\\]` 是代码", "`\\[x\\]` 是代码"],
  ["``a ` \\(x\\)`` 和 \\(y\\)", "``a ` \\(x\\)`` 和 $y$"],
  ["多了一个 ` 号\n\n由 \\(x\\) 得 `y`", "多了一个 ` 号\n\n由 $x$ 得 `y`"],
  ["```tex\n\\[x\\]\n```", "```tex\n\\[x\\]\n```"],
  ["```tex\n\\[x\\] 还没写完", "```tex\n\\[x\\] 还没写完"],
  ["未结束 \\[x", "未结束 \\[x"],
  ["得 \\[x\\] 所以", "得\n$$\nx\n$$\n所以"],
  ["\\[x\\]\n下一行", "$$\nx\n$$\n下一行"],
  ["- 有效地址：\\[EA=(A)\\]", "- 有效地址：\n  $$\n  EA=(A)\n  $$"],
  ["1. 见\n   \\[\n   x\n   \\]", "1. 见\n   $$\n   x\n   $$"],
  ["$$x^2$$", "$$\nx^2\n$$"],
  ["$$\na\\\\[2pt] b\n$$", "$$\na\\\\[2pt] b\n$$"],
  ["\\[\na\\\\[2pt] b\n\\]", "$$\na\\\\[2pt] b\n$$"],
])("formulas in %j", (input, expected) => expect(normalizeMath(input)).toBe(expected));

test.each([
  ["**结论：**间接寻址", "**结论**：间接寻址"],
  ["它叫**“间址”**，", "它叫“**间址**”，"],
  ["**a** 和 **b**", "**a** 和 **b**"],
  ["`**x：**y`", "`**x：**y`"],
  ["**未完：", "**未完："],
])("bold next to Chinese punctuation in %j", (input, expected) => expect(normalizeBold(input)).toBe(expected));

test("formulas are found in both notations, and not in code", () => {
  expect(extractFormulas("由 $a+b$ 和 \\(c\\)：\n\\[\nx^2\n\\]\n`$no$`\n```\n$$no$$\n```\n价格 \\$5")).toEqual(["a+b", "c", "x^2"]);
});
