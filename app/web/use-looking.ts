import { useEffect } from "react";

type Options = { on?: boolean; /** Also at once when the learner comes back from another program. */ onFocus?: boolean };

/** Runs `look` at once and then again and again (with null only once), but not while the browser tab is hidden. The pause begins when a look has ended. */
export function useLooking(look: () => Promise<void>, everyMs: number | null, { on = true, onFocus = false }: Options = {}): void {
  useEffect(() => {
    if (!on) return;
    let timer: number | undefined;
    let current = true;
    const again = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      await look();
      window.clearTimeout(timer);
      if (current && everyMs !== null) timer = window.setTimeout(() => void again(), everyMs);
    };
    const onBack = () => void again();
    void again();
    if (onFocus) window.addEventListener("focus", onBack);
    document.addEventListener("visibilitychange", onBack);
    return () => {
      current = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onBack);
      document.removeEventListener("visibilitychange", onBack);
    };
  }, [look, everyMs, on, onFocus]);
}
