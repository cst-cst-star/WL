import type { Mermaid } from "mermaid";

let loading: Promise<Mermaid> | null = null;
let drawn = 0;

/** Mermaid is large, so it is fetched when the first diagram comes. A fetch that failed is tried again by the next one. */
function load(): Promise<Mermaid> {
  loading ??= import("mermaid").then(({ default: mermaid }) => {
    // The text of a diagram cannot change these, except the theme.
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: "neutral" });
    return mermaid;
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** The address of a picture of the diagram that `code` describes. Rejects when it cannot be drawn. */
export async function drawDiagram(code: string): Promise<string> {
  const mermaid = await load();
  const { svg } = await mermaid.render(`diagram-${drawn += 1}`, code);
  return pictureOf(svg);
}

/** A drawing as the address of a picture, in which scripts do not run and nothing is loaded. */
export function pictureOf(svg: string): string {
  // Read as HTML, which forgives what a picture may not have, such as a prefix that is not declared.
  const drawing = new DOMParser().parseFromString(svg, "text/html").querySelector("svg");
  const [width, height] = drawing?.getAttribute("viewBox")?.trim().split(/[\s,]+/).slice(2) ?? [];
  if (!drawing || !width || !height) throw new Error("The drawing has no size");
  drawing.setAttribute("width", width);   // "100%" means nothing in a picture, which would come out tiny
  drawing.setAttribute("height", height);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(drawing))}`;
}
