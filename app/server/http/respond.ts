import type { Context } from "hono";
import type { z } from "zod";
import type { ApiError } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";

const NOT_FOUND = /_missing$/;

export function errorResponse(c: Context, error: WlError): Response {
  const status = error.code === "forbidden" ? 403
    : error.category === "data" ? (NOT_FOUND.test(error.code) || error.code === "not_found" ? 404 : 400)
    : error.code === "internal" ? 500
    : error.category === "logic" ? 409 : 503;
  const body: ApiError = { error: { code: error.code, message: error.message, retryable: error.retryable } };
  return c.json(body, status);
}

/** Reads a JSON body and checks it against its contract. */
export async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const raw: unknown = await c.req.json().catch(() => undefined);
  return check(schema, raw);
}

export function check<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new WlError("data", "bad_request", "请求的内容不完整或格式不对。", { cause: parsed.error });
  return parsed.data;
}
