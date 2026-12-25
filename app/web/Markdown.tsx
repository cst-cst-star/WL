import { createMathPlugin } from "@streamdown/math";
import "katex/dist/katex.min.css";
import { Streamdown, defaultRehypePlugins, defaultRemarkPlugins, type StreamdownProps } from "streamdown";
import { normalizeBold, normalizeMath } from "../shared/math.ts";

type Node = { type: string; children?: Node[] };

/** Answers are not trusted: HTML in them is shown as the words it is made of, never as elements. */
function htmlAsText() {
  const visit = (node: Node) => {
    if (node.type === "html") node.type = "text";
    node.children?.forEach(visit);
  };
  return visit;
}

const plugins = { math: createMathPlugin({ singleDollarTextMath: true }) };
const remarkPlugins = [...Object.values(defaultRemarkPlugins), htmlAsText];
const rehypePlugins = Object.entries(defaultRehypePlugins).flatMap(([name, plugin]) => name === "raw" ? [] : [plugin]);
/** A picture would be fetched from an address the model made up, which tells its owner that the learner is reading. */
const components: StreamdownProps["components"] = { img: ({ alt }) => <span>（图片：{alt || "无说明"}）</span> };

/** The text of an answer, complete or still arriving. */
export function Markdown({ text }: { text: string }) {
  return (
    <Streamdown className="prose" plugins={plugins} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}
      controls={false} linkSafety={{ enabled: false }}>
      {normalizeBold(normalizeMath(text))}
    </Streamdown>
  );
}
