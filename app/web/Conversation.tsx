import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type Ref } from "react";
import type { FileRef, Message, QuestionRow, StudyEvent } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";
import type { Drafts } from "./drafts.ts";
import { Markdown } from "./Markdown.tsx";
import { fullWords, QuestionWords } from "./Questions.tsx";
import { Settings } from "./Settings.tsx";
import { NoteChanges } from "./notes/NoteChanges.tsx";
import { Origins, Steps } from "./Steps.tsx";

const NEEDS_SETTINGS = new Set(["not_connected", "login_expired", "key_missing", "model_not_chosen", "model_unknown"]);
const NEAR_END_PX = 80;
const NO_FILES: FileRef[] = [];

export function applyEvent(messages: Message[], event: StudyEvent): Message[] {
  if (event.type === "snapshot") return event.messages;
  if (event.type === "delta") return messages.map((message) => message.id === event.messageId ? { ...message, text: message.text + event.text } : message);
  return [...messages.filter((message) => message.id !== event.message.id), event.message].toSorted((a, b) => a.order - b.order);
}

/** The messages of a thread, kept up to date. `messages` is null until they have arrived. */
export function useThread(api: Api, threadId: string) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  useEffect(() => api.events(threadId, (event) => {
    setTrouble(null);
    setMessages((now) => applyEvent(now ?? [], event));
  }, setTrouble), [api, threadId]);
  return { messages, trouble, streaming: messages?.at(-1)?.status === "streaming" };
}

/** The side questions that started at an answer, and how to open one. */
export type SideLinks = { of: (answerId: string) => QuestionRow[]; open: (threadId: string) => void };
/** `covered`: something lies over the list, which must then stay where it is. Each new `show` scrolls to a question. */
type TalkProps = { api: Api; messages: Message[]; sides: SideLinks; covered?: boolean; show?: { messageId: string } | null; onPage: (page: number) => void; onQuote?: (messageId: string, quote: string) => void; children?: ReactNode };

export function Talk({ api, messages, sides, covered = false, show = null, onPage, onQuote, children }: TalkProps) {
  const list = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lastTop = useRef(0);
  const [problem, setProblem] = useState<string | null>(null);

  // Follows the text while the learner is at its end, and shows a new question; whoever has scrolled up to read is left alone.
  const count = useRef(0);
  const follow = () => {
    const box = list.current;
    if (!box || !following.current) return;
    box.scrollTop = box.scrollHeight;
    lastTop.current = box.scrollTop;
  };
  useLayoutEffect(() => {
    following.current = !covered && (following.current || messages.length > count.current);
    count.current = messages.length;
    follow();
  }, [messages, covered]);
  // After the one above, so that the end of the list does not take the question away again. The question may arrive later than the wish to see it.
  const reached = useRef<typeof show>(null);
  useLayoutEffect(() => {
    if (show === reached.current) return;
    const box = list.current;
    const asked = show && box?.querySelector(`[data-question="${CSS.escape(show.messageId)}"]`);
    if (!box || !asked) return;
    reached.current = show;
    following.current = false;
    box.scrollTop += asked.getBoundingClientRect().top - box.getBoundingClientRect().top;
    lastTop.current = box.scrollTop;
  }, [show, messages]);
  const onScroll = () => {
    const box = list.current;
    if (!box) return;
    // Text that has grown since also leaves the end far away. Only moving up means that the learner wants to stay.
    if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX) following.current = true;
    else if (box.scrollTop < lastTop.current) following.current = false;
    lastTop.current = box.scrollTop;
  };
  const retry = (id: string) => {
    setProblem(null);
    api.retryAnswer(id).catch((error: unknown) => setProblem(messageOf(error)));
  };
  const quote = () => {
    const found = onQuote && quoteOf(getSelection());
    if (found) onQuote(found.messageId, found.quote);
  };

  return (
    <div className="talk" ref={list} onScroll={onScroll} onLoadCapture={follow /* a picture gets its height long after the text around it */} onMouseUp={quote}>
      {messages.map((message, i) => message.role === "user"
        ? <Asked key={message.id} api={api} message={message} shown={message.id === show?.messageId} />
        : <Answer key={message.id} message={message} sides={sides} onPage={onPage}>
            {message.error && (
              <div className="answer-end">
                <p className="problem">{message.error.message}</p>
                {i === messages.length - 1 && <button type="button" onClick={() => retry(message.id)}>重试</button>}
              </div>
            )}
            {i === messages.length - 1 && message.error && NEEDS_SETTINGS.has(message.error.code) && <Settings api={api} />}
          </Answer>)}
      {problem && <p role="alert" className="problem">{problem}</p>}
      {children}
    </div>
  );
}

function Asked({ api, message: { id, text, selection, quote }, shown }: { api: Api; message: Message; shown: boolean }) {
  return (
    <div className={shown ? "asked shown" : "asked"} data-question={id}>
      {selection && <Picked page={selection.page} text={selection.text} image={selection.hasImage ? api.selectionImageUrl(selection.id) : null} />}
      {quote && <blockquote className="picked">{quote.quote}</blockquote>}
      <p>{text}</p>
    </div>
  );
}

export function Picked({ page, text, image }: { page: number; text: string; image: string | null }) {
  return (
    <blockquote className="picked">
      {image && <img src={image} alt={`第 ${page} 页的截图`} loading="lazy" />}
      {text && <Markdown text={text} files={NO_FILES} />}
    </blockquote>
  );
}

function Answer({ message, sides, onPage, children }: { message: Message; sides: SideLinks; onPage: (page: number) => void; children: ReactNode }) {
  const pages = [...new Set(message.citations.map(({ page }) => page))].toSorted((a, b) => a - b);
  return (
    <article className="answer" aria-busy={message.status === "streaming"}>
      <Steps steps={message.steps} files={message.files} onPage={onPage} />
      <NoteChanges steps={message.steps} writing={message.status === "streaming"} />
      <div data-answer={message.id}>{message.text && <Markdown text={message.text} files={message.files} arriving={message.status === "streaming"} />}</div>
      {message.status === "streaming" && !message.text && <p className="hint">正在想</p>}
      {pages.length > 0 && (
        <p className="sources">出处 {pages.map((page) => <button key={page} type="button" className="quiet" onClick={() => onPage(page)}>第 {page} 页</button>)}</p>
      )}
      <Origins sources={message.sources} usage={message.usage} />
      <Sides rows={sides.of(message.id)} onOpen={sides.open} />
      {children}
    </article>
  );
}

/** The way from an answer to the side questions about it. */
function Sides({ rows, onOpen }: { rows: QuestionRow[]; onOpen: (threadId: string) => void }) {
  const [listed, setListed] = useState(false);
  const [only] = rows;
  if (!only) return null;
  const one = rows.length === 1;
  return (
    <div className="sides">
      <button type="button" className="quiet" aria-expanded={one ? undefined : listed} onClick={() => one ? onOpen(only.threadId) : setListed(!listed)}>侧问 {rows.length}</button>
      {!one && listed && <ul>{rows.map((row) => (
        <li key={row.threadId}><button type="button" className="quiet" title={fullWords(row)} onClick={() => { setListed(false); onOpen(row.threadId); }}><QuestionWords row={row} /></button></li>
      ))}</ul>}
    </div>
  );
}

/** The words marked in one answer. A formula is copied as its LaTeX: its typeset form is not readable as text. */
export function quoteOf(selected: Selection | null): { messageId: string; quote: string } | null {
  if (!selected?.rangeCount || selected.isCollapsed) return null;
  const answerOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-answer]") ?? null;
  const range = selected.getRangeAt(0).cloneRange();
  const answer = answerOf(range.startContainer);
  if (!answer?.dataset.answer) return null;
  // Three clicks on the last paragraph mark it up to the very beginning of what comes after the answer.
  if (range.endOffset === 0 && !answer.contains(range.endContainer)) range.setEnd(answer, answer.childNodes.length);
  if (answer !== answerOf(range.endContainer)) return null;
  const words = document.createElement("div");
  words.append(range.cloneContents());
  for (const demo of words.querySelectorAll(".demo")) demo.remove();   // its words are WL's buttons
  for (const formula of words.querySelectorAll(".katex")) {
    const latex = formula.querySelector("annotation")?.textContent;
    if (latex) formula.replaceWith(`$${latex}$`);
  }
  const quote = words.textContent.trim();
  return quote ? { messageId: answer.dataset.answer, quote } : null;
}

/** `fallback` is asked when nothing was typed; without it, something has to be typed. */
type Action = { name: string; fallback?: string | undefined; blocked?: boolean; run: (text: string) => Promise<void> };
type ComposerProps = { label: string; placeholder: string; actions: Action[]; streaming: boolean; onStop: () => Promise<void>;
  drafts: Drafts; threadId: string; children?: ReactNode;
  box?: Ref<HTMLTextAreaElement>; /** Whether typing starts here as soon as it is shown. */ focused?: boolean;
};

/** The question box. Enter runs the last action, which is the main one. A question that was refused stays in the box, also when the box has gone meanwhile. */
export function Composer({ label, placeholder, actions, streaming, onStop, drafts, threadId, children, box, focused = false }: ComposerProps) {
  const { text, problem } = useSyncExternalStore(drafts.subscribe, () => drafts.get(threadId));
  const [busy, setBusy] = useState(false);
  const main = actions.at(-1);
  const possible = (action: Action) => !busy && !action.blocked && !!(text.trim() || action.fallback);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    drafts.change(threadId, { problem: null });
    try { await work(); } catch (error) { drafts.change(threadId, { problem: messageOf(error) }); }
    setBusy(false);
  };
  const run = (action: Action) => attempt(async () => {
    drafts.change(threadId, { text: "" });   // at once, so that what is typed next is not taken away when the answer to this comes
    try {
      await action.run(text.trim() || (action.fallback ?? ""));
    } catch (error) {
      drafts.putBack(threadId, text);
      throw error;
    }
  });
  const onKey = (event: KeyboardEvent) => {
    // Enter also confirms a word in a Chinese input method.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (main && possible(main)) void run(main);
  };

  return (
    <div className="composer">
      {children}
      {problem && <p role="alert" className="problem">{problem}</p>}
      <textarea ref={box} autoFocus={focused} aria-label={label} placeholder={placeholder} rows={2} value={text} onChange={(event) => drafts.change(threadId, { text: event.target.value })} onKeyDown={onKey} />
      <div className="row actions">
        {streaming && <button type="button" onClick={() => void attempt(onStop)}>停止</button>}
        {actions.map((action) => (
          <button key={action.name} type="button" className={action === main ? "primary" : undefined} disabled={!possible(action)} onClick={() => void run(action)}>{action.name}</button>
        ))}
      </div>
    </div>
  );
}
