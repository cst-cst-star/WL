import { useCallback, useRef, useState } from "react";
import type { QuestionRow } from "../shared/contracts.ts";
import { messageOf, type Api } from "./api.ts";
import { useLooking } from "./use-looking.ts";

const LOOK_MS = 2000;

/**
 * What was asked in a section. Read once, and again and again while `watching`; `rows` stays the same array until something has changed.
 * `rows` is null until they have been read; `problem` says why the last look failed, also when there are rows from an earlier one.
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
  return { rows, problem, refresh };
}
