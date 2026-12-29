/** What stands in a question box: the words, and why they could not be sent. */
export type Draft = { text: string; problem: string | null };

const EMPTY: Draft = { text: "", problem: null };

/** The unsent words of every conversation, kept until the browser tab is reloaded: a box comes and goes, its words stay. */
export class Drafts {
  readonly #kept = new Map<string, Draft>();
  readonly #listeners = new Set<() => void>();

  get(threadId: string): Draft { return this.#kept.get(threadId) ?? EMPTY; }

  change(threadId: string, change: Partial<Draft>): void {
    this.#kept.set(threadId, { ...this.get(threadId), ...change });
    this.#listeners.forEach((listener) => listener());
  }

  /** Puts words that were taken out back in front of what has been typed since. */
  putBack(threadId: string, words: string): void {
    const { text } = this.get(threadId);
    this.change(threadId, { text: text ? `${words}\n${text}` : words });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
}
