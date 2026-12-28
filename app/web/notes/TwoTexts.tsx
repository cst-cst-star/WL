import { useEffect, useRef } from "react";
import { splitFormat, type TextFormat } from "../../shared/text-format.ts";
import { showDifference } from "./editor.ts";

/** A page and its file in the notes folder, when they are not the same. `again`: one of them has changed since the learner last looked. */
export function TwoTexts({ path, here, there, again, busy, onChoose, onCancel }: {
  path: string; here: string; there: string; again: boolean; busy: boolean; onChoose: (which: "here" | "there") => void; onCancel: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!place.current) return;
    const view = showDifference(place.current, splitFormat(there).body, splitFormat(here).body);
    return () => view.destroy();
  }, [here, there]);
  const [old, now] = [splitFormat(there), splitFormat(here)];
  return (
    <section className="note" aria-label="两边不一样">
      <div className="folder-form">
        <p>{again ? "刚才又变了，下面是最新的两份。" : `笔记文件夹里的 ${path} 和这一页不一样。`}{old.body === now.body ? `文字相同，只是文件的写法不同。那边：${written(old.format)}。WL：${written(now.format)}。` : "红色的只在那边，绿色的只在 WL。"}没选的那份 WL 会留底。</p>
        <div className="row">
          <button type="button" disabled={busy} onClick={() => onChoose("here")}>用 WL 的覆盖</button>
          <button type="button" disabled={busy} onClick={() => onChoose("there")}>用那边的替换</button>
          <button type="button" onClick={onCancel}>取消</button>
        </div>
      </div>
      <div className="note-text" ref={place} />
    </section>
  );
}

const ENDS: Record<TextFormat["eol"], string> = { "\n": "LF", "\r\n": "CRLF", mixed: "混用" };
const written = ({ bom, eol }: TextFormat) => `换行 ${ENDS[eol]}，开头${bom ? "有" : "没有"} BOM`;
