import { WlError } from "../errors.ts";

const MAX_ANSWERS = 3;

/** Lets a few answers be written at a time; the others wait in the order they were asked for. */
export class Turns {
  readonly #waiting: (() => void)[] = [];
  #active = 0;

  /** Waits until fewer than MAX_ANSWERS are being written. Returns how to give the place back. */
  async take(signal: AbortSignal): Promise<() => void> {
    const release = () => { this.#release(); };
    if (this.#active < MAX_ANSWERS) { this.#active += 1; return release; }
    await new Promise<void>((resolve, reject) => {
      const leave = () => {
        this.#waiting.splice(this.#waiting.indexOf(go), 1);
        reject(stopped());
      };
      const go = () => { signal.removeEventListener("abort", leave); resolve(); };
      this.#waiting.push(go);
      signal.addEventListener("abort", leave, { once: true });
    });
    return release;
  }

  #release(): void {
    const next = this.#waiting.shift();
    if (next) next();   // the place is handed on, so the count stays
    else this.#active -= 1;
  }
}

export const stopped = () => new WlError("logic", "stopped", "已停止。");
