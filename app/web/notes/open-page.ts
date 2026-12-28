import type { FileRef, Note } from "../../shared/contracts.ts";
import { joinFormat, splitFormat, type TextFormat } from "../../shared/text-format.ts";
import { ApiFailure, messageOf, type Api } from "../api.ts";

const PAUSE_MS = 1000;

/** `theirs` is what the file holds during a conflict; null when it is gone. `gone`: the page can be closed without losing anything. */
export type PageState = { status: "saved" | "waiting" | "saving" | "failed" | "conflict" | "gone"; problem: string | null; theirs: Note | null };
/** `onText`: the page changed elsewhere, and the editor has to follow. `busy`: the editor cannot take a change right now. */
type Events = { onState: (state: PageState) => void; onText: (body: string) => void; busy: () => boolean };

/**
 * One page while it is open. The AI writes in the same file, so every save names the version it was made from, and a save that is
 * refused becomes a choice of the learner. Until they have chosen, nothing is saved.
 */
export class OpenPage {
  readonly #api: Pick<Api, "note" | "saveNote">;
  readonly #bookId: string;
  readonly #events: Events;
  #name: string;
  #format: TextFormat;
  #version: string | null;
  #text: string;
  #saved: string;
  #files: FileRef[];
  #state: PageState = { status: "saved", problem: null, theirs: null };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #saving: Promise<void> | null = null;
  /** Everything has to be saved now, also half a word. */
  #urgent = false;

  constructor(api: Pick<Api, "note" | "saveNote">, bookId: string, note: Note, events: Events) {
    this.#api = api;
    this.#bookId = bookId;
    this.#events = events;
    const { body, format } = splitFormat(note.text);
    this.#name = note.name;
    this.#format = format;
    this.#version = note.version;
    this.#text = this.#saved = body;
    this.#files = note.files;
  }

  get text(): string { return this.#text; }
  /** What the learner sees was made from this version; null when the page has yet to be made again. */
  get version(): string | null { return this.#version; }
  get files(): FileRef[] { return this.#files; }
  /** Counts a save that is on its way: the file may yet become what has been taken back since. */
  get unsaved(): boolean { return (this.#dirty || this.#saving !== null) && this.#state.status !== "gone"; }

  renamed(name: string): void { this.#name = name; }

  edited(text: string): void {
    if (text === this.#text) return;
    this.#text = text;
    if (this.#halted) return;
    this.#wait();
    if (!this.#saving) this.#show("waiting");
  }

  /** Saves at once what is not saved yet. While a save is running, it also takes along what was typed since. */
  flush(): Promise<void> {
    if (this.#halted) return Promise.resolve();
    this.#urgent = true;
    return this.#start();
  }

  /** The version the server has now, or null when its list no longer has the page. */
  async seen(version: string | null): Promise<void> {
    if (this.#saving || this.#halted || this.#events.busy()) return;
    if (version === this.#version) {
      if (this.#state.status === "failed" && !this.#dirty) this.#show("saved");   // what could not be read is gone again
      return;
    }
    if (this.#dirty) return this.#start();
    let note: Note | null;
    try {
      note = await this.#load();
    } catch (error) {
      if (!(error instanceof ApiFailure && error.retryable) && !this.#dirty && !this.#saving && !this.#halted) this.#show("failed", messageOf(error));
      return;   // the next look asks again
    }
    if (this.#dirty || this.#saving || this.#halted || this.#events.busy()) return;
    if (!note) return this.#show("gone");
    this.#adopt(note);
    this.#show("saved");
  }

  /** Ends a conflict. The text not chosen is kept by the server. */
  async choose(which: "mine" | "theirs"): Promise<void> {
    if (this.#state.status !== "conflict") return;
    const { theirs } = this.#state;
    if (which === "theirs") {
      if (!theirs) return this.#show("gone");
      this.#adopt(theirs);
      return this.#show("saved");
    }
    this.#version = theirs?.version ?? null;
    this.#show("waiting");
    await this.flush();
  }

  /** Saves after a pause. Half a word of an input method is no text yet, and a conflict now would break it off. */
  #wait(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { if (this.#events.busy()) this.#wait(); else void this.#start(); }, PAUSE_MS);
  }

  #start(): Promise<void> {
    clearTimeout(this.#timer);
    if (this.#halted) return Promise.resolve();
    return this.#saving ??= this.#save().finally(() => {
      this.#saving = null;
      this.#urgent = false;
    });
  }

  get #dirty(): boolean { return this.#text !== this.#saved; }

  get #halted(): boolean { return this.#state.status === "conflict" || this.#state.status === "gone"; }

  async #save(): Promise<void> {
    while (this.#dirty || this.#version === null) {
      const text = this.#text;
      this.#show("saving");
      try {
        this.#keep(await this.#api.saveNote(this.#bookId, this.#name, { text: joinFormat(text, this.#format), base: this.#version }), text);
      } catch (error) {
        try {
          if (!isConflict(error)) throw error;
          const theirs = await this.#load();
          if (theirs && splitFormat(theirs.text).body === text) this.#keep(theirs, text);   // an earlier save of ours whose answer got lost
          // Typed since: the server has to refuse, and so keep, this too.
          else if (this.#text === text && (this.#urgent || !this.#events.busy())) return this.#show("conflict", null, theirs);
        } catch (failure) {
          return this.#show("failed", messageOf(failure));
        }
      }
      if (this.#dirty && !this.#urgent) {   // typed since: that has its own pause
        this.#wait();
        return this.#show("waiting");
      }
    }
    this.#show("saved");
  }

  #keep(note: Note, body: string): void {
    this.#version = note.version;
    this.#saved = body;
    this.#files = note.files;
  }

  #adopt(note: Note): void {
    const { body, format } = splitFormat(note.text);
    this.#format = format;
    this.#text = body;
    this.#keep(note, body);
    this.#events.onText(body);
  }

  async #load(): Promise<Note | null> {
    try {
      return await this.#api.note(this.#bookId, this.#name);
    } catch (error) {
      if (error instanceof ApiFailure && error.code === "note_missing") return null;
      throw error;
    }
  }

  #show(status: PageState["status"], problem: string | null = null, theirs: Note | null = null): void {
    this.#state = { status, problem, theirs };
    this.#events.onState(this.#state);
  }
}

const isConflict = (error: unknown) => error instanceof ApiFailure && (error.code === "note_changed" || error.code === "note_exists");
