import { Hono } from "hono";
import { z } from "zod";
import type { AuthStatus } from "../../shared/contracts.ts";
import type { ModelClient } from "../adapters/pi.ts";
import { WlError } from "../errors.ts";
import type { Log } from "../log.ts";
import { readBody } from "./respond.ts";

const ChoiceBody = z.object({ id: z.string().min(1) });

export function authRoutes({ models, log }: { models: ModelClient; log: Log }): Hono {
  const signIn = new SignIn(models, log);
  return new Hono()
    .get("/auth", async (c) => c.json({ ...await models.status(), signingIn: signIn.waiting, problem: signIn.problem } satisfies AuthStatus))
    .post("/auth/login", async (c) => c.json({ url: await signIn.start() }))
    .delete("/auth", async (c) => {
      await signIn.cancel();
      await models.logout();
      return c.body(null, 204);
    })
    .get("/models", async (c) => c.json(await models.models()))
    .put("/models/selected", async (c) => {
      await models.selectModel((await readBody(c, ChoiceBody)).id);
      return c.body(null, 204);
    });
}

/** One sign-in at a time. It goes on after the request that started it, until the learner has finished in the browser. */
class SignIn {
  readonly #models: ModelClient;
  readonly #log: Log;
  #current: { url: Promise<string>; ended: Promise<void>; stop: AbortController } | null = null;
  /** Why the last one failed, in Chinese. */
  problem: string | null = null;

  constructor(models: ModelClient, log: Log) {
    this.#models = models;
    this.#log = log;
  }

  get waiting(): boolean { return this.#current !== null; }

  /** The address of the sign-in page; of the page already waiting, if there is one. */
  start(): Promise<string> {
    if (this.#current) return this.#current.url;
    this.problem = null;
    const stop = new AbortController();
    const { promise: url, resolve, reject } = Promise.withResolvers<string>();
    const ended = this.#models.login(resolve, stop.signal).then(
      () => { this.#log("login_done"); },
      (error: unknown) => {
        reject(error);   // no effect once the address was handed out
        const known = error instanceof WlError ? error : new WlError("logic", "internal", "登录时程序内部出错，请重试。");
        if (known.code !== "stopped") this.problem = known.message;
        this.#log("login_failed", { code: known.code });
      },
    ).finally(() => { this.#current = null; });
    this.#current = { url, ended, stop };
    return url;
  }

  async cancel(): Promise<void> {
    this.#current?.stop.abort();
    await this.#current?.ended;
    this.problem = null;
  }
}
