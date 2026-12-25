/** Models write formulas and bold text in ways that neither the page nor Obsidian reads. These functions bring them into one form. */

const FENCE = /(?:^|(?<=\n))[ \t]*(?<fence>`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t]*\k<fence>[ \t]*(?=\n|$)|$)|$)/;
// Like Markdown, only within one paragraph: a stray mark must not pair up with one further down.
const CODE = /(?<!`)(?<ticks>`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\k<ticks>(?!`)/;
const DISPLAY = /(?<lead>[ \t]*)(?<!\\)(?:\\\[(?<display>[\s\S]+?)(?<!\\)\\\]|\$\$(?<dollars>[\s\S]+?)(?<!\\)\$\$)[ \t]*/;
const INLINE = /(?<!\\)\\\((?<inline>[\s\S]+?)(?<!\\)\\\)/;
export const either = (...patterns: RegExp[]) => new RegExp(patterns.map((pattern) => pattern.source).join("|"), "g");

const MATH = either(FENCE, CODE, DISPLAY, INLINE);
const FORMULA = either(FENCE, CODE, /\$\$(?<display>[\s\S]+?)\$\$/, /(?<![\\$])\$(?<inline>[^$\n]+?)(?<!\\)\$/);
const BOLD = either(FENCE, CODE, /\*\*(?<open>[“‘（《【]*)(?<words>[^*\n]+?)(?<close>[：，。；、！？”’）》】]*)\*\*/);

/** Code and formulas in any notation: text whose characters mean themselves. A fence that is still open reaches to the end. */
export const VERBATIM = either(FENCE, CODE, /(?<!\\)\\\[(?:(?!\n[ \t]*\n)[\s\S])+?(?<!\\)\\\]/, /(?<!\\)\\\((?:(?!\n[ \t]*\n)[\s\S])+?(?<!\\)\\\)/,
  /(?<!\\)\$\$(?:(?!\n[ \t]*\n)[\s\S])+?\$\$/, /(?<![\\$])\$[^$\n]+?(?<!\\)\$/);

type Groups = Record<string, string | undefined>;

/** Replaces every match of a pattern above, except code, which stays as it is. */
function replace(markdown: string, pattern: RegExp, change: (groups: Groups, start: number, end: number) => string): string {
  let result = "";
  let done = 0;
  for (const match of markdown.matchAll(pattern)) {
    const groups: Groups = match.groups ?? {};
    const end = match.index + match[0].length;
    const code = groups.fence !== undefined || groups.ticks !== undefined;
    result += markdown.slice(done, match.index) + (code ? match[0] : change(groups, match.index, end));
    done = end;
  }
  return result + markdown.slice(done);
}

/** Writes `\[…\]` and `\(…\)` as `$$…$$` and `$…$`, and gives a displayed formula lines of its own. Unfinished ones stay. */
export function normalizeMath(markdown: string): string {
  return replace(markdown, MATH, ({ lead = "", display, dollars, inline }, start, end) => {
    if (inline !== undefined) return `$${inline.trim()}$`;
    const before = markdown.slice(markdown.lastIndexOf("\n", start - 1) + 1, start) + lead;
    const alone = !before.trim();
    // On a new line the formula must still belong to the list item it stands in.
    const indent = " ".repeat(/^\s*(?:(?:[-*+]|\d+[.)])\s+)?/.exec(before)?.[0].length ?? 0);
    const lines = (display ?? dollars ?? "").trim().split("\n").map((line) => indent + line.trim());
    const goesOn = end < markdown.length && markdown[end] !== "\n";
    return `${alone ? lead : `\n${indent}`}$$\n${lines.join("\n")}\n${indent}$$${goesOn ? `\n${indent}` : ""}`;
  });
}

/** `**结论：**间接` is not bold in Markdown, because the mark touches punctuation on one side only. Moves the punctuation out. */
export const normalizeBold = (markdown: string): string =>
  replace(markdown, BOLD, ({ open = "", words = "", close = "" }) => `${open}**${words}**${close}`);

/** The LaTeX of every formula, in order. */
export function extractFormulas(markdown: string): string[] {
  return [...normalizeMath(markdown).matchAll(FORMULA)].flatMap(({ groups }) => {
    const latex = groups?.display ?? groups?.inline;
    return latex === undefined ? [] : [latex.trim()];
  });
}
