import { percentile } from "../../tests/perf/measure";

// How a row's repeated times become its numbers and its result column (docs/development/performance.md): pass, slow or
// broke by the time criteria. `ui_ok` stays empty (a human fills it from the screenshot), so a `pass` here is provisional
// until it reads `yes`.

/**
 * Per time, in ms: up to `pass` passes, up to `broke` is slow, over it the row is broke. The render limits are the ones
 * Interaction to Next Paint uses for a click; opening and saving have our own.
 */
export const LIMITS = {
	open: { pass: 1000, broke: 3000 },
	save: { pass: 200, broke: 600 },
	render: { pass: 200, broke: 500 },
} as const;

export type Result = "pass" | "slow" | "broke";

export interface Measured {
	open_ms: number | null;
	save_ms: number | null;
	render_ms: number | null;
	/** An error, a freeze or a timeout. */
	failed: boolean;
}

export function classify(m: Measured): Result {
	if (m.failed) return "broke";
	const pairs: [number | null, { pass: number; broke: number }][] = [
		[m.open_ms, LIMITS.open],
		[m.save_ms, LIMITS.save],
		[m.render_ms, LIMITS.render],
	];
	let allPass = true;
	for (const [value, limit] of pairs) {
		if (value === null) continue;
		if (value > limit.broke) return "broke";
		if (value > limit.pass) allPass = false;
	}
	return allPass ? "pass" : "slow";
}

/** The percentiles of one time over a row's repeats. The row is judged by `p75`. */
export interface Summary {
	p50: number;
	p75: number;
	p90: number;
}

/** Null for a time that was never measured, so it is never written as 0 ms. */
export function summarize(values: number[]): Summary | null {
	if (values.length === 0) return null;
	return { p50: percentile(values, 50), p75: percentile(values, 75), p90: percentile(values, 90) };
}

/** The view with the highest 75th percentile, each view summarized on its own; null when none was measured. */
export function slowestView(views: ReadonlyMap<string, number[]>): { view: string; summary: Summary } | null {
	let slowest: { view: string; summary: Summary } | null = null;
	for (const [view, values] of views) {
		const summary = summarize(values);
		if (summary !== null && (slowest === null || summary.p75 > slowest.summary.p75)) slowest = { view, summary };
	}
	return slowest;
}
