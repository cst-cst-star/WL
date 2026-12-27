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

/** Like Markdown, an address without <> may hold brackets as long as they come in pairs. */
const ADDRESS = /\]\(\s*(?:<([^>\n]+)>|((?:[^\s()]|\([^\s()]*\))+))/g;

/** The names of all files that links and pictures of a Markdown text point to. */
export const filesIn = (markdown: string): string[] =>
  [...new Set([...markdown.matchAll(ADDRESS)].flatMap(([, bracketed, plain]) => fileNameOf(bracketed ?? plain ?? "") ?? []))];
