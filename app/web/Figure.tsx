import { useEffect, useState } from "react";
import type { CustomRendererProps } from "streamdown";
import { drawDiagram } from "./diagram.ts";

/** A picture as wide as the text at most. A click shows it in full size, and another one brings it back. */
export function Figure({ src, alt, onError }: { src: string; alt: string; onError?: () => void }) {
  const [full, setFull] = useState(false);
  return (
    <button type="button" className="figure" aria-pressed={full} title={full ? "点一下缩回" : "点一下放大"} onClick={() => setFull(!full)}>
      <img src={src} alt={alt} onError={onError} />
    </button>
  );
}

/** A diagram described in words. The words are shown until it is drawn, and stay when it cannot be. */
export function Diagram({ code, isIncomplete }: CustomRendererProps) {
  const [drawn, setDrawn] = useState<{ code: string; src: string | null } | null>(null);
  useEffect(() => {
    if (isIncomplete) return;
    let wanted = true;
    drawDiagram(code).then((src) => { if (wanted) setDrawn({ code, src }); }, () => { if (wanted) setDrawn({ code, src: null }); });
    return () => { wanted = false; };
  }, [code, isIncomplete]);

  const result = !isIncomplete && drawn?.code === code ? drawn : null;
  const failed = () => setDrawn({ code, src: null });
  if (result?.src) return <Figure src={result.src} alt="图解" onError={failed} />;
  return (
    <div>
      {result && <p className="hint">这张图画不出来，下面是它的原文。</p>}
      <pre className="diagram-text"><code>{code}</code></pre>
    </div>
  );
}
