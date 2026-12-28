import type { ReactNode } from "react";
import type { FileRef, Step, Usage, WebSource } from "../shared/contracts.ts";
import { versionUrl } from "./api.ts";

/** What the AI did for one answer, in order. */
export function Steps({ steps, files, onPage }: { steps: Step[]; files: FileRef[]; onPage: (page: number) => void }) {
  const others = steps.filter((step) => step.kind !== "write" || !step.change);   // changed notes are listed with what can be done about them
  if (!others.length) return null;
  return (
    <ul className="steps" aria-label="AI 做了什么">
      {others.map((step, i) => <li key={i}>{describe(step, files, onPage)}{step.failed && "（没成功）"}</li>)}
    </ul>
  );
}

function describe(step: Step, files: FileRef[], onPage: (page: number) => void): ReactNode {
  switch (step.kind) {
    case "contents": return "看了目录";
    case "pages": {
      const { from, to } = step;
      return <>翻了<button type="button" className="quiet" onClick={() => onPage(from)}>第 {from === to ? from : `${from}–${to}`} 页</button></>;
    }
    case "book": return `在书里找“${step.words}”`;
    case "web": return step.query ? `搜了网页：${step.query}` : step.url ? `打开了网页 ${hostOf(step.url)}` : "搜了网页";
    case "history": return step.words ? `在学习记录里找“${step.words}”` : "查了学习记录";
    case "files": return "看了工作区";
    case "read": return `读了文件 ${step.name}`;
    case "write": {
      const file = files.find(({ name }) => name === step.name);
      return <>写了文件 {file ? <a href={versionUrl(file)} target="_blank" rel="noopener noreferrer">{file.name}</a> : step.name}</>;
    }
  }
}

const hostOf = (url: string) => URL.canParse(url) ? new URL(url).host : url;

/** Where an answer comes from on the web, and what it cost. */
export function Origins({ sources, usage }: { sources: WebSource[]; usage: Usage | null }) {
  if (!sources.length && !usage) return null;
  return (
    <div className="sources">
      {sources.length > 0 && <ul aria-label="网页来源">{sources.map(({ url, title }) => <li key={url}><a href={url} target="_blank" rel="noopener noreferrer">{title}</a></li>)}</ul>}
      {usage && <p>{tokens(usage)}</p>}
    </div>
  );
}

function tokens({ input, cached, output }: Usage): string {
  const all = input + cached + output;
  return all < 10_000 ? `约 ${(Math.round(all / 100) * 100 || all).toLocaleString("en-US")} token` : `约 ${(all / 10_000).toFixed(1).replace(".0", "")} 万 token`;
}
