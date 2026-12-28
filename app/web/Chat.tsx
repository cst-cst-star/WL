import { useCallback, useEffect, useRef, useState } from "react";
import type { Section, Thread } from "../shared/contracts.ts";
import { messageOf, type Api, type Attached } from "./api.ts";
import { Composer, Talk, useThread, type Draft } from "./Conversation.tsx";
import { QuoteCard, SelectionCard } from "./SelectionCard.tsx";
import { SideChat } from "./SideChat.tsx";

/** Puts words into the notes: from a page of the book, or with null from an answer. Tells whether they got there. */
export type Record = (text: string, page: number | null) => Promise<boolean>;
/** `page` is the one in view on the left, `note` the one beside the conversation. */
type Props = { api: Api; section: Section; page: number; note: string | null; attached: Attached | null; onAttach: (attached: Attached | null) => void; onPage: (page: number) => void; onRecord: Record };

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

function OpenChat({ api, section, page, note, attached, onAttach, onPage, onRecord, main }: Props & { main: Thread }) {
  const { messages, trouble, streaming } = useThread(api, main.id);
  const [side, setSide] = useState<{ thread: Thread; draft?: Draft } | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const selection = attached && "selection" in attached ? attached.selection : null;

  const record = async (text: string, from: number | null) => { if (await onRecord(text, from)) onAttach(null); };
  const askMain = async (text: string) => {
    await api.ask(main.id, text, attached, page, note);
    onAttach(null);
  };
  const closeSide = () => {
    // The window goes at once. Whether the answer could be stopped makes no difference to the learner: it ends by itself.
    if (side) api.stop(side.thread.id).catch(() => undefined);
    setSide(null);
    box.current?.focus();
  };
  const askSide = async (text: string) => {
    const thread = await api.openSide(section.id, attached);
    onAttach(null);
    if (side) closeSide();
    try {
      await api.ask(thread.id, text, null, page, note);
      setSide({ thread });
    } catch (error) {
      setSide({ thread, draft: { text, problem: messageOf(error) } });   // sending again must not open a second one
    }
  };

  // Where a question goes and what it is about are chosen apart. With nothing picked it has to be typed.
  const actions = [
    { name: "侧问", fallback: attached ? "解释一下选中的内容" : undefined, run: askSide },
    { name: "问主对话", fallback: attached ? "讲解选中的内容" : undefined, blocked: streaming, run: askMain },
  ];

  return (
    <div className="chat">
      {trouble && <p role="alert" className="problem banner">{trouble}</p>}
      <div className="talk-place">
        <Talk api={api} messages={messages ?? []} covered={side !== null} onPage={onPage} onQuote={(messageId, quote) => onAttach({ messageId, quote })}>
          {messages?.length === 0 && <p className="hint">直接提问就行，AI 会自己翻书、上网查。想固定讲法或要看的页，写在右上角的“设定”里。选中教材或回答里的一段，可以针对它问。不想打断主对话，就点“侧问”。</p>}
        </Talk>
        {side && <SideChat key={side.thread.id} api={api} thread={side.thread} draft={side.draft} page={page} note={note} onClose={closeSide} onPage={onPage} onRecord={onRecord} />}
      </div>
      <Composer label="你的问题" placeholder="想问什么就问什么，按 Enter 问主对话" streaming={streaming} onStop={() => api.stop(main.id)}
        actions={actions} box={box}>
        {selection && <SelectionCard selection={selection} onClear={() => onAttach(null)} onRecord={() => void record(selection.text, selection.page)} />}
        {attached && "quote" in attached && <QuoteCard quote={attached.quote} onClear={() => onAttach(null)} onRecord={() => void record(attached.quote, null)} />}
      </Composer>
    </div>
  );
}
