import { useCallback, useRef, useState } from "react";
import type { QuestionRow } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";
import { useLooking } from "./use-looking.ts";

const LOOK_MS = 2000;

/**
 * What was asked in a section. Read once, and again and again while `watching`; `rows` stays the same array until something has changed.
 * `problem` is set only while there are no rows at all.
 */
export function useQuestions(api: Api, sectionId: string, watching: boolean): { rows: QuestionRow[] | null; problem: string | null; refresh: () => Promise<void> } {
  const [rows, setRows] = useState<QuestionRow[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const found = await api.questions(sectionId);
      if (mine !== latest.current) return;
      setRows((now) => JSON.stringify(now) === JSON.stringify(found) ? now : found);
      setProblem(null);
    } catch (error) {
      if (mine === latest.current) setProblem(messageOf(error));
    }
  }, [api, sectionId]);
  useLooking(refresh, watching ? LOOK_MS : null);
  return { rows, problem: rows ? null : problem, refresh };
}
