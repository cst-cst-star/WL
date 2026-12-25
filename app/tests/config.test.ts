import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { loadConfig } from "../server/config.ts";
import { WlError } from "../server/errors.ts";

test("defaults", () => {
  const c = loadConfig({});
  expect(c).toMatchObject({ mineruCommand: "mineru-kit", vaultDir: null, provider: "openai", model: null });
  expect(c.dataDir).toBe(path.join(os.homedir(), ".wl"));
});

test("a relative data dir is refused", () => {
  expect(() => loadConfig({ WL_DATA_DIR: "data" })).toThrow(/WL_DATA_DIR/);
});

test("a relative vault dir is refused", () => {
  expect(() => loadConfig({ WL_VAULT_DIR: "notes" })).toThrow(/WL_VAULT_DIR/);
});

test("a variable set to blanks counts as not set", () => {
  expect(loadConfig({ WL_VAULT_DIR: "  ", WL_MODEL: "" })).toMatchObject({ vaultDir: null, model: null });
});

test("values are taken from the environment, with spaces and Chinese in paths", () => {
  const dir = path.resolve("/tmp/我的 数据");
  const c = loadConfig({ WL_DATA_DIR: dir, WL_VAULT_DIR: dir, WL_MINERU: "D:\\venv\\mineru-kit.exe", WL_PROVIDER: "deepseek", WL_MODEL: "m" });
  expect(c).toEqual({ dataDir: dir, vaultDir: dir, mineruCommand: "D:\\venv\\mineru-kit.exe", provider: "deepseek", model: "m" });
});

test("a configuration error is a WlError the user can act on", () => {
  try {
    loadConfig({ WL_DATA_DIR: "data" });
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(WlError);
    expect(error).toMatchObject({ category: "data", code: "bad_config", retryable: false });
  }
});
