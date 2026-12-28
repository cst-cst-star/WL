import { useCallback, useEffect, useRef, useState } from "react";
import type { NoteInfo } from "../../shared/contracts.ts";
import { messageOf, type Api } from "../api.ts";

const LOOK_MS = 2000;

/**
 * The pages of a book with their versions, looked up again and again: the AI writes from any conversation, and files can change
 * outside WL. Every look gives a new array, also when nothing has changed. `problem` is set only while there is no list at all.
 */
export function useNotePages(api: Api, bookId: string): { pages: NoteInfo[] | null; problem: string | null; refresh: () => Promise<void> } {
  const [pages, setPages] = useState<NoteInfo[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const found = await api.notes(bookId);
      if (mine !== latest.current) return;
      setPages(found);
      setProblem(null);
    } catch (error) {
      if (mine === latest.current) setProblem(messageOf(error));   // WL may be restarting: the next look asks again
    }
  }, [api, bookId]);

  useEffect(() => {
    let timer: number | undefined;
    let current = true;
    const look = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      await refresh();
      window.clearTimeout(timer);
      if (current) timer = window.setTimeout(() => void look(), LOOK_MS);
    };
    const onVisible = () => void look();
    void look();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      current = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);
  return { pages, problem: pages ? null : problem, refresh };
}
