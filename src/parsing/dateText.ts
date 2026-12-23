import type { DateSpec } from "../domain/types";
import type { DateEnv } from "./dates";
import { parseQuickAdd } from "./parse";
import { readClock, readingOf } from "./text";

// The date popover's two lines to type in: Quick Add's own readings, for a text that is a date or a time and nothing else.

/**
 * The date, with its time when it has one, that Quick Add gives a task for `text`; null unless the whole text is that
 * date: no title, no other field, no repeat, and nothing Quick Add would ask about or only offer.
 */
export function readDateText(text: string, env: DateEnv): DateSpec | null {
	const input = text.trim();
	const { chips } = parseQuickAdd(input, { ...env, categories: [], tags: [], resolveNote: () => [], decisions: [], manual: new Set() });
	const chip = chips[0];
	if (chip === undefined || chips.length > 1 || chip.kind !== "scheduled" || chip.status !== "applied") return null;
	return chip.span.start === 0 && chip.span.end === input.length ? (chip.date ?? null) : null;
}

/** The "HH:mm" of what Quick Add reads after `at` ("6pm", "18:00", "0900", "noon"), a bare hour on the 24-hour clock; null for any other text. */
export function readTimeText(text: string): string | null {
	const at = "at ";
	return readClock(readingOf(`${at}${text.trim()}`, () => true).text.slice(at.length))?.time ?? null;
}
