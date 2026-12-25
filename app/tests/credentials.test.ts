import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { AccountFile } from "../server/adapters/credentials.ts";
import { tempDir, writeFile } from "./fixtures/temp.ts";

type Login = { type: "oauth"; access: string };
const isLogin = (value: unknown): value is Login => (value as Login | null)?.type === "oauth" && typeof (value as Login).access === "string";
const login = (access: string): Login => ({ type: "oauth", access });

function setup() {
  const dir = path.join(tempDir(), "data");
  const file = path.join(dir, "account.json");
  const logged: string[] = [];
  return { dir, file, logged, open: () => new AccountFile<Login>(file, isLogin, (event) => logged.push(event)) };
}

test("a sign-in survives a restart, is readable only by its owner, and leaves no temporary file", async () => {
  const { dir, file, open } = setup();
  await open().modify("openai", () => Promise.resolve(login("a")));
  expect(await open().read("openai")).toEqual(login("a"));
  expect(await open().list()).toEqual([{ providerId: "openai", type: "oauth" }]);
  expect(fs.readdirSync(dir)).toEqual(["account.json"]);
  if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
});

test("two changes at the same time run one after the other, and the second sees the first", async () => {
  const account = setup().open();
  const seen: unknown[] = [];
  await Promise.all(["a", "b"].map((name) => account.modify("openai", async (current) => {
    seen.push(current ?? null);
    await new Promise((done) => setTimeout(done, 5));
    return login(name);
  })));
  expect(seen).toEqual([null, login("a")]);
  expect(await account.read("openai")).toEqual(login("b"));
});

test("a change that fails or returns nothing leaves the sign-in as it was, and later changes still run", async () => {
  const account = setup().open();
  await account.modify("openai", () => Promise.resolve(login("a")));
  await expect(account.modify("openai", () => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
  expect(await account.modify("openai", () => Promise.resolve(undefined))).toEqual(login("a"));
});

test("the device id is made once and outlives signing out", async () => {
  const { open } = setup();
  const id = await open().deviceId();
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  await open().modify("openai", () => Promise.resolve(login("a")));
  await open().delete("openai");
  expect(await open().read("openai")).toBeUndefined();
  expect(await open().deviceId()).toBe(id);
});

test("the chosen model is remembered for each service", async () => {
  const { open } = setup();
  expect(await open().chosenModel("openai")).toBeNull();
  await open().chooseModel("openai", "m1");
  expect(await open().chosenModel("openai")).toBe("m1");
  expect(await open().chosenModel("deepseek")).toBeNull();
});

test.each(["{ broken", "[]", '{"deviceId":"x"}'])("a damaged file %j counts as signed out and is kept under another name", async (content) => {
  const { dir, file, logged, open } = setup();
  fs.mkdirSync(dir);
  writeFile(dir, "account.json", content);
  expect(await open().read("openai")).toBeUndefined();
  expect(fs.existsSync(file)).toBe(false);
  const kept = fs.readdirSync(dir);
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatch(/^account\.json\.broken-/);
  expect(fs.readFileSync(path.join(dir, kept[0] ?? ""), "utf8")).toBe(content);
  expect(logged).toEqual(["account_file_broken"]);
});

test("a folder that cannot be written is reported as such", async () => {
  const dir = tempDir();
  const account = new AccountFile<Login>(path.join(writeFile(dir, "file", "x"), "account.json"), isLogin, () => {});
  await expect(account.chooseModel("openai", "m")).rejects.toMatchObject({ category: "resource", code: "account_store_failed" });
});
