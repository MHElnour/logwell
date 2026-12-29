// Pure helpers of the Quick Add suggester. No parsing import: the token
// shape is structural, so these stay testable without the parser.

import { filterByQuery } from "../domain/matching";
import { noteDisplayName, noteLinkPath } from "../domain/notes";
import { clamp } from "../domain/text";

export interface TokenSpan {
	start: number;
	end: number;
}

export interface ChoiceResult {
	value: string;
	/** The inserted text, in the new value. */
	span: TokenSpan;
	/** Cursor position after the inserted text. */
	cursor: number;
}

/** Replaces the token span of `value` with `insertText`. */
export function applyTokenChoice(value: string, token: { span: TokenSpan }, insertText: string): ChoiceResult {
	const start = clamp(token.span.start, 0, value.length);
	const end = clamp(token.span.end, start, value.length);
	const next = value.slice(0, start) + insertText + value.slice(end);
	const stop = start + insertText.length;
	return { value: next, span: { start, end: stop }, cursor: stop };
}

/** Counts notes per lower-cased basename, once, so insert names cost O(1) each. */
function basenameCounts(allPaths: readonly string[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const p of allPaths) {
		const b = noteDisplayName(p).toLowerCase();
		counts.set(b, (counts.get(b) ?? 0) + 1);
	}
	return counts;
}

/** `[[basename]]` text when the basename is unique among notes, else the path without `.md`. */
export function noteInsertName(path: string, allPaths: readonly string[] | ReadonlyMap<string, number>): string {
	const counts = allPaths instanceof Map ? allPaths : basenameCounts(allPaths as readonly string[]);
	return (counts.get(noteDisplayName(path).toLowerCase()) ?? 0) > 1 ? noteLinkPath(path) : noteDisplayName(path);
}

export interface NoteFileLike {
	path: string;
	basename: string;
}

export interface NoteSuggestion {
	path: string;
	basename: string;
	insert: string;
}

/** Filters first (limit 20), then computes insert names only for the results. O(N) per call. */
export function suggestNotes(files: readonly NoteFileLike[], query: string, limit = 20): NoteSuggestion[] {
	const counts = basenameCounts(files.map((f) => f.path));
	return filterByQuery(files, (f) => f.path, query, limit).map((f) => ({
		path: f.path,
		basename: f.basename,
		insert: noteInsertName(f.path, counts),
	}));
}
