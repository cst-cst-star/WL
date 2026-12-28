import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { FileRef } from "../shared/contracts.ts";
import { checkFile, contentUrl, messageOf, versionUrl } from "./api.ts";

/** One go at running a page. It counts only for the version it was made for. */
type Attempt = { version: string; state: "checking" | "running" } | { version: string; state: "failed"; problem: string };

/**
 * A page of the AI in the place where the answer speaks of it. It is not trusted: only the learner starts it, and its frame keeps it
 * away from WL and from the network. The frame never moves in the document, because that would load the page again.
 */
export function Demo({ file, title }: { file: FileRef; title: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [latest, setLatest] = useState<Attempt | null>(null);
  const [full, setFull] = useState(false);
  const [cannotFill, setCannotFill] = useState(false);
  // Forgotten for good, so that it does not come back to life when the AI restores the old version.
  if (latest && latest.version !== file.version) setLatest(null);
  const attempt = latest?.version === file.version ? latest : null;
  const running = attempt?.state === "running";

  useEffect(() => {
    const changed = () => setFull(document.fullscreenElement !== null && document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  useEffect(() => { if (full && !running) shrink(); }, [full, running]);

  const run = () => {
    const mine: Attempt = { version: file.version, state: "checking" };
    const end = (result: Attempt) => setLatest((now) => now === mine ? result : now);
    setLatest(mine);
    setCannotFill(false);
    checkFile(file).then(() => end({ ...mine, state: "running" }), (error: unknown) => end({ ...mine, state: "failed", problem: messageOf(error) }));
  };
  const fill = async () => {
    try {
      await box.current?.requestFullscreen();
      setCannotFill(false);
    } catch {
      setCannotFill(true);
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !full) return;
    event.stopPropagation();   // it would also close the side question around this
    shrink();
  };

  // Only spans: Markdown puts pictures into paragraphs, which cannot hold blocks.
  return (
    <span className="demo" ref={box} onKeyDown={onKey}>
      <span className="demo-bar">
        <span className="demo-title">{title}</span>
        {running && <button type="button" onClick={() => full ? shrink() : void fill()}>{full ? "缩回" : "放大"}</button>}
        {running && <button type="button" onClick={() => setLatest(null)}>停止</button>}
        <a href={versionUrl(file)} target="_blank" rel="noopener noreferrer">在新标签页打开</a>
      </span>
      {running && cannotFill && <span role="alert" className="problem">这个浏览器放大不了，请在新标签页打开。</span>}
      {running ? <iframe className="demo-page" sandbox="allow-scripts" src={contentUrl(file)} title={title} /> : (
        <span className="demo-page">
          {attempt?.state === "failed" && <span role="alert" className="problem">这个演示打不开：{attempt.problem}</span>}
          <button type="button" className="primary" disabled={attempt?.state === "checking"} onClick={run}>
            {attempt?.state === "checking" ? "正在打开" : attempt ? "重试" : "运行"}
          </button>
        </span>
      )}
    </span>
  );
}

/** The browser may have left the full screen by itself already, which is as good. */
function shrink(): void {
  document.exitFullscreen().catch(() => undefined);
}
