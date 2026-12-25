import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { WlError } from "./errors.ts";

const text = z.string().trim().transform((value) => value || undefined).optional();
const absolutePath = text.refine((value) => value === undefined || path.isAbsolute(value), "必须是完整路径（绝对路径）");

const Env = z.object({
  WL_DATA_DIR: absolutePath,
  WL_VAULT_DIR: absolutePath,
  WL_MINERU: text,
  WL_PROVIDER: text,
  WL_MODEL: text,
});

export type Config = {
  dataDir: string;
  mineruCommand: string;
  vaultDir: string | null;
  provider: string;
  model: string | null;
};

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join(".")}：${issue.message}`).join("；");
    throw new WlError("data", "bad_config", `设置有误。${details}`);
  }
  const e = parsed.data;
  return {
    dataDir: e.WL_DATA_DIR ?? path.join(os.homedir(), ".wl"),
    mineruCommand: e.WL_MINERU ?? "mineru-kit",
    vaultDir: e.WL_VAULT_DIR ?? null,
    provider: e.WL_PROVIDER ?? "openai",
    model: e.WL_MODEL ?? null,
  };
}
