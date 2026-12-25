/** One JSON object per line. Never pass secrets, sign-in links, book text or conversation text in `fields`. */
export type Log = (event: string, fields?: Record<string, string | number | boolean | null>) => void;

export const consoleLog: Log = (event, fields = {}) => {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
};

export const silentLog: Log = () => {};
