import { z } from "zod";
import type { BBox, BlockType, ParsedBlock } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";

/** MinerU nests content to any depth: a string at the leaves, lists of typed nodes above them. */
type Node = { type: string; content?: string | Node[] | undefined };
const Node: z.ZodType<Node> = z.lazy(() => z.object({ type: z.string(), content: z.union([z.string(), z.array(Node)]).optional() }));

const Middle = z.object({
  schema: z.literal("docvortex.middle"),
  schema_version: z.string().regex(/^2\./),
  pages: z.array(z.object({
    page_idx: z.number().int().min(0),
    blocks: z.array(z.object({
      type: z.string(), index: z.number(), bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
      content: z.union([z.string(), z.array(Node)]).optional(),
    })),
  })),
});

const TYPES: Record<string, BlockType> = {
  doc_title: "title", paragraph_title: "title", title: "title",
  equation: "equation", equation_interline: "equation",
  table: "table", image: "figure", chart: "figure",
  header: "margin", footer: "margin", page_number: "margin", aside_text: "margin",
};

/** `requested` is the 1-based page range MinerU was asked for. */
export function convertMineru(raw: unknown, requested: { first: number; last: number }): ParsedBlock[] {
  const parsed = Middle.safeParse(raw);
  if (!parsed.success) {
    throw new WlError("data", "mineru_schema", "看不懂 MinerU 的输出，可能是版本不对。WL 支持 4.4.6 版。", { cause: parsed.error });
  }
  const offset = pageOffset(parsed.data.pages.map((page) => page.page_idx), requested);
  return parsed.data.pages
    .toSorted((a, b) => a.page_idx - b.page_idx)
    .flatMap((page) => page.blocks
      .toSorted((a, b) => a.index - b.index)
      .map((block) => {
        const type = TYPES[block.type] ?? "text";
        return { type, bbox: clamp(block.bbox), text: (type === "figure" ? captionOf(block) : render(block)).trim() };
      })
      .filter((block) => block.text || block.type === "figure")
      .map((block, order): ParsedBlock => ({ ...block, page: page.page_idx + offset, order, parser: "mineru" })));
}

/**
 * MinerU's documentation does not say whether page_idx counts from the start of the book or of the range.
 * The set of pages tells: it must be exactly the requested range under one of the two readings.
 */
function pageOffset(indexes: number[], { first, last }: { first: number; last: number }): number {
  const sorted = indexes.toSorted((a, b) => a - b);
  const startsAt = (start: number) => sorted.length === last - first + 1 && sorted.every((index, i) => index === start + i);
  if (startsAt(first - 1)) return 1;
  if (startsAt(0)) return first;
  throw new WlError("data", "mineru_pages", `MinerU 返回的页和要求的第 ${first}–${last} 页对不上。`);
}

const clamp = (box: BBox): BBox => box.map((value) => Math.min(1, Math.max(0, value))) as BBox;

function render(node: Node): string {
  if (typeof node.content === "string") {
    if (node.type === "equation_inline") return `$${node.content.trim()}$`;
    return node.type === "table_body" ? tableToMarkdown(node.content) : node.content;
  }
  const children = node.content ?? [];
  const inline = children.every((child) => child.type === "text" || child.type === "equation_inline");
  return children.map(render).filter((text) => inline || text.trim()).join(inline ? "" : "\n\n");
}

/** Only what is printed beside a figure: words MinerU reads out of the drawing lose their arrangement. */
function captionOf(figure: Node): string {
  const parts = Array.isArray(figure.content) ? figure.content : [];
  return parts.filter((part) => /caption|footnote/.test(part.type)).map(render).filter((text) => text.trim()).join("\n\n");
}

/** Merged cells keep their text in the first position and leave the others empty, so columns stay aligned. */
export function tableToMarkdown(html: string): string {
  const rows: string[][] = [];
  const cellsOf = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) => [...row[1]!.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)]);
  cellsOf.forEach((cells, y) => {
    const row = (rows[y] ??= []);
    let x = 0;
    for (const [, attributes = "", content = ""] of cells) {
      while (row[x] !== undefined) x++;
      const width = span(attributes, "colspan");
      const height = Math.min(span(attributes, "rowspan"), cellsOf.length - y);
      for (let dy = 0; dy < height; dy++) {
        for (let dx = 0; dx < width; dx++) (rows[y + dy] ??= [])[x + dx] = dx || dy ? "" : plain(content);
      }
      x += width;
    }
  });
  if (!rows.length) return plain(html);
  const columns = Math.max(...rows.map((row) => row.length));
  const lines = rows.map((row) => `| ${Array.from({ length: columns }, (_, i) => (row[i] ?? "").replaceAll("|", "\\|")).join(" | ")} |`);
  return [lines[0], `|${" --- |".repeat(columns)}`, ...lines.slice(1)].join("\n");
}

const MAX_SPAN = 100;   // a misread span must not create a huge table
const span = (attributes: string, name: string) =>
  Math.min(MAX_SPAN, Math.max(1, Number(new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, "i").exec(attributes)?.[1] ?? 1)));

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", amp: "&" };

function plain(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (whole, hex?: string, decimal?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? whole;
      const code = hex ? parseInt(hex, 16) : Number(decimal);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}
