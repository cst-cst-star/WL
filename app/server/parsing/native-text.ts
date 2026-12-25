import type { BBox, ParsedBlock, PositionedLine } from "../../shared/contracts.ts";

/** Groups a page's embedded text lines into paragraphs by their position. */
export function blocksFromLines(lines: PositionedLine[], page: number): ParsedBlock[] {
  const paragraphs: { text: string; bbox: BBox }[] = [];
  let previous: PositionedLine | null = null;
  for (const line of lines) {
    const paragraph = paragraphs.at(-1);
    if (previous && paragraph && sameParagraph(previous.bbox, line.bbox)) {
      paragraph.text = join(paragraph.text, line.text);
      paragraph.bbox = union(paragraph.bbox, line.bbox);
    } else {
      paragraphs.push({ text: line.text, bbox: line.bbox });
    }
    previous = line;
  }
  return paragraphs.map((paragraph, order) => ({
    ...paragraph, page, order, type: isPageNumber(paragraph) ? "margin" : "text", parser: "pdf-text",
  }));
}

function sameParagraph(a: BBox, b: BBox): boolean {
  const [heightA, heightB] = [a[3] - a[1], b[3] - b[1]];
  const pitch = b[1] - a[1];
  const overlaps = Math.min(a[2], b[2]) > Math.max(a[0], b[0]);
  return overlaps && pitch > 0 && pitch <= 1.5 * Math.max(heightA, heightB) && Math.max(heightA, heightB) < 1.3 * Math.min(heightA, heightB);
}

const CJK = "[\\p{Script=Han}\\u3000-\\u303f\\uff00-\\uffef]";
const CJK_JOINT = new RegExp(`${CJK}\\n${CJK}`, "u");

function join(before: string, after: string): string {
  return CJK_JOINT.test(`${before.slice(-1)}\n${after.slice(0, 1)}`) ? before + after : `${before} ${after}`;
}

const union = (a: BBox, b: BBox): BBox => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

const isPageNumber = ({ text, bbox }: { text: string; bbox: BBox }) => /^\d+$/.test(text) && (bbox[1] > 0.9 || bbox[3] < 0.08);
