// Small text and number helpers shared by every layer. Pure.

/** `n` kept within `lo` to `hi`; `lo` wins when `hi` is below it (an empty range). */
export function clamp(n: number, lo: number, hi: number): number {
	return Math.max(lo, Math.min(hi, n));
}

/** A number other than NaN and the infinities, in data of unknown shape. */
export const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The whole number typed in digits (" 12 "), or null for any other text: no sign, point or exponent. */
export function wholeNumber(text: string): number | null {
	const typed = text.trim();
	return /^\d+$/.test(typed) ? Number(typed) : null;
}

/** "high" becomes "High". */
export const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "task" for 1, else "tasks": plural by adding an s unless `many` is given ("entry", "entries"). */
export function pluralWord(n: number | null, word: string, many = `${word}s`): string {
	return n === 1 ? word : many;
}

/** "1 task", "3 tasks": the count and its word (`pluralWord`). */
export function plural(n: number, word: string, many?: string): string {
	return `${n} ${pluralWord(n, word, many)}`;
}

/** Typed text as names and titles are kept: Unicode NFC, the ends trimmed. */
export function normalizedText(raw: string): string {
	return raw.normalize("NFC").trim();
}

/** Every line ending ("\r\n", "\r") as "\n". */
export function unixLineEnds(s: string): string {
	return s.replace(/\r\n?/gu, "\n");
}

/** Runs of whitespace become one space and the ends are trimmed. */
export function collapseWhitespace(s: string): string {
	return s.replace(/\s+/gu, " ").trim();
}

/**
 * A deep copy with every object's keys sorted and undefined values left out: the file's record form, and (stringified)
 * a key-order-independent comparison of values built in different places.
 */
export function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (typeof value === "object" && value !== null) {
		const out: Record<string, unknown> = {};
		for (const k of Object.keys(value).sort()) {
			const v = (value as Record<string, unknown>)[k];
			if (v !== undefined) out[k] = canonical(v);
		}
		return out;
	}
	return value;
}

/** The UTF-8 bytes of a text in Base64. */
export function utf8Base64(text: string): string {
	let binary = "";
	for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/** Whether two plain values are the same as text. Their keys must be in the same order (`canonical` when they may not be). */
export function sameJson<T>(a: T, b: T): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}
