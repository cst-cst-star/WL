import { useEffect, useRef, useState } from "react";
import { noteFile } from "../../shared/notes.ts";
import { messageOf, type Api } from "../api.ts";
import type { Changed } from "./changes.ts";
import { showDifference } from "./editor.ts";

/** What an answer changed in a page, or the page as it was before that. Both only to look at and to copy from. */
export function Difference({ api, change, what, onClose }: { api: Pick<Api, "versionText">; change: Changed; what: "difference" | "before"; onClose: () => void }) {
  const { page, before, after } = change;
  const [texts, setTexts] = useState<{ before: string; after: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const place = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    const read = async (version: string | null) => version === null ? "" : (await api.versionText({ name: noteFile(page), version })).replaceAll("\r\n", "\n");
    Promise.all([read(before), what === "difference" ? read(after) : ""]).then(([old, now]) => { if (current) setTexts({ before: old, after: now }); },
      (error: unknown) => { if (current) setProblem(messageOf(error)); });
    return () => { current = false; };
  }, [api, page, before, after, what]);

  useEffect(() => {
    if (!texts || !place.current || what !== "difference") return;
    const view = showDifference(place.current, texts.before, texts.after);
    return () => view.destroy();
  }, [texts, what]);

  const title = what === "difference" ? `${page} 的改动` : `${page} 改之前的内容`;
  return (
    <section className="note" aria-label={title}>
      <div className="note-bar"><h3>{title}</h3><button type="button" onClick={onClose}>关闭</button></div>
      {problem ? <p role="alert" className="problem">{problem}</p> : !texts && <p className="hint">正在读取</p>}
      {what === "difference" ? <div className="note-text" ref={place} /> : texts && <pre className="note-before">{texts.before}</pre>}
    </section>
  );
}
