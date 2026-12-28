/** What "记到笔记" writes: ordinary Markdown that reads the same in any notes app. */

export type Source = { kind: "book"; title: string; page: number } | { kind: "answer" | "side"; section: string; date: string } | { kind: "note"; page: string };

const MAX_PAGE_NAME = 80;
/** Windows keeps these for devices, also with something behind a dot. */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;

export function passageOf(text: string, source: Source): string {
  const lines = text.trim().split(/\r\n?|\n/);
  if (/[|>]\s*$/.test(lines.at(-1) ?? "")) lines.push("");   // the next line would become a part of a table
  return [...lines, `（${originOf(source)}）`].map((line) => line.trim() ? `> ${line}` : ">").join("\n");
}

function originOf(source: Source): string {
  switch (source.kind) {
    case "book": return `《${source.title}》第 ${source.page} 页`;
    case "answer": return `AI 回答，${source.section}，${source.date}`;
    case "side": return `AI 侧问，${source.section}，${source.date}`;
    case "note": return `笔记：${source.page}`;
  }
}

/** The page for a section that has none yet. "/" would make a folder, and the others are no names on Windows. */
export function pageNameFor(section: string): string {
  // eslint-disable-next-line no-control-regex -- a title taken from a PDF can hold them
  const name = [...section.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "-").trim()].slice(0, MAX_PAGE_NAME).join("").replace(/[. ]+$/, "") || "笔记";
  return DEVICE.test(name) ? `笔记 ${name}` : name;
}

/** The day in the learner's own time, as 2026-12-28. */
export function today(now = new Date()): string {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}
