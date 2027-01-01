import { z } from "zod";
import { ApiError, AuthStatus, Block, Book, BookSetting, FolderFile, Folder, FolderFound, FolderView, ModelInfo, Note, NoteInfo, ParseProgress, QuestionRow, Section, Shelf, StudyEvent, TakenNote, Thread, type AdoptNote, type FileRef, type ManualSection, type NewSide, type NoteChange, type SaveNote, type SendNote, type TakeNote } from "../shared/contracts.ts";

/** What the next question is about: something picked in the book, or words of an answer. */
export type Attached = NonNullable<NewSide>;

/** A request the server refused or could not answer. `message` is ready to show. */
export class ApiFailure extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

export const messageOf = (error: unknown) => error instanceof ApiFailure ? error.message : "页面出错了，请刷新后重试。";

const TIMEOUT_MS = 30_000;
const IMPORT_TIMEOUT_MS = 180_000;   // reads the whole file once, which can be hundreds of megabytes on a slow disk

/** Only text that is not JSON counts as an answer in the wrong shape; a broken or stalled transfer is a network failure. */
function notJson(error: unknown): null {
  if (error instanceof SyntaxError) return null;
  throw error;
}

async function call<T>(schema: z.ZodType<T>, method: string, url: string, body?: unknown, timeoutMs = TIMEOUT_MS, asText = false): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), timeoutMs);
  try {
    const response = await fetch(`/api${url}`, body === undefined ? { method, signal: limit.signal }
      : { method, signal: limit.signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answer: unknown = response.status === 204 ? undefined : asText && response.ok ? await response.text() : await response.json().catch(notJson);
    if (!response.ok) {
      const refused = ApiError.safeParse(answer);
      if (refused.success) throw new ApiFailure(refused.data.error.code, refused.data.error.message, refused.data.error.retryable);
    }
    const parsed = schema.safeParse(answer);
    if (response.ok && parsed.success) return parsed.data;
    throw new ApiFailure("bad_answer", `WL 返回了意外的结果（${response.status}），请刷新页面。`, false);
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    if (limit.signal.aborted) throw new ApiFailure("timeout", "WL 没有及时回应，请重试。", true);
    throw new ApiFailure("offline", "连不上 WL。请确认运行 WL 的窗口还开着。", true);
  } finally {
    clearTimeout(timer);
  }
}

const Nothing = z.undefined();
const Accepted = z.object({ userMessageId: z.string(), assistantMessageId: z.string() });

/** Listens to a thread. The browser connects again by itself, and the server then sends everything anew. */
function events(threadId: string, onEvent: (event: StudyEvent) => void, onTrouble: (message: string) => void): () => void {
  const source = new EventSource(`/api/threads/${threadId}/events`);
  source.onmessage = (sent: MessageEvent<string>) => {
    const event = StudyEvent.safeParse(JSON.parse(sent.data));
    if (event.success) onEvent(event.data);
    else onTrouble("WL 返回了意外的结果，请刷新页面。");
  };
  source.onerror = () => onTrouble(source.readyState === EventSource.CLOSED ? "收不到新的回答了，请刷新页面。" : "和 WL 的连接断了，正在重新连接。请确认运行 WL 的窗口还开着。");
  return () => source.close();
}

/** A file as it was when an answer was written. It runs by itself in a tab, apart from WL. */
export const versionUrl = ({ name, version }: FileRef) => `/api/files/${version}/${encodeURIComponent(name)}`;
/** The file itself, for a picture or a frame in an answer. The address above opens a page around it instead. */
export const contentUrl = (file: FileRef) => `${versionUrl(file)}/content`;

/** Fails with the reason when a file cannot be opened, which a frame would not tell. The answer is a page, not JSON, hence null. */
export const checkFile = ({ name, version }: FileRef) => call(z.null(), "GET", `/files/${version}/${encodeURIComponent(name)}`);

const noteUrl = (bookId: string, name: string) => `/books/${bookId}/notes/${encodeURIComponent(name)}`;

export const api = {
  listBooks: () => call(z.array(Book), "GET", "/books"),
  shelf: () => call(Shelf, "GET", "/shelf"),
  addFolder: (name: string) => call(Folder, "POST", "/folders", { name }),
  /** `seen`, here and in the two below, is what the page showed: the server refuses the change when that is no longer so. */
  renameFolder: (id: string, name: string, seen: string) => call(Folder, "PUT", `/folders/${id}`, { name, seen }),
  removeFolder: (id: string, seen: { name: string; bookIds: string[] }) => call(Nothing, "DELETE", `/folders/${id}`, seen),
  moveBook: (bookId: string, folderId: string | null, seen: string | null) => call(Nothing, "PUT", `/books/${bookId}/folder`, { folderId, seen }),
  importBook: (path: string, folderId: string | null) => call(Book, "POST", "/books", { path, folderId }, IMPORT_TIMEOUT_MS),
  fileUrl: (bookId: string) => `/api/books/${bookId}/file`,
  progress: (bookId: string) => call(ParseProgress, "GET", `/books/${bookId}/progress`),
  resume: (bookId: string) => call(Nothing, "POST", `/books/${bookId}/resume`),
  retryPage: (bookId: string, page: number) => call(Nothing, "POST", `/books/${bookId}/pages/${page}/retry`),
  blocks: (bookId: string, first: number, last: number) => call(z.array(Block), "GET", `/books/${bookId}/blocks?first=${first}&last=${last}`),
  sections: (bookId: string) => call(z.array(Section), "GET", `/books/${bookId}/sections`),
  /** `base` is the list the change was made from. */
  saveSections: (bookId: string, base: ManualSection[], sections: ManualSection[]) => call(z.array(Section), "PUT", `/books/${bookId}/sections`, { base, sections }),
  auth: () => call(AuthStatus, "GET", "/auth"),
  login: () => call(z.object({ url: z.url({ protocol: /^https$/ }) }), "POST", "/auth/login"),
  logout: () => call(Nothing, "DELETE", "/auth"),
  models: () => call(z.array(ModelInfo), "GET", "/models"),
  selectModel: (id: string) => call(Nothing, "PUT", "/models/selected", { id }),
  setting: (bookId: string) => call(BookSetting.extend({ folder: z.string() }), "GET", `/books/${bookId}/setting`),
  saveSetting: (bookId: string, setting: BookSetting) => call(Nothing, "PUT", `/books/${bookId}/setting`, setting),
  threads: (sectionId: string) => call(z.object({ main: Thread }), "GET", `/sections/${sectionId}/threads`),
  questions: (sectionId: string) => call(z.array(QuestionRow), "GET", `/sections/${sectionId}/questions`),
  thread: (threadId: string) => call(Thread, "GET", `/threads/${threadId}`),
  events,
  openSide: (sectionId: string, from: Attached | null) => call(Thread, "POST", `/sections/${sectionId}/sides`, from),
  ask: async (threadId: string, text: string, attached: Attached | null, page: number, note: string | null) => {
    const about = !attached ? { selection: null, quote: null } : "selection" in attached ? { ...attached, quote: null } : { selection: null, quote: attached };
    await call(Accepted, "POST", `/threads/${threadId}/messages`, { text, ...about, page, note });
  },
  stop: (threadId: string) => call(Nothing, "POST", `/threads/${threadId}/stop`),
  retryAnswer: (messageId: string) => call(Nothing, "POST", `/messages/${messageId}/retry`),
  selectionImageUrl: (selectionId: string) => `/api/selections/${selectionId}/image`,
  notes: (bookId: string) => call(z.array(NoteInfo), "GET", `/books/${bookId}/notes`),
  note: (bookId: string, name: string) => call(Note, "GET", noteUrl(bookId, name)),
  saveNote: (bookId: string, name: string, note: SaveNote) => call(Note, "PUT", noteUrl(bookId, name), note),
  renameNote: (bookId: string, name: string, to: string) => call(NoteInfo, "POST", `${noteUrl(bookId, name)}/rename`, { to }),
  removeNote: (bookId: string, name: string) => call(Nothing, "DELETE", noteUrl(bookId, name)),
  versionText: ({ name, version }: FileRef) => call(z.string(), "GET", `/files/${version}/${encodeURIComponent(name)}`, undefined, TIMEOUT_MS, true),
  setFolder: (folder: string | null) => call(Nothing, "PUT", "/note-folder", { folder }),
  /** The notes folder, and how the pages of a book compare with their files there. */
  folderView: (bookId: string) => call(FolderView, "GET", `/books/${bookId}/note-links`),
  folderFiles: (words: string) => call(FolderFound, "GET", `/note-folder/files?words=${encodeURIComponent(words)}`),
  /** Null when there is no such file. */
  folderFile: (path: string) => call(FolderFile.nullable(), "GET", `/note-folder/file?path=${encodeURIComponent(path)}`),
  sendNote: (bookId: string, name: string, sent: SendNote) => call(Nothing, "POST", `${noteUrl(bookId, name)}/send`, sent),
  adoptNote: (bookId: string, name: string, adopted: AdoptNote) => call(Nothing, "POST", `${noteUrl(bookId, name)}/adopt`, adopted),
  takeNote: (bookId: string, taken: TakeNote) => call(TakenNote, "POST", `/books/${bookId}/notes-taken`, taken),
  redoNote: (bookId: string, name: string, change: NoteChange) => call(Nothing, "POST", `${noteUrl(bookId, name)}/redo`, change),
  undoNote: (bookId: string, name: string, change: NoteChange) => call(Nothing, "POST", `${noteUrl(bookId, name)}/undo`, change),
  openSection: (sectionId: string) => call(Nothing, "POST", `/sections/${sectionId}/open`),
};
export type Api = typeof api;
