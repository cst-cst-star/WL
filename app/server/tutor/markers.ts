/**
 * After a web search a model may leave marks for ChatGPT's own page in its text, such as "citeturn0search1", with or
 * without private characters around the parts. They mean nothing here; the pages arrive separately as sources.
 */
const MARKER = / ?(?:\uE200[^\uE200\uE201\n]*\uE201|\uE200?cite(?:\uE202?turn\d+[a-z]+\d+)+\uE201?)/g;
/** An end that may be, or still become, part of a mark. */
const OPEN = / ?(?:\uE200[^\uE201\n]*|\uE200?c(?:i(?:t(?:e[\uE202a-z0-9]*)?)?)?)?$/;

/** A mark at the very end that was cut off. Unlike `OPEN`, it cannot be ordinary words. */
const CUT_OFF = / ?(?:\uE200[^\uE201\n]*|\uE200?cite\uE202?turn[\uE202a-z0-9]*)$/;

export const dropCutOff = (text: string): string => text.replace(CUT_OFF, "");
export const stripMarkers = (text: string): string => text.replace(MARKER, "");

/** Splits text that is still arriving into what is settled and an end whose meaning may change. */
export function splitUnfinished(text: string): [settled: string, open: string] {
  const at = OPEN.exec(text)?.index ?? text.length;
  return [text.slice(0, at), text.slice(at)];
}
