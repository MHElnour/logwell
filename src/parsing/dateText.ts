import type { DateSpec } from "../domain/types";
import { type DateEnv, findDates } from "./dates";
import { parseQuickAdd } from "./parse";
import { readClock, readingOf } from "./text";

// The date popover's two lines to type in: Quick Add's own readings, for a text that is a date or a time and nothing else.

/**
 * The date, with a time or without, that `text` is, and whether it is a time alone ("6pm"), whose day is only implied;
 * null unless the whole text is that date: no title, no other field, no repeat, and nothing Quick Add would ask about or
 * only offer. There is no title its words could belong to, so a date that is over and any year count.
 */
export function readDateText(text: string, env: DateEnv): { spec: DateSpec; isTimeAlone: boolean } | null {
	const input = text.trim();
	const { chips } = parseQuickAdd(input, { ...env, dateField: true, categories: [], tags: [], resolveNote: () => [], decisions: [], manual: new Set() });
	const chip = chips[0];
	if (chip === undefined || chips.length > 1 || chip.kind !== "scheduled" || chip.status !== "applied" || chip.date === undefined) return null;
	if (chip.span.start !== 0 || chip.span.end !== input.length) return null;
	return { spec: chip.date, isTimeAlone: findDates(readingOf(input, () => true).text, { ...env, dateField: true })[0]?.time === "alone" };
}

/** The "HH:mm" of what Quick Add reads after `at` ("6pm", "18:00", "0900", "noon"), a bare hour on the 24-hour clock; null for any other text. */
export function readTimeText(text: string): string | null {
	const at = "at ";
	return readClock(readingOf(`${at}${text.trim()}`, () => true).text.slice(at.length))?.time ?? null;
}
