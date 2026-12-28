import { useCallback, useEffect, useRef, useState } from "react";
import type { FolderView, LinkState } from "../../shared/contracts.ts";
import { messageOf, type Api } from "../api.ts";

/** Longer than between looks at the pages: the folder may be on a slow drive. */
const LOOK_MS = 10_000;

export const LABELS: Record<LinkState, string> = { same: "一致", newer_here: "有改动没写入", newer_there: "那边改过", both_changed: "两边都改过", gone: "找不到了" };

/** How the pages compare with the notes folder. Looked up only while the panel is shown, and at once when the learner comes back from another program. */
export function useFolder(api: Api, bookId: string, shown: boolean): { view: FolderView | null; problem: string | null; refresh: () => Promise<void> } {
  const [view, setView] = useState<FolderView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const found = await api.folderView(bookId);
      if (mine !== latest.current) return;
      setView(found);
      setProblem(found.problem);
    } catch (error) {
      if (mine === latest.current) setProblem(messageOf(error));
    }
  }, [api, bookId]);

  useEffect(() => {
    if (!shown) return;
    let timer: number | undefined;
    let current = true;
    const look = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      await refresh();
      window.clearTimeout(timer);
      if (current) timer = window.setTimeout(() => void look(), LOOK_MS);
    };
    const onBack = () => void look();
    void look();
    window.addEventListener("focus", onBack);
    document.addEventListener("visibilitychange", onBack);
    return () => {
      current = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onBack);
      document.removeEventListener("visibilitychange", onBack);
    };
  }, [refresh, shown]);
  return { view, problem, refresh };
}
