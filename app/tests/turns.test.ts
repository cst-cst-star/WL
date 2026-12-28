import { expect, test } from "vitest";
import { Turns } from "../server/study/turns.ts";

const settle = () => new Promise((done) => setTimeout(done, 0));
function setup() {
  const turns = new Turns();
  const begun: string[] = [];
  const ask = (name: string, kind: "main" | "side") => {
    const abort = new AbortController();
    const place = turns.take(kind, abort.signal).then((release) => { begun.push(name); return release; });
    place.catch(() => undefined);
    return { place, abort };
  };
  return { begun, ask };
}

test("side questions leave a place for a main conversation", async () => {
  const { begun, ask } = setup();
  const first = ask("侧1", "side");
  for (const name of ["侧2", "侧3"]) ask(name, "side");
  ask("主1", "main");
  await settle();
  expect(begun).toEqual(["侧1", "侧2", "主1"]);
  ask("主2", "main");
  await settle();
  expect(begun).toHaveLength(3);
  (await first.place)();
  await settle();
  expect(begun).toEqual(["侧1", "侧2", "主1", "侧3"]);   // asked before 主2
});

test("whoever waits is passed over while it may not begin, and no longer", async () => {
  const { begun, ask } = setup();
  const [one, , main] = [ask("侧1", "side"), ask("侧2", "side"), ask("主1", "main"), ask("侧3", "side"), ask("主2", "main")];
  (await main.place)();
  await settle();
  expect(begun).toEqual(["侧1", "侧2", "主1", "主2"]);
  (await one.place)();
  await settle();
  expect(begun.at(-1)).toBe("侧3");
});

test("who gives up waiting takes no place, and a place is given back once", async () => {
  const { begun, ask } = setup();
  const running = [ask("主1", "main"), ask("主2", "main"), ask("主3", "main")];
  const waiting = [ask("主4", "main"), ask("主5", "main"), ask("主6", "main")];
  waiting[0]?.abort.abort();
  await expect(waiting[0]?.place).rejects.toThrow("已停止");
  const release = await running[0]?.place;
  release?.();
  release?.();
  await settle();
  expect(begun).toEqual(["主1", "主2", "主3", "主5"]);
});
