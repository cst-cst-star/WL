import { useState } from "react";
import type { QuestionRow, Quote, Thread } from "../shared/contracts.ts";
import type { Api } from "./api.ts";
import type { Record } from "./Chat.tsx";
import { Composer, Picked, Talk, useThread, type SideLinks } from "./Conversation.tsx";
import type { Drafts } from "./drafts.ts";
import { QuoteCard } from "./SelectionCard.tsx";

type Props = {
  api: Api; thread: Thread; drafts: Drafts; sides: SideLinks;
  /** The question whose answer it started from. */ above: QuestionRow | null;
  onAsk: (text: string, about: Quote | null) => Promise<void>; onAskAside: (text: string, about: Quote) => Promise<void>;
  onClose: () => void; onPage: (page: number) => void; onRecord: Record;
};
const EXPLAIN = "解释一下选中的内容";

/** A side question in a window over the main conversation, which stays as it is underneath. Closing only puts it away. */
export function SideChat({ api, thread, drafts, sides, above, onAsk, onAskAside, onClose, onPage, onRecord }: Props) {
  const { messages, trouble, streaming } = useThread(api, thread.id);
  const { origin } = thread;
  const [quote, setQuote] = useState<Quote | null>(null);
  const record = async (text: string) => { if (await onRecord(text, "side")) setQuote(null); };
  const ask = async (text: string) => {
    await onAsk(text, quote);
    setQuote(null);
  };
  // Which answer it was: the question above stands for all of its follow-ups.
  const followUp = above && origin && "quote" in origin ? above.answers.indexOf(origin.messageId) : 0;
  const fallback = quote ? EXPLAIN : undefined;
  return (
    <section className="side" role="dialog" aria-label="侧问" onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) onClose();
    }}>
      <div className="side-bar">
        <h3>侧问</h3>
        {above?.kind === "side" && <button type="button" onClick={() => sides.open(above.threadId)}>返回上一层</button>}
        <button type="button" onClick={onClose}>关闭侧问</button>
      </div>
      {origin && <div className="side-origin">
        {"selection" in origin
          ? <><p className="hint">从教材第 {origin.selection.page} 页问的</p>
              <Picked page={origin.selection.page} text={origin.selection.text} image={origin.selection.hasImage ? api.selectionImageUrl(origin.selection.id) : null} /></>
          : <>{above && <p className="hint from" title={above.text}>从「{above.text}」{followUp > 0 && `追问 ${followUp} `}的回答里问的</p>}
              <blockquote className="picked">{origin.quote}</blockquote></>}
      </div>}
      {trouble && <p role="alert" className="problem banner">{trouble}</p>}
      <Talk api={api} messages={messages ?? []} sides={sides} onPage={onPage} onQuote={(messageId, words) => setQuote({ messageId, quote: words })} />
      <Composer label="追问" placeholder="接着这个小问题问" streaming={streaming} drafts={drafts} threadId={thread.id} focused onStop={() => api.stop(thread.id)}
        actions={[...(quote ? [{ name: "再开侧问", fallback, run: (text: string) => onAskAside(text, quote) }] : []), { name: "发送", fallback, blocked: streaming, run: ask }]}>
        {quote && <QuoteCard quote={quote.quote} onClear={() => setQuote(null)} onRecord={() => void record(quote.quote)} />}
      </Composer>
    </section>
  );
}
