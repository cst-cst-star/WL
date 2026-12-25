/** One JSON object per line. Never pass secrets, sign-in links, book text or conversation text in `fields`. */
export type Log = (event: string, fields?: Record<string, string | number | boolean | null>) => void;

export const consoleLog: Log = (event, fields = {}) => {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
};

export const silentLog: Log = () => {};

/** The stack without the message it starts with. If the message cannot be cut out for certain, nothing is kept. */
export function framesOf({ stack = "", message }: Error): string {
  const start = stack.indexOf(message);
  if (start < 0) return "";
  return stack.slice(start + message.length).split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 8).join("\n");
}
