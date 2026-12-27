import type { SideSummary, Thread } from "../shared/contracts.ts";
import type { Api } from "./api.ts";
import { Composer, Picked, Talk, useThread, type Draft } from "./Conversation.tsx";

/** The open side question, or the list of earlier ones. */
export type SideView = { thread: Thread; draft?: Draft } | "list";
type Props = { api: Api; view: SideView; sides: SideSummary[]; onView: (view: SideView) => void; onClose: () => void; onAsked: () => void; onPage: (page: number) => void; page: number };

/** Lies over the main conversation, which stays as it is underneath. */
export function SideChat({ api, view, sides, onView, onClose, onAsked, onPage, page }: Props) {
  return (
    <section className="side" role="dialog" aria-label="侧问">
      <div className="side-bar">
        <h3>侧问</h3>
        {view !== "list" && sides.length > 0 && <button type="button" className="quiet" onClick={() => onView("list")}>全部侧问</button>}
        <button type="button" onClick={onClose}>关闭侧问</button>
      </div>
      {view === "list"
        ? <ul className="side-list">
            {sides.map(({ thread, question }) => (
              <li key={thread.id}><button type="button" onClick={() => onView({ thread })}><span>{question}</span><small>{startOf(thread)}</small></button></li>
            ))}
          </ul>
        : <OpenSide key={view.thread.id} api={api} thread={view.thread} draft={view.draft} onAsked={onAsked} onPage={onPage} page={page} />}
    </section>
  );
}

function OpenSide({ api, thread, draft, onAsked, onPage, page }: { page: number; api: Api; thread: Thread; draft?: Draft; onAsked: () => void; onPage: (page: number) => void }) {
  const { messages, trouble, streaming } = useThread(api, thread.id);
  const { origin } = thread;
  return (
    <>
      <div className="side-origin">
        {origin && ("selection" in origin
          ? <Picked page={origin.selection.page} text={origin.selection.text} image={origin.selection.hasImage ? api.selectionImageUrl(origin.selection.id) : null} />
          : <blockquote className="picked">{origin.quote}</blockquote>)}
      </div>
      {trouble && <p role="alert" className="problem banner">{trouble}</p>}
      <Talk api={api} messages={messages ?? []} onPage={onPage} />
      <Composer label="追问" placeholder="接着这个小问题问" streaming={streaming} draft={draft} onStop={() => api.stop(thread.id)}
        actions={[{ name: "发送", blocked: streaming, run: async (text) => { await api.ask(thread.id, text, null, page); onAsked(); } }]} />
    </>
  );
}

const startOf = ({ origin }: Thread) => !origin ? "" : "selection" in origin ? `第 ${origin.selection.page} 页` : "来自讲解";
