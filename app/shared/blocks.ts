import type { Block } from "./contracts.ts";

/** A block's text as Markdown: formulas are stored as bare LaTeX. */
export function blockText(block: Block): string {
  return block.type === "equation" ? `$$\n${block.text}\n$$` : block.text;
}
