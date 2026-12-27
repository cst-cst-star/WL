/** The file in the workspace an address in an answer means, or null for any other address. Models also write `sandbox:/mnt/data/x`, as in ChatGPT. */
export function fileNameOf(address: string): string | null {
  const name = address.replace(/^sandbox:(?:\/mnt\/data)?\//, "").replace(/^\.\//, "");
  if (/^(?:[a-z][a-z0-9+.-]*:|[/#?])/i.test(name)) return null;
  try {
    return decodeURIComponent(name) || null;
  } catch {
    return null;   // a stray "%"
  }
}

/** The address that starts at `at`. Like in Markdown, without <> it may hold brackets as long as they come in pairs. */
function addressAt(markdown: string, at: number): string {
  const bracketed = /^<([^>\n]+)>/.exec(markdown.slice(at, at + MAX_ADDRESS))?.[1];
  if (bracketed !== undefined) return bracketed;
  let open = 0;
  for (let end = at; end < Math.min(markdown.length, at + MAX_ADDRESS); end += 1) {
    const char = markdown.charAt(end);
    if (char === "(") open += 1;
    else if (char === ")" && open > 0) open -= 1;
    else if (char === ")" || /\s/.test(char)) return open ? "" : markdown.slice(at, end);
  }
  return "";
}
const MAX_ADDRESS = 2000;

/** The names of all files that links and pictures of a Markdown text point to. */
export const filesIn = (markdown: string): string[] =>
  [...new Set([...markdown.matchAll(/\]\(\s*/g)].flatMap((start) => fileNameOf(addressAt(markdown, start.index + start[0].length)) ?? []))];
