import type { Thread } from "../shared/contracts.ts";
import type { Api } from "./api.ts";
import { Composer, Picked, Talk, useThread, type Draft } from "./Conversation.tsx";

type Props = { api: Api; thread: Thread; draft?: Draft; page: number; note: string | null; onClose: () => void; onPage: (page: number) => void };

/** A fresh conversation in a window over the main one, which stays as it is underneath. Closing it is final: only the record is kept. */
export function SideChat({ api, thread, draft, page, note, onClose, onPage }: Props) {
  const { messages, trouble, streaming } = useThread(api, thread.id);
  const { origin } = thread;
  return (
    <section className="side" role="dialog" aria-label="侧问" onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) onClose();
    }}>
      <div className="side-bar">
        <h3>侧问</h3>
        <button type="button" onClick={onClose}>关闭侧问</button>
      </div>
      {origin && <div className="side-origin">
        {"selection" in origin
          ? <Picked page={origin.selection.page} text={origin.selection.text} image={origin.selection.hasImage ? api.selectionImageUrl(origin.selection.id) : null} />
          : <blockquote className="picked">{origin.quote}</blockquote>}
      </div>}
      {trouble && <p role="alert" className="problem banner">{trouble}</p>}
      <Talk api={api} messages={messages ?? []} onPage={onPage} />
      <Composer label="追问" placeholder="接着这个小问题问" streaming={streaming} draft={draft} focused onStop={() => api.stop(thread.id)}
        actions={[{ name: "发送", blocked: streaming, run: (text) => api.ask(thread.id, text, null, page, note) }]} />
    </section>
  );
}
