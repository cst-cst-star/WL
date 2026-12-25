import { useCallback, useEffect, useState } from "react";
import type { Section, SelectionInput, SideSummary, Thread } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";
import { Composer, Talk, useThread } from "./Conversation.tsx";
import { SelectionCard } from "./SelectionCard.tsx";
import { SideChat, type SideView } from "./SideChat.tsx";

/** What the next question is about: something picked in the book, or words of an answer. */
export type Attached = { selection: SelectionInput } | { messageId: string; quote: string };
type Props = { api: Api; section: Section; attached: Attached | null; onAttach: (attached: Attached | null) => void; onPage: (page: number) => void };

/** The conversations of one section. */
export function Chat(props: Props) {
  const { api, section } = props;
  const [threads, setThreads] = useState<{ main: Thread; sides: SideSummary[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => api.threads(section.id).then((found) => { setThreads(found); setProblem(null); }, (error: unknown) => setProblem(messageOf(error))), [api, section.id]);
  useEffect(() => { void load(); }, [load]);

  if (threads) return <OpenChat {...props} main={threads.main} sides={threads.sides} reload={load} />;
  return <div className="study-body">{problem
    ? <p role="alert" className="problem">{problem} <button type="button" onClick={() => void load()}>重新读取</button></p>
    : <p className="hint">正在读取对话</p>}</div>;
}

function OpenChat({ api, section, attached, onAttach, onPage, main, sides, reload }: Props & { main: Thread; sides: SideSummary[]; reload: () => Promise<void> }) {
  const { messages, trouble, streaming } = useThread(api, main.id);
  const [side, setSide] = useState<SideView | null>(null);
  const selection = attached && "selection" in attached ? attached.selection : null;

  const askMain = async (text: string) => {
    await api.ask(main.id, text, selection);
    onAttach(null);
  };
  const askSide = async (text: string) => {
    if (!attached) return;
    const thread = await api.openSide(section.id, attached);
    onAttach(null);
    try {
      await api.ask(thread.id, text, null);
      setSide({ thread });
    } catch (error) {
      setSide({ thread, draft: { text, problem: messageOf(error) } });   // sending again must not open a second one
    }
    void reload();
  };

  const toSide = { name: "侧问", fallback: "解释一下选中的内容", run: askSide };
  const toMain = { name: "问主对话", fallback: "讲解选中的内容", blocked: streaming, run: askMain };
  const actions = !attached ? [{ name: "发送", blocked: streaming, run: askMain }] : selection ? [toSide, toMain] : [toSide];
  const next = messages && !streaming && !attached
    ? messages.length === 0 ? { name: "开始讲这一节", text: "从头开始讲这一节" } : { name: "继续讲", text: "继续讲下一点" } : null;

  return (
    <div className="chat">
      {trouble && <p role="alert" className="problem banner">{trouble}</p>}
      <Talk api={api} messages={messages ?? []} covered={side !== null} onPage={onPage} onQuote={(messageId, quote) => onAttach({ messageId, quote })}>
        {messages?.length === 0 && <p className="hint">可以让 AI 按教材顺序讲，也可以在左边选中看不懂的地方再问。</p>}
      </Talk>
      <Composer label="你的问题" placeholder="问这一节的内容，按 Enter 发送" streaming={streaming} onStop={() => api.stop(main.id)}
        actions={[...actions]}>
        <div className="row before">
          {next && <Quick name={next.name} run={() => api.ask(main.id, next.text, null)} />}
          {sides.length > 0 && <button type="button" className="quiet" onClick={() => setSide("list")}>侧问记录（{sides.length}）</button>}
        </div>
        {selection && <SelectionCard selection={selection} onClear={() => onAttach(null)} />}
        {attached && "quote" in attached && (
          <figure className="selection">
            <figcaption>选中了讲解里的一段 <button type="button" className="quiet" onClick={() => onAttach(null)}>取消选中</button></figcaption>
            <blockquote>{attached.quote}</blockquote>
          </figure>
        )}
      </Composer>
      {side && <SideChat api={api} view={side} sides={sides} onView={setSide} onClose={() => setSide(null)} onAsked={() => void reload()} onPage={onPage} />}
    </div>
  );
}

/** A question that needs no typing. */
function Quick({ name, run }: { name: string; run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const press = async () => {
    setBusy(true);
    setProblem(null);
    try { await run(); } catch (error) { setProblem(messageOf(error)); }
    setBusy(false);
  };
  return <>
    <button type="button" disabled={busy} onClick={() => void press()}>{name}</button>
    {problem && <span role="alert" className="problem">{problem}</span>}
  </>;
}
