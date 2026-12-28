import { useCallback, useEffect, useRef, useState } from "react";
import type { Section, Thread } from "../shared/contracts.ts";
import { aboveOf, sidesOf } from "../shared/question-tree.ts";
import { messageOf, type Api, type Attached } from "./api.ts";
import { Composer, Talk, useThread, type SideLinks } from "./Conversation.tsx";
import type { Drafts } from "./drafts.ts";
import { Questions } from "./Questions.tsx";
import { QuoteCard, SelectionCard } from "./SelectionCard.tsx";
import { SideChat } from "./SideChat.tsx";
import { useQuestions } from "./use-questions.ts";

/** Puts words into the notes: from a page of the book, or from an answer in the main conversation or a side question. Tells whether they got there. */
export type Record = (text: string, from: { page: number } | "main" | "side") => Promise<boolean>;
/** `page` is the one in view on the left, `note` the one beside the conversation. `questions`: whether the tree is shown. */
type Props = {
  api: Api; section: Section; page: number; note: string | null; attached: Attached | null; onAttach: (attached: Attached | null) => void; onPage: (page: number) => void; onRecord: Record;
  drafts: Drafts; questions: boolean; onQuestions: (shown: boolean) => void;
};

/** The conversations of one section. */
export function Chat(props: Props) {
  const { api, section } = props;
  const [main, setMain] = useState<Thread | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => api.threads(section.id).then((found) => { setMain(found.main); setProblem(null); }, (error: unknown) => setProblem(messageOf(error))), [api, section.id]);
  useEffect(() => { void load(); }, [load]);

  if (main) return <OpenChat {...props} main={main} />;
  return <div className="study-body">{problem
    ? <p role="alert" className="problem">{problem} <button type="button" onClick={() => void load()}>重新读取</button></p>
    : <p className="hint">正在读取对话</p>}</div>;
}

function OpenChat({ api, section, page, note, attached, onAttach, onPage, onRecord, drafts, questions, onQuestions, main }: Props & { main: Thread }) {
  const { messages, trouble, streaming } = useThread(api, main.id);
  const [side, setSide] = useState<Thread | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useState<{ messageId: string } | null>(null);
  const { rows, problem: rowsProblem, refresh } = useQuestions(api, section.id, questions || side !== null);
  const box = useRef<HTMLTextAreaElement>(null);
  const wanted = useRef(0);   // counts what the learner chose to see: only the last choice is shown
  const seen = useRef<string | null>(null);   // the side question in the window
  // Side questions of which nothing could be sent. The tree shows none without a question, so once put away their words would be out of reach.
  const unasked = useRef(new Set<string>());
  const selection = attached && "selection" in attached ? attached.selection : null;

  const record: Record = async (text, from) => {
    const done = await onRecord(text, from);
    if (done) onAttach(null);
    return done;
  };
  const putAway = useCallback(() => {
    const id = seen.current;
    seen.current = null;
    if (id === null || !unasked.current.has(id)) return;
    const { text } = drafts.get(id);
    drafts.change(id, { text: "", problem: null });
    if (text) drafts.putBack(main.id, text);
  }, [drafts, main.id]);
  useEffect(() => () => {   // another section, or the book is closed
    wanted.current += 1;
    putAway();
  }, [putAway]);
  /** Whatever is put away goes on by itself: only "停止" stops an answer. */
  const view = (next: Thread | null) => {
    if (seen.current !== next?.id) putAway();
    seen.current = next?.id ?? null;
    setProblem(null);
    setSide(next);
  };
  const close = () => {
    wanted.current += 1;
    view(null);
  };
  const openSide = async (threadId: string) => {
    const mine = ++wanted.current;
    try {
      const thread = await api.thread(threadId);
      if (mine === wanted.current) view(thread);
    } catch (error) {
      if (mine === wanted.current) setProblem(messageOf(error));
    }
  };
  const showMain = (messageId: string) => {
    close();
    onQuestions(false);
    setShown({ messageId });
  };
  const askMain = async (text: string) => {
    await api.ask(main.id, text, attached, page, note);
    void refresh();
    onAttach(null);
  };
  const askAgain = async (thread: Thread, text: string, about: Attached | null) => {
    try {
      await api.ask(thread.id, text, about, page, note);
    } catch (error) {
      if (!unasked.current.has(thread.id) || seen.current === thread.id) throw error;
      drafts.putBack(main.id, text);
      drafts.change(main.id, { problem: messageOf(error) });
      return;
    }
    unasked.current.delete(thread.id);
    void refresh();
  };
  const askAside = async (text: string, about: Attached | null) => {
    const mine = ++wanted.current;
    const thread = await api.openSide(section.id, about);
    if (about === attached) onAttach(null);
    try {
      await api.ask(thread.id, text, null, page, note);
    } catch (error) {
      if (mine !== wanted.current) throw error;   // the words go back to the box they were typed in
      unasked.current.add(thread.id);
      drafts.change(thread.id, { text, problem: messageOf(error) });   // sending again must not open a second one
      view(thread);
      return;
    }
    void refresh();
    if (mine === wanted.current) view(thread);
  };

  const all = rows ?? [];
  const sides: SideLinks = { of: (answerId) => sidesOf(all, answerId), open: (threadId) => void openSide(threadId) };
  const above = side?.origin && "quote" in side.origin
    ? aboveOf(all, { from: side.origin.messageId, order: all.find(({ threadId }) => threadId === side.id)?.order ?? Infinity }) ?? null : null;
  // Where a question goes and what it is about are chosen apart. With nothing picked it has to be typed.
  const actions = [
    { name: "侧问", fallback: attached ? "解释一下选中的内容" : undefined, run: (text: string) => askAside(text, attached) },
    { name: "问主对话", fallback: attached ? "讲解选中的内容" : undefined, blocked: streaming, run: askMain },
  ];

  return (
    <div className="chat">
      {trouble && <p role="alert" className="problem banner">{trouble}</p>}
      {problem && <p role="alert" className="problem banner">{problem}</p>}
      {questions && <Questions title={section.title} rows={rows} problem={rowsProblem} onRetry={() => void refresh()} open={side?.id ?? null} onMain={showMain} onSide={sides.open} />}
      <div className="talk-place">
        <Talk api={api} messages={messages ?? []} sides={sides} covered={side !== null} show={shown} onPage={onPage} onQuote={(messageId, quote) => onAttach({ messageId, quote })}>
          {messages?.length === 0 && <p className="hint">直接提问就行，AI 会自己翻书、上网查。想固定讲法或要看的页，写在右上角的“设定”里。选中教材或回答里的一段，可以针对它问。不想打断主对话，就点“侧问”。</p>}
        </Talk>
        {side && <SideChat key={side.id} api={api} thread={side} drafts={drafts} sides={sides} above={above} onPage={onPage} onRecord={onRecord}
          onAsk={(text, about) => askAgain(side, text, about)} onAskAside={askAside} onClose={() => { close(); box.current?.focus(); }} />}
      </div>
      <Composer label="你的问题" placeholder="想问什么就问什么，按 Enter 问主对话" streaming={streaming} onStop={() => api.stop(main.id)}
        drafts={drafts} threadId={main.id} actions={actions} box={box}>
        {selection && <SelectionCard selection={selection} onClear={() => onAttach(null)} onRecord={() => void record(selection.text, { page: selection.page })} />}
        {attached && "quote" in attached && <QuoteCard quote={attached.quote} onClear={() => onAttach(null)} onRecord={() => void record(attached.quote, "main")} />}
      </Composer>
    </div>
  );
}
