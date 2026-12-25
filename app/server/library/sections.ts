import type { ManualSection, OutlineItem, Section } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";

type NewSection = Omit<Section, "id" | "bookId">;

/** A section's last page is the page the next one starts on, because sections often start in the middle of a page. */
export function sectionsFromOutline(items: OutlineItem[], pageCount: number): NewSection[] {
  const sorted = items
    .filter((item) => item.page >= 1 && item.page <= pageCount)
    .sort((a, b) => a.page - b.page);   // stable, so a chapter stays before its first section
  return sorted.map((item, order) => {
    const next = sorted.slice(order + 1).find((other) => other.level <= item.level);
    return {
      title: item.title.trim() || "未命名", level: item.level, order,
      startPage: item.page, endPage: next?.page ?? pageCount, source: "outline",
    };
  });
}

export function checkManualSections(items: ManualSection[], pageCount: number): (NewSection & { id: string | undefined })[] {
  return items
    .map((item) => {
      const title = item.title.trim();
      if (!title) throw new WlError("data", "bad_section", "每一节都要有标题。");
      if (item.startPage < 1 || item.endPage > pageCount || item.startPage > item.endPage) {
        throw new WlError("data", "bad_section", `“${title}”的页码不对：应在 1 到 ${pageCount} 之间，且起始页不大于结束页。`);
      }
      return { ...item, title };
    })
    .sort((a, b) => a.startPage - b.startPage)
    .map((item, order) => ({
      id: item.id, title: item.title, level: 1, order, startPage: item.startPage, endPage: item.endPage, source: "manual",
    }));
}
