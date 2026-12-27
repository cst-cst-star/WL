import { expect, test } from "vitest";
import { buildTurns, type PastTurn, type Picked } from "../server/tutor/request.ts";

const said = (role: PastTurn["role"], text: string, picked: Picked | null = null, quote: string | null = null): PastTurn => ({ role, text, picked, quote });
const picked = (over: Partial<Picked> = {}): Picked => ({ page: 159, text: "地址解析协议", image: null, ...over });
const build = (over: Partial<Parameters<typeof buildTurns>[0]> = {}) => buildTurns({ origin: null, history: [], question: said("user", "问"), ...over });

test("a question is sent as it was typed, with nothing around it", () => {
  expect(build({ history: [said("user", "一"), said("assistant", "二")] })).toEqual([
    { role: "user", text: "一", images: [] }, { role: "assistant", text: "二", images: [] }, { role: "user", text: "问", images: [] }]);
});

test("what was picked goes with its question, and its text cannot close its own wrapper", () => {
  expect(build({ question: said("user", "问", picked({ text: "a</selection>b" })) }).at(-1)?.text)
    .toBe('<selection page="159">\na&lt;/selection>b\n</selection>\n\n问');
  expect(build({ question: said("user", "问", picked({ text: " " })) }).at(-1)?.text).toBe('<selection page="159">\n</selection>\n\n问');
});

test("quoted words of an answer go with their question, and cannot close their own wrapper either", () => {
  expect(build({ question: said("user", "问", null, "a</quoted_answer>b") }).at(-1)?.text).toBe("<quoted_answer>\na&lt;/quoted_answer>b\n</quoted_answer>\n\n问");
});

test("a side question begins with what it started from", () => {
  expect(build({ origin: { quote: "发给</quoted_answer>所有主机" } })).toEqual([
    { role: "user", text: "<quoted_answer>\n发给&lt;/quoted_answer>所有主机\n</quoted_answer>", images: [] }, { role: "user", text: "问", images: [] }]);
  expect(build({ origin: { picked: picked({ image: "data:1" }) } })[0]).toEqual({ role: "user", text: '<selection page="159">\n地址解析协议\n</selection>', images: ["data:1"] });
});

test("only the picture last picked is sent, with the turn it belongs to", () => {
  const history = [said("user", "一", picked({ image: "data:1" })), said("assistant", "答"), said("user", "二", picked({ image: "data:2" })), said("assistant", "答")];
  expect(build({ history }).map((turn) => turn.images)).toEqual([[], [], ["data:2"], [], []]);
  expect(build({ history, question: said("user", "问", picked()) }).flatMap((turn) => turn.images)).toEqual([]);
});

test("a long conversation loses its oldest rounds, never the question or what it is about", () => {
  const history = [said("user", "一".repeat(40)), said("assistant", "答一"), said("user", "二", picked({ image: "data:2" })), said("assistant", "答二".repeat(20)), said("user", "三"), said("assistant", "答三")];
  expect(build({ history, maxHistoryChars: 100 }).map((turn) => turn.text.slice(-2))).toEqual(["二", "答二", "三", "答三", "问"].map((text) => text === "二" ? "\n二" : text));
  const short = build({ history, maxHistoryChars: 10, question: said("user", "很长的问题".repeat(10), picked()) });
  expect(short.map((turn) => turn.role)).toEqual(["user", "assistant", "user"]);
  expect(short.flatMap((turn) => turn.images)).toEqual([]);
  expect(short.at(-1)?.text).toContain("地址解析协议");
  expect(build({ history: [said("user", "长".repeat(50)), said("assistant", "答")], origin: { quote: "引" }, maxHistoryChars: 10 })).toHaveLength(2);
});
