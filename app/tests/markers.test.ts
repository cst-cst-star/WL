import { expect, test } from "vitest";
import { dropCutOff, splitUnfinished, stripMarkers } from "../server/tutor/markers.ts";

test.each([
  ["见表\uE200cite\uE202turn0search1\uE201。", "见表。"],
  ["见表 citeturn411353view1。", "见表。"],
  ["见 \uE200cite\uE202turn0search1\uE202turn2view0\uE201 表", "见 表"],
  ["一citeturn0search1turn2news3二", "一二"],
  ["to cite a source, excited, citeturn", "to cite a source, excited, citeturn"],
  ["`a[b1]` 和 $x$", "`a[b1]` 和 $x$"],
])("%j is shown as %j", (raw, shown) => expect(stripMarkers(raw)).toBe(shown));

test("whatever pieces an answer arrives in, what was shown never has to be taken back", () => {
  const raw = "ARP \uE200cite\uE202turn0search1\uE201 是 citeturn411353view1turn1search0 协议 c，excited cite\n\n完 \uE200cite\uE202turn3view0\uE201";
  const whole = stripMarkers(raw);
  let shown = "";
  for (let end = 1; end <= raw.length; end++) {
    const settled = stripMarkers(splitUnfinished(raw.slice(0, end))[0]);
    expect(settled.startsWith(shown), `after ${end} characters`).toBe(true);
    expect(settled).not.toMatch(/[\uE200-\uE202]|citeturn/);
    shown = settled;
  }
  expect(whole.startsWith(shown)).toBe(true);
  expect(whole).toBe("ARP 是 协议 c，excited cite\n\n完");
});

test("ordinary words are not held back for long", () => {
  expect(splitUnfinished("接口的 cost 是")).toEqual(["接口的 cost 是", ""]);
  expect(splitUnfinished("excited cit")).toEqual(["excited", " cit"]);
});

test.each([["见表 citeturn0sea", "见表"], ["见表\uE200cite\uE202turn0search1\uE202tu", "见表"], ["见表 citeturn0search1turn2ne", "见表"], ["excited cite", "excited cite"], ["见表\n", "见表\n"]])(
  "an answer that broke off as %j ends as %j", (raw, shown) => expect(stripMarkers(dropCutOff(raw))).toBe(shown));
