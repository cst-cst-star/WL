import { blockText } from "../shared/blocks.ts";
import type { BBox, Block, BlockType, SelectionInput } from "../shared/contracts.ts";

/** What was picked, before its picture has been taken. */
export type Pick = Omit<SelectionInput, "image"> & { needsImage: boolean };

const area = ([x0, y0, x1, y1]: BBox) => Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
const overlap = (a: BBox, b: BBox): BBox => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const WITH_PICTURE: ReadonlySet<BlockType> = new Set<BlockType>(["equation", "table", "figure"]);
const ROUNDING = 1e-9;

export function blocksInside(blocks: Block[], box: BBox): Block[] {
  return blocks.filter(({ bbox }) => area(bbox) > 0 && area(overlap(bbox, box)) >= area(bbox) / 2 - ROUNDING);
}

export function blockAt(blocks: Block[], x: number, y: number): Block | null {
  return blocks
    .filter(({ type, bbox }) => type !== "margin" && x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3])
    .sort((a, b) => area(a.bbox) - area(b.bbox))[0] ?? null;
}

export function pickBlock(block: Block): Pick {
  return { page: block.page, bbox: block.bbox, blockIds: [block.id], text: blockText(block), needsImage: WITH_PICTURE.has(block.type) };
}

export function pickRegion(page: number, bbox: BBox, blocks: Block[]): Pick {
  const inside = blocksInside(blocks, bbox).filter((block) => block.type !== "margin");
  return { page, bbox, blockIds: inside.map((b) => b.id), text: inside.map(blockText).filter(Boolean).join("\n\n"), needsImage: true };
}

/** Words marked in a PDF with embedded text. */
export function pickText(page: number, text: string, bbox: BBox, blocks: Block[]): Pick {
  const touched = blocks.filter((block) => block.type !== "margin" && area(overlap(block.bbox, bbox)) > 0);
  return { page, bbox, blockIds: touched.map((b) => b.id), text: text.trim(), needsImage: false };
}
