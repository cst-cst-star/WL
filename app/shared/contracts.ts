/** Data that crosses a boundary: database rows, HTTP bodies, parser output. Pages are 1-based PDF pages everywhere. */
import { z } from "zod";

const Page = z.number().int().min(1);

export const OutlineItem = z.object({ title: z.string(), level: z.number().int().min(1), page: z.number().int() });
export type OutlineItem = z.infer<typeof OutlineItem>;

export const BookKind = z.enum(["scanned", "text"]);
export type BookKind = z.infer<typeof BookKind>;

export const Book = z.object({
  id: z.string(), title: z.string(), path: z.string(), sha256: z.string(), pageCount: Page, kind: BookKind,
});
export type Book = z.infer<typeof Book>;

export const FolderName = z.string().trim().min(1).max(60);
export const Folder = z.object({ id: z.string(), name: z.string() });
export type Folder = z.infer<typeof Folder>;

/** A book and the folder it is in; null: outside every folder. */
export const ShelfBook = Book.extend({ folderId: z.string().nullable() });
export type ShelfBook = z.infer<typeof ShelfBook>;

/** Both lists are in the order they are shown. */
export const Shelf = z.object({ folders: z.array(Folder), books: z.array(ShelfBook) });
export type Shelf = z.infer<typeof Shelf>;

export const Section = z.object({
  id: z.string(), bookId: z.string(), title: z.string(), level: z.number().int().min(1), order: z.number().int().min(0),
  startPage: Page, endPage: Page, source: z.enum(["outline", "manual"]),
});
export type Section = z.infer<typeof Section>;

/** A section typed in by the user. `id` is present when an existing one is being edited. */
export const ManualSection = z.object({
  id: z.string().optional(), title: z.string(), startPage: z.number().int(), endPage: z.number().int(),
});
export type ManualSection = z.infer<typeof ManualSection>;

const Unit = z.number().min(0).max(1);
/** Left, top, right, bottom as fractions of the page. */
export const BBox = z.tuple([Unit, Unit, Unit, Unit]);
export type BBox = z.infer<typeof BBox>;

export type PositionedLine = { text: string; bbox: BBox };

export const BlockType = z.enum(["title", "text", "equation", "table", "figure", "margin"]);
export type BlockType = z.infer<typeof BlockType>;

/** One paragraph, formula, table or figure of a page. `margin` is a running header, footer or page number. */
export const Block = z.object({
  id: z.string(), bookId: z.string(), page: Page, order: z.number().int().min(0), type: BlockType, bbox: BBox,
  text: z.string(), parser: z.string(),
});
export type Block = z.infer<typeof Block>;
/** A block as a parser returns it; the program gives it its id when it is stored. */
export type ParsedBlock = Omit<Block, "id" | "bookId">;

export const PageStatus = z.enum(["pending", "running", "done", "failed"]);
export type PageStatus = z.infer<typeof PageStatus>;

/**
 * `pages[0]` is page 1. `problem` says, in Chinese, why the book is not being parsed until the user acts; `failure` is
 * the reason of the first failed page.
 */
export const ParseProgress = z.object({
  done: z.number(), failed: z.number(), total: z.number(), running: z.boolean(), problem: z.string().nullable(), failure: z.string().nullable(),
  pages: z.array(PageStatus),
});
export type ParseProgress = z.infer<typeof ParseProgress>;

export const ApiError = z.object({ error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }) });
export type ApiError = z.infer<typeof ApiError>;

export const ModelInfo = z.object({ id: z.string(), name: z.string() });
export type ModelInfo = z.infer<typeof ModelInfo>;

/** `signingIn`: the learner is on the sign-in page. `problem` says, in Chinese, why the last sign-in failed. */
export const AuthStatus = z.object({
  connected: z.boolean(), provider: z.string(), model: z.string().nullable(), signingIn: z.boolean(), problem: z.string().nullable(),
});
export type AuthStatus = z.infer<typeof AuthStatus>;

/** What the user picked on a page. `image` is a PNG data URL, sent when the text alone would lose something. */
export const SelectionInput = z.object({
  page: Page, bbox: BBox, blockIds: z.array(z.string()), text: z.string(), image: z.string().startsWith("data:image/png;base64,").nullable(),
});
export type SelectionInput = z.infer<typeof SelectionInput>;

export const ThreadKind = z.enum(["main", "side"]);
export type ThreadKind = z.infer<typeof ThreadKind>;

/** A textbook paragraph an answer relies on. `ref` is the number the model knew it by. */
export const Citation = z.object({ ref: z.string(), page: Page });
export type Citation = z.infer<typeof Citation>;

/** A file the AI wrote, as it was at one moment: `version` is the SHA-256 of its content. */
export const FileRef = z.object({ name: z.string(), version: z.string().regex(/^[0-9a-f]{64}$/) });
export type FileRef = z.infer<typeof FileRef>;

const Version = FileRef.shape.version;
/** A page of notes. `name` is the page's, not the file's. */
export const NoteInfo = z.object({ name: z.string(), version: Version });
export type NoteInfo = z.infer<typeof NoteInfo>;
/** `text` is the whole file, its line ends and a mark at its beginning included. `files` are those it shows. */
export const Note = NoteInfo.extend({ text: z.string(), files: z.array(FileRef) });
export type Note = z.infer<typeof Note>;
/** `base` is the version the text was made from; null for a page that is new. */
export const SaveNote = z.object({ text: z.string(), base: Version.nullable() });
export type SaveNote = z.infer<typeof SaveNote>;

/** How a page and its file in the learner's notes folder compare with the text they last had in common. */
export const LinkState = z.enum(["same", "newer_here", "newer_there", "both_changed", "gone"]);
export type LinkState = z.infer<typeof LinkState>;
export const NoteLink = z.object({ page: z.string(), path: z.string(), state: LinkState });
export type NoteLink = z.infer<typeof NoteLink>;
/** `problem` says why the folder cannot be read; there are no links then. A page without a link is only in WL. `lastFolder`: where this book's pages went last. */
export const FolderView = z.object({ folder: z.string().nullable(), problem: z.string().nullable(), links: z.array(NoteLink), lastFolder: z.string() });
export type FolderView = z.infer<typeof FolderView>;
/** A file in the notes folder. `path` is relative to it and uses "/". `text` keeps the mark some files begin with. */
export const FolderFile = z.object({ path: z.string(), version: z.string(), text: z.string() });
export type FolderFile = z.infer<typeof FolderFile>;
export const FolderFound = z.object({ files: z.array(z.string()), folders: z.array(z.string()), more: z.boolean() });
export type FolderFound = z.infer<typeof FolderFound>;
/** `folder` is the notes folder the learner had in view: nothing happens in another one. `base` is the version of the page. `seen` is the version of the file the learner has looked at, null when it was not there. */
export const SendNote = z.object({ folder: z.string(), path: z.string(), base: z.string(), seen: z.string().nullable().optional() });
export type SendNote = z.infer<typeof SendNote>;
export const AdoptNote = z.object({ folder: z.string(), path: z.string(), base: z.string(), seen: z.string() });
export type AdoptNote = z.infer<typeof AdoptNote>;
export const TakeNote = z.object({ folder: z.string(), path: z.string() });
export type TakeNote = z.infer<typeof TakeNote>;
export const TakenNote = z.object({ page: z.string(), already: z.boolean() });
export type TakenNote = z.infer<typeof TakenNote>;
/** What one change of the AI did to a page. `before` is null when it made the page. */
export const NoteChange = z.object({ before: Version.nullable(), after: Version });
export type NoteChange = z.infer<typeof NoteChange>;

/** One thing the AI did while answering. The pages of `pages` and the name of a file can be opened from the answer. */
const failed = z.boolean();
export const Step = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("contents"), failed }),
  z.object({ kind: z.literal("pages"), from: Page, to: Page, failed }),
  z.object({ kind: z.literal("book"), words: z.string(), failed }),
  z.object({ kind: z.literal("web"), query: z.string().nullable(), url: z.string().nullable(), failed }),
  z.object({ kind: z.literal("history"), words: z.string().nullable(), failed }),
  z.object({ kind: z.literal("files"), failed }),
  z.object({ kind: z.literal("read"), name: z.string(), failed }),
  // `change` is there when the file is a note, so that the learner can look at the change and take it back.
  z.object({ kind: z.literal("write"), name: z.string(), failed, change: NoteChange.optional() }),
]);
export type Step = z.infer<typeof Step>;

export const WebSource = z.object({ url: z.url({ protocol: /^https?$/ }), title: z.string() });
export type WebSource = z.infer<typeof WebSource>;

/** Tokens. `input` leaves out what was `cached`. */
export const Usage = z.object({ input: z.number(), cached: z.number(), output: z.number() });
export type Usage = z.infer<typeof Usage>;

/** What the learner asks of the AI in one book. `text` is sent as it is, and nothing is added to it. */
export const BookSetting = z.object({ text: z.string().max(20_000), webSearch: z.boolean() });
export type BookSetting = z.infer<typeof BookSetting>;

/** A stored selection without its picture, which is served on its own. */
export const SelectionInfo = z.object({ id: z.string(), page: Page, text: z.string(), hasImage: z.boolean() });
export type SelectionInfo = z.infer<typeof SelectionInfo>;

/** Words the learner marked in an answer. */
export const Quote = z.object({ messageId: z.string(), quote: z.string().trim().min(1).max(20_000) });
export type Quote = z.infer<typeof Quote>;

/** What a side question starts from: something picked in the book or words of an answer. It can also start from nothing. */
export const Origin = z.union([z.object({ selection: SelectionInfo }), Quote]);
export type Origin = z.infer<typeof Origin>;

export const Thread = z.object({ id: z.string(), sectionId: z.string(), kind: ThreadKind, origin: Origin.nullable() });
export type Thread = z.infer<typeof Thread>;

export const MessageStatus = z.enum(["streaming", "done", "interrupted", "failed"]);
export type MessageStatus = z.infer<typeof MessageStatus>;

/**
 * `error.message` is in Chinese and says why an answer is not complete. `interrupted` keeps the text that had arrived.
 * Only answers from before version 6 have `citations`; later ones show the pages of their `steps`.
 */
export const Message = z.object({
  id: z.string(), threadId: z.string(), order: z.number().int().min(0), role: z.enum(["user", "assistant"]), text: z.string(),
  selection: SelectionInfo.nullable(), quote: Quote.nullable(), status: MessageStatus, error: ApiError.shape.error.nullable(), citations: z.array(Citation),
  steps: z.array(Step), sources: z.array(WebSource), files: z.array(FileRef), usage: Usage.nullable(),
});
export type Message = z.infer<typeof Message>;

/**
 * A question as the tree of a section shows it: one for each question of the main conversation, one for a whole side question.
 * `order` is the order of asking. `about` is what was picked for it, `from` the answer a side question started at.
 */
export const QuestionRow = z.object({
  threadId: z.string(), kind: ThreadKind, messageId: z.string(), order: z.number().int(), text: z.string(),
  about: z.union([z.object({ page: Page, text: z.string() }), z.object({ quote: z.string() })]).nullable(), from: z.string().nullable(),
  answers: z.array(z.string()), followUps: z.number().int().min(0), status: z.enum(["answering", "done", "unfinished"]),
});
export type QuestionRow = z.infer<typeof QuestionRow>;

/** Sent while a conversation is open: first everything, then a message that is new or has changed, or words added to one. */
export const StudyEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), messages: z.array(Message) }),
  z.object({ type: z.literal("message"), message: Message }),
  z.object({ type: z.literal("delta"), messageId: z.string(), text: z.string() }),
]);
export type StudyEvent = z.infer<typeof StudyEvent>;

/** What the learner says. A side question's first message leaves out what the thread started from. `page` and `note` are those in view. */
export const Question = z.object({ text: z.string().trim().min(1).max(20_000), selection: SelectionInput.nullable(), quote: Quote.nullable(), page: Page.nullable(), note: z.string().nullable().optional() });
export type Question = z.infer<typeof Question>;
export const NewSide = z.union([z.object({ selection: SelectionInput }), Quote]).nullable();
export type NewSide = z.infer<typeof NewSide>;
