export type ErrorCategory = "network" | "data" | "model" | "logic" | "resource";

/** A failure the program expects. `message` is shown to the user, so it is written in Chinese. */
export class WlError extends Error {
  readonly category: ErrorCategory;
  readonly code: string;
  readonly retryable: boolean;

  constructor(category: ErrorCategory, code: string, message: string, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "WlError";
    this.category = category;
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}
