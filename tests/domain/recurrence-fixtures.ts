import type { RepeatSeries } from "../../src/domain/recurrence";
import type { RepeatEnd, RepeatRule } from "../../src/domain/types";

export const rule = (patch: Partial<RepeatRule> = {}): RepeatRule => ({
	freq: "daily",
	interval: 1,
	weekdays: null,
	monthly: null,
	afterCompletion: false,
	time: null,
	tz: null,
	...patch,
});

/** The dates of `r` from `anchor` on. */
export const series = (anchor: string, r: RepeatRule, end: RepeatEnd = { kind: "never" }): RepeatSeries => ({ rule: r, anchor, end });

/** Every date from `from` to `to`, inclusive. */
export function dateRange(from: string, to: string): string[] {
	const out: string[] = [];
	for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
		out.push(new Date(t).toISOString().slice(0, 10));
	}
	return out;
}
