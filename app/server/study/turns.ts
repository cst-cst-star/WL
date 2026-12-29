import type { ThreadKind } from "../../shared/contracts.ts";
import { WlError } from "../errors.ts";

const MAX_ANSWERS = 3;
/** Side questions go on after their window is closed. They must not keep the main conversation waiting. */
const MAX_SIDES = 2;

type Waiting = { kind: ThreadKind; go: () => void };

/** Lets a few answers be written at a time; the others wait in the order they were asked for. */
export class Turns {
  readonly #waiting: Waiting[] = [];
  readonly #active: Record<ThreadKind, number> = { main: 0, side: 0 };

  /** Waits until this answer may be written. Returns how to give the place back. */
  async take(kind: ThreadKind, signal: AbortSignal): Promise<() => void> {
    if (this.#mayBegin(kind)) this.#active[kind] += 1;
    else await this.#wait(kind, signal);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#active[kind] -= 1;
      this.#next();
    };
  }

  #mayBegin(kind: ThreadKind): boolean {
    return this.#active.main + this.#active.side < MAX_ANSWERS && (kind === "main" || this.#active.side < MAX_SIDES);
  }

  #wait(kind: ThreadKind, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const leave = () => {
        this.#waiting.splice(this.#waiting.indexOf(waiting), 1);
        reject(stopped());
      };
      const waiting: Waiting = { kind, go: () => { signal.removeEventListener("abort", leave); resolve(); } };
      this.#waiting.push(waiting);
      signal.addEventListener("abort", leave, { once: true });
    });
  }

  /** One place has become free, so at most one can begin. */
  #next(): void {
    const at = this.#waiting.findIndex(({ kind }) => this.#mayBegin(kind));
    const [next] = at < 0 ? [] : this.#waiting.splice(at, 1);
    if (!next) return;
    this.#active[next.kind] += 1;   // before it runs, so that nobody else takes the place
    next.go();
  }
}

export const stopped = () => new WlError("logic", "stopped", "已停止。");
