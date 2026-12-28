import { createContext, use, useMemo, useState } from "react";
import { createMathPlugin } from "@streamdown/math";
import "katex/dist/katex.min.css";
import { Streamdown, defaultRehypePlugins, defaultRemarkPlugins, type StreamdownProps } from "streamdown";
import type { FileRef } from "../shared/contracts.ts";
import { fileNameOf } from "../shared/files.ts";
import { normalizeBold, normalizeMath } from "../shared/math.ts";
import { contentUrl, versionUrl } from "./api.ts";
import { Demo } from "./Demo.tsx";
import { Diagram, Figure } from "./Figure.tsx";

type Node = { type: string; children?: Node[]; url?: string; alt?: string | null; value?: string };

/** Answers are not trusted: HTML in them is shown as the words it is made of, never as elements. */
function htmlAsText() {
  const visit = (node: Node) => {
    if (node.type === "html") node.type = "text";
    node.children?.forEach(visit);
  };
  return visit;
}

/** Links and pictures that mean a file of the AI lead to that file as it was then; an SVG or a page stays in its place. When there is none, only their words stay. */
const linkFiles = (files: FileRef[]) => () => {
  const visit = (node: Node) => {
    node.children?.forEach(visit);
    if (node.type !== "link" && node.type !== "image") return;
    const name = fileNameOf(node.url ?? "");
    if (name === null) return;
    const file = files.find((known) => known.name === name);
    if (file && node.type === "image" && /\.(?:svg|html?)$/i.test(name)) {
      node.url = location.origin + contentUrl(file);
      return;
    }
    const words: Node[] = node.type === "image" ? [{ type: "text", value: node.alt || name }] : node.children ?? [];
    Object.assign(node, file ? { type: "link", url: location.origin + versionUrl(file), children: words } : { type: "text", value: textOf(words), children: undefined });
  };
  return visit;
};
const textOf = (nodes: Node[]): string => nodes.map((node) => node.value ?? textOf(node.children ?? [])).join("");

const plugins = { math: createMathPlugin({ singleDollarTextMath: true }), renderers: [{ language: "mermaid", component: Diagram }] };
const remarkPlugins = [...Object.values(defaultRemarkPlugins), htmlAsText];
const rehypePlugins = Object.entries(defaultRehypePlugins).flatMap(([name, plugin]) => name === "raw" ? [] : [plugin]);

const Files = createContext<FileRef[]>([]);

/** Only a file of this answer is shown. Any other picture would be fetched from an address the model made up, which tells its owner that the learner is reading. */
function Picture({ src, alt }: { src?: unknown; alt?: string | undefined }) {
  const file = use(Files).find((known) => src === new URL(contentUrl(known), location.origin).href);
  const [failed, setFailed] = useState<string | null>(null);
  if (!file) return <span>（图片：{alt || "无说明"}）</span>;
  if (!/\.svg$/i.test(file.name)) return <Demo file={file} title={alt || file.name} />;
  if (failed !== file.version) return <Figure src={contentUrl(file)} alt={alt || file.name} onError={() => setFailed(file.version)} />;
  return <span>这张图显示不出来。打开文件：<a href={versionUrl(file)} target="_blank" rel="noopener noreferrer">{alt || file.name}</a></span>;
}
const components: StreamdownProps["components"] = { img: ({ src, alt }) => <Picture src={src} alt={alt} /> };

/** The text of an answer. While it is `arriving`, a block at its end may lack its last lines. */
export function Markdown({ text, files, arriving = false }: { text: string; files: FileRef[]; arriving?: boolean }) {
  const remark = useMemo(() => [...remarkPlugins, linkFiles(files)], [files]);
  return (
    <Files value={files}>
      <Streamdown className="prose" plugins={plugins} remarkPlugins={remark} rehypePlugins={rehypePlugins} components={components}
        controls={false} isAnimating={arriving} linkSafety={{ enabled: false }}>
        {normalizeBold(normalizeMath(text))}
      </Streamdown>
    </Files>
  );
}
