import { useState, type FormEvent } from "react";
import type { Book, ManualSection, Section } from "../shared/contracts.ts";
import { messageOf } from "./api.ts";

type Props = {
  book: Book; sections: Section[]; openId: string | null;
  /** The page being read, offered as the start of a new section. */
  page: number;
  onOpen: (section: Section) => void;
  /** Takes the user's whole own list and the one it was made from; rejects with the reason when it is refused. */
  onSave: (base: ManualSection[], sections: ManualSection[]) => Promise<void>;
};
type Draft = { id?: string; title: string; startPage: string; endPage: string };

export function Contents({ book, sections, openId, page, onOpen, onSave }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const own: ManualSection[] = sections.filter((s) => s.source === "manual").map(({ id, title, startPage, endPage }) => ({ id, title, startPage, endPage }));

  const save = async (list: ManualSection[]) => {
    setProblem(null);
    try {
      await onSave(own, list);
      setDraft(null);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const { id, title } = draft;
    const edited = { title, startPage: Number(draft.startPage), endPage: Number(draft.endPage) };
    void save(id === undefined ? [...own, edited] : own.map((s) => s.id === id ? { id, ...edited } : s));
  };
  const set = (change: Partial<Draft>) => setDraft((old) => old && { ...old, ...change });

  return (
    <nav className="contents" aria-label="目录">
      {!sections.length && <p>这本书没有书签目录。翻到一节的开头，再点“添加一节”。</p>}
      <ul>
        {sections.map((section) => (
          <li key={section.id} style={{ paddingInlineStart: `${(section.level - 1) * 1.1}em` }}>
            <button type="button" className="entry" aria-current={section.id === openId || undefined} onClick={() => onOpen(section)}>
              <span>{section.title}</span> <span className="pages-of">{section.startPage}–{section.endPage}</span>
            </button>
            {section.source === "manual" && (
              <button type="button" className="quiet" aria-label={`修改 ${section.title}`}
                onClick={() => setDraft({ id: section.id, title: section.title, startPage: String(section.startPage), endPage: String(section.endPage) })}>修改</button>
            )}
          </li>
        ))}
      </ul>
      {draft ? (
        <form className="section-form" onSubmit={submit}>
          <label>标题<input value={draft.title} autoFocus onChange={(event) => set({ title: event.target.value })} /></label>
          <label>起始页<input inputMode="numeric" value={draft.startPage} onChange={(event) => set({ startPage: event.target.value })} /></label>
          <label>结束页<input inputMode="numeric" value={draft.endPage} onChange={(event) => set({ endPage: event.target.value })} /></label>
          <p className="hint">填左侧页码框里显示的页码，不是书上印的页码。</p>
          <div className="row">
            <button type="submit" className="primary">保存</button>
            <button type="button" onClick={() => { setDraft(null); setProblem(null); }}>取消</button>
            {draft.id !== undefined && <button type="button" className="danger" onClick={() => void save(own.filter((s) => s.id !== draft.id))}>删除这一节</button>}
          </div>
          {problem && <p role="alert" className="problem">{problem}</p>}
        </form>
      ) : (
        <button type="button" onClick={() => setDraft({ title: "", startPage: String(page), endPage: String(Math.min(book.pageCount, page + 10)) })}>添加一节</button>
      )}
    </nav>
  );
}
