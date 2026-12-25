/** Data that crosses a boundary: database rows, HTTP bodies, parser output. Pages are 1-based PDF pages everywhere. */
import { z } from "zod";

const Page = z.number().int().min(1);

export const OutlineItem = z.object({ title: z.string(), level: z.number().int().min(1), page: z.number().int() });
export type OutlineItem = z.infer<typeof OutlineItem>;

export const BookKind = z.enum(["scanned", "text"]);
export type BookKind = z.infer<typeof BookKind>;

export const Book = z.object({
  id: z.string(), title: z.string(), path: z.string(), sha256: z.string(), pageCount: Page, kind: BookKind,
});
export type Book = z.infer<typeof Book>;

export const Section = z.object({
  id: z.string(), bookId: z.string(), title: z.string(), level: z.number().int().min(1), order: z.number().int().min(0),
  startPage: Page, endPage: Page, source: z.enum(["outline", "manual"]),
});
export type Section = z.infer<typeof Section>;

/** A section typed in by the user. `id` is present when an existing one is being edited. */
export const ManualSection = z.object({
  id: z.string().optional(), title: z.string(), startPage: z.number().int(), endPage: z.number().int(),
});
export type ManualSection = z.infer<typeof ManualSection>;

const Unit = z.number().min(0).max(1);
/** Left, top, right, bottom as fractions of the page. */
export const BBox = z.tuple([Unit, Unit, Unit, Unit]);
export type BBox = z.infer<typeof BBox>;

export type PositionedLine = { text: string; bbox: BBox };
