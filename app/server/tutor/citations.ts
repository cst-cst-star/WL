import type { Block, Citation } from "../../shared/contracts.ts";

const LIST = String.raw`\[\s*b\d+(?:\s*[,，、]\s*b\d+)*\s*\]`;
const CITATIONS = new RegExp(` ?${LIST}(?: ?${LIST})*`, "g");
const UNFINISHED = new RegExp(String.raw` ?(?:${LIST} ?)*(?:\[(?:b[\sb\d,，、]*)?)?$`);

/** Turns the temporary numbers a model cites into page numbers. A number that was never given to it is removed. */
export function resolveCitations(text: string, refs: ReadonlyMap<string, Block>): { text: string; citations: Citation[] } {
  const found = new Map<string, number>();
  const resolved = text.replace(CITATIONS, (match) => {
    const pages = new Set<number>();
    for (const [ref] of match.matchAll(/b\d+/g)) {
      const page = refs.get(ref)?.page;
      if (page === undefined) continue;
      found.set(ref, page);
      pages.add(page);
    }
    return pages.size ? `（${[...pages].map((page) => `p.${page}`).join("、")}）` : "";
  });
  return { text: resolved, citations: [...found].map(([ref, page]) => ({ ref, page })) };
}

/** Splits text that is still arriving into what can be shown and a citation at its end that may go on. */
export function splitUnfinished(text: string): [ready: string, held: string] {
  const at = UNFINISHED.exec(text)?.index ?? text.length;
  return [text.slice(0, at), text.slice(at)];
}
