import { looseListKey } from "./tasks";

// Which names match what is typed in a field that searches a list of them, in which order, and which letters matched.
// The suggestions of Quick Add and the task picker use it. Case, spaces, "-" and "_" are ignored (`looseListKey`).

/** Rank of a key for the typed one: 0 prefix, 1 substring, 2 letters in order, -1 no match. */
function rank(key: string, typed: string): number {
	if (key.startsWith(typed)) return 0;
	if (key.includes(typed)) return 1;
	let i = 0;
	for (const ch of key) if (ch === typed[i] && ++i === typed.length) return 2;
	return -1;
}

/** Case-insensitive prefix, substring, then fuzzy matches; stable within a rank. */
export function filterByQuery<T>(items: readonly T[], label: (item: T) => string, query: string, limit = 20): T[] {
	const typed = looseListKey(query);
	const ranked: [T[], T[], T[]] = [[], [], []];
	for (const item of items) ranked[rank(looseListKey(label(item)), typed)]?.push(item);
	return ranked.flat().slice(0, limit);
}

/** A run of a label: `isMatch` when what is typed matched it. */
export interface LabelPart {
	text: string;
	isMatch: boolean;
}

/** The label cut into the runs that `query` matched and those between them, as `filterByQuery` matches. One run without a match. */
export function matchedParts(label: string, query: string): LabelPart[] {
	const typed = looseListKey(query);
	const plain = [{ text: label, isMatch: false }];
	if (typed === "") return plain;
	// The key letter by letter, each with its accents, so that a place in the key leads back to the label.
	const letters = label.match(/\P{M}\p{M}*|\p{M}+/gu) ?? [];
	const keys = letters.map(looseListKey);
	const key = keys.join("");
	const kind = rank(key, typed);
	// A letter can depend on its neighbors (the Greek final s): then no place is known, and nothing is marked.
	if (kind < 0 || key !== looseListKey(label)) return plain;
	// Letters in order: each is the first one that is left. Otherwise the first run of them.
	const isHit: boolean[] = [];
	let next = 0;
	const from = key.indexOf(typed);
	for (let i = 0; i < key.length; i++) isHit.push(kind === 2 ? key[i] === typed[next] && ++next > 0 : i >= from && i < from + typed.length);
	const parts: LabelPart[] = [];
	let at = 0;
	letters.forEach((text, n) => {
		const start = at;
		at += keys[n]!.length;
		const isMatch = isHit.slice(start, at).includes(true);
		const last = parts.at(-1);
		if (last?.isMatch === isMatch) last.text += text;
		else parts.push({ text, isMatch });
	});
	return parts;
}
