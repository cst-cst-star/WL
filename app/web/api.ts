import { z } from "zod";
import { ApiError, Block, Book, ParseProgress, Section, type ManualSection } from "../shared/contracts.ts";

/** A request the server refused or could not answer. `message` is ready to show. */
export class ApiFailure extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

export const messageOf = (error: unknown) => error instanceof ApiFailure ? error.message : "页面出错了，请刷新后重试。";

async function call<T>(schema: z.ZodType<T>, method: string, url: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${url}`, body === undefined ? { method }
      : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new ApiFailure("offline", "连不上 WL。请确认运行 WL 的窗口还开着。", true);
  }
  if (!response.ok) {
    const parsed = ApiError.safeParse(await response.json().catch(() => null));
    if (parsed.success) throw new ApiFailure(parsed.data.error.code, parsed.data.error.message, parsed.data.error.retryable);
    throw new ApiFailure("bad_answer", `WL 返回了意外的结果（${response.status}）。`, true);
  }
  return schema.parse(response.status === 204 ? undefined : await response.json());
}

const Nothing = z.undefined();

export const api = {
  listBooks: () => call(z.array(Book), "GET", "/books"),
  importBook: (path: string) => call(Book, "POST", "/books", { path }),
  fileUrl: (bookId: string) => `/api/books/${bookId}/file`,
  progress: (bookId: string) => call(ParseProgress, "GET", `/books/${bookId}/progress`),
  resume: (bookId: string) => call(Nothing, "POST", `/books/${bookId}/resume`),
  retryPage: (bookId: string, page: number) => call(Nothing, "POST", `/books/${bookId}/pages/${page}/retry`),
  blocks: (bookId: string, first: number, last: number) => call(z.array(Block), "GET", `/books/${bookId}/blocks?first=${first}&last=${last}`),
  sections: (bookId: string) => call(z.array(Section), "GET", `/books/${bookId}/sections`),
  saveSections: (bookId: string, sections: ManualSection[]) => call(z.array(Section), "PUT", `/books/${bookId}/sections`, { sections }),
  openSection: (sectionId: string) => call(Nothing, "POST", `/sections/${sectionId}/open`),
};
export type Api = typeof api;
