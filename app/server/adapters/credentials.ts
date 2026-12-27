import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { WlError } from "../errors.ts";
import type { Log } from "../log.ts";

const Content = z.object({ deviceId: z.uuid(), models: z.record(z.string(), z.string()), credentials: z.record(z.string(), z.unknown()) });
type Content = z.infer<typeof Content>;
type Options = { signal?: AbortSignal };

/**
 * The sign-in, the id of this installation and the chosen models, in one file only its owner can read. Changes run one
 * after the other: renewing a sign-in replaces the token it uses, so two renewals at once would lose the account.
 */
export class AccountFile<C extends { type: string }> {
  readonly #file: string;
  readonly #isCredential: (value: unknown) => value is C;
  readonly #log: Log;
  #last: Promise<unknown> = Promise.resolve();

  constructor(file: string, isCredential: (value: unknown) => value is C, log: Log) {
    this.#file = file;
    this.#isCredential = isCredential;
    this.#log = log;
  }

  async read(provider: string): Promise<C | undefined> {
    return this.#credential(await this.#load(), provider);
  }

  async list(): Promise<{ providerId: string; type: C["type"] }[]> {
    const content = await this.#load();
    return Object.keys(content.credentials).flatMap((providerId) => {
      const credential = this.#credential(content, providerId);
      return credential ? [{ providerId, type: credential.type }] : [];
    });
  }

  modify(provider: string, change: (current: C | undefined) => Promise<C | undefined>, { signal }: Options = {}): Promise<C | undefined> {
    return this.#alone(async () => {
      signal?.throwIfAborted();
      const current = this.#credential(await this.#load(), provider);
      const next = await change(current);
      if (!next) return current;
      const content = await this.#load();
      await this.#save({ ...content, credentials: { ...content.credentials, [provider]: next } });
      return next;
    });
  }

  delete(provider: string): Promise<void> {
    return this.#alone(async () => {
      const content = await this.#load();
      await this.#save({ ...content, credentials: Object.fromEntries(Object.entries(content.credentials).filter(([id]) => id !== provider)) });
    });
  }

  /** Sent when signing in, so that the provider recognises this installation. */
  deviceId(): Promise<string> {
    return this.#alone(async () => {
      const content = await this.#load();
      await this.#save(content);
      return content.deviceId;
    });
  }

  async chosenModel(provider: string): Promise<string | null> {
    return (await this.#load()).models[provider] ?? null;
  }

  chooseModel(provider: string, model: string): Promise<void> {
    return this.#alone(async () => {
      const content = await this.#load();
      await this.#save({ ...content, models: { ...content.models, [provider]: model } });
    });
  }

  #alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#last.then(work);
    this.#last = run.catch(() => undefined);   // the caller gets the failure; the next change must still run
    return run;
  }

  #credential(content: Content, provider: string): C | undefined {
    const value = content.credentials[provider];
    return this.#isCredential(value) ? value : undefined;
  }

  async #load(): Promise<Content> {
    const empty = { deviceId: randomUUID(), models: {}, credentials: {} };
    let text: string;
    try {
      text = await fs.promises.readFile(this.#file, "utf8");
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return empty;
      throw storeFailed();
    }
    const parsed = Content.safeParse(parseJson(text));
    if (parsed.success) return parsed.data;
    this.#log("account_file_broken");
    await fs.promises.rename(this.#file, `${this.#file}.broken-${Date.now()}`).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw storeFailed();   // ENOENT: another reader has already put it aside
    });
    return empty;
  }

  /** Writes beside the file and renames, so that a crash leaves either the old content or the new. */
  async #save(content: Content): Promise<void> {
    const temporary = `${this.#file}.${randomUUID()}.tmp`;
    try {
      await fs.promises.mkdir(path.dirname(this.#file), { recursive: true });
      await fs.promises.writeFile(temporary, JSON.stringify(content), { mode: 0o600, flush: true });
      await fs.promises.rename(temporary, this.#file);
    } catch {
      await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
      throw storeFailed();
    }
  }
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

const storeFailed = () => new WlError("resource", "account_store_failed", "登录信息读写不了，请检查磁盘空间和数据文件夹的权限。");
