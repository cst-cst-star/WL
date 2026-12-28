/** How a text file marks its beginning and its line ends. Editors and models work with "\n" alone, and the rest of a file must not change for it. */
export type TextFormat = { bom: boolean; eol: "\n" | "\r\n" | "mixed" };
const BOM = "\uFEFF";

/** `body` has only "\n", unless the line ends are mixed: then every "\r" stays, because nothing could put it back. */
export function splitFormat(text: string): { body: string; format: TextFormat } {
  const bom = text.startsWith(BOM);
  const body = bom ? text.slice(1) : text;
  if (!body.includes("\r")) return { body, format: { bom, eol: "\n" } };
  const unix = body.replaceAll("\r\n", "\n");
  return unix.replaceAll("\n", "\r\n") === body && !unix.includes("\r") ? { body: unix, format: { bom, eol: "\r\n" } } : { body, format: { bom, eol: "mixed" } };
}

export const joinFormat = (body: string, { bom, eol }: TextFormat): string => (bom ? BOM : "") + (eol === "\r\n" ? body.replace(/\r?\n/g, "\r\n") : body);
