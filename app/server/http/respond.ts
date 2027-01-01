import type { Context } from "hono";
import type { z } from "zod";
import type { ApiError } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";

const STATUS: Record<string, 401 | 403 | 404 | 409 | 416 | 500> = {
  not_connected: 401, login_expired: 401, forbidden: 403, internal: 500, bad_range: 416, sections_changed: 409, shelf_changed: 409, book_file_changed: 409, folder_name_taken: 409,
  not_found: 404, note_missing: 404, folder_file_missing: 404, book_missing: 404, folder_missing: 404, section_missing: 404, page_missing: 404, book_file_missing: 404, thread_missing: 404, message_missing: 404, selection_missing: 404, file_missing: 404,
};
const BY_CATEGORY = { data: 400, logic: 409, network: 503, model: 503, resource: 503 } as const;

export function errorResponse(c: Context, error: WlError): Response {
  const status = STATUS[error.code] ?? BY_CATEGORY[error.category];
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
