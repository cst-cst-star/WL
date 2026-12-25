import type { Block, Citation } from "../../shared/contracts.ts";
import { either, VERBATIM } from "../../shared/math.ts";

const LIST = String.raw`\[\s*b\d+(?:\s*[,，、]\s*b\d+)*\s*\]`;
const TOKENS = either(VERBATIM, new RegExp(`(?<cited> ?${LIST}(?: ?${LIST})*)`));
/** Citations at the end, of which the last may still go on, or be followed by another that belongs to them. */
const LAST_CITATIONS = new RegExp(String.raw` ?(?:${LIST} ?)*(?:\[(?:b[\sb\d,，、]*)?)?$`);
const HALF_CITATION = / ?(?<!\\)\[(?:b[\sb\d,，、]*)?$/;
const OPENING = /(?<!\\)(?:`|\$|\\[[(]|\\$)/;

/**
 * Turns the temporary numbers a model cites into page numbers. A number that was never given to it is removed. Code and
 * formulas stay as they are: `a[b1]` there is an index.
 */
export function resolveCitations(text: string, refs: ReadonlyMap<string, Block>): { text: string; citations: Citation[] } {
  const found = new Map<string, number>();
  let resolved = "";
  let done = 0;
  for (const match of text.matchAll(TOKENS)) {
    resolved += text.slice(done, match.index);
    done = match.index + match[0].length;
    if (match.groups?.cited === undefined) {
      resolved += match[0];
      continue;
    }
    const pages = new Set<number>();
    for (const [ref] of match[0].matchAll(/b\d+/g)) {
      const page = refs.get(ref)?.page;
      if (page === undefined) continue;
      found.set(ref, page);
      pages.add(page);
    }
    if (pages.size) resolved += `（${[...pages].map((page) => `p.${page}`).join("、")}）`;
  }
  return { text: resolved + text.slice(done), citations: [...found].map(([ref, page]) => ({ ref, page })) };
}

/**
 * Splits text that is still arriving into what is settled and an end whose meaning may change: a citation being written,
 * or code or a formula that is not closed yet.
 */
export function splitUnfinished(text: string): [settled: string, open: string] {
  const plain = text.replace(VERBATIM, (closed) => closed.replace(/[^\n]/g, "x"));
  const paragraph = [...plain.matchAll(/\n[ \t]*\n/g)].at(-1)?.index ?? 0;
  const opening = OPENING.exec(plain.slice(paragraph));
  const at = Math.min(LAST_CITATIONS.exec(plain)?.index ?? text.length, opening ? paragraph + opening.index : text.length);
  return [text.slice(0, at), text.slice(at)];
}

/** Text that broke off, without the citation it broke off in. */
export const dropHalfCitation = (text: string): string => text.replace(HALF_CITATION, "");
