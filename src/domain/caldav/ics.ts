import { unixLineEnds } from "../text";

// Low-level iCalendar (RFC 5545) line and component reader/writer.
// Tracks exact source spans so callers can edit owned lines in place and keep everything else byte for byte.

const MAX_LINE_BYTES = 75;
const CRLF = "\r\n";
const NAME_RE = /^[A-Za-z0-9_-]+$/u;
const PARAM_QUOTE_RE = /[;:,]/u;

const ESCAPE_PAIRS: readonly (readonly [string, string])[] = [
	["\\", "\\\\"],
	[";", "\\;"],
	[",", "\\,"],
	["\n", "\\n"],
];
const ESCAPE_MAP: ReadonlyMap<string, string> = new Map(ESCAPE_PAIRS);
const UNESCAPE_MAP: ReadonlyMap<string, string> = new Map([
	...ESCAPE_PAIRS.map(([plain, escaped]): [string, string] => [escaped.slice(1), plain]),
	["N", "\n"],
]);

interface Span {
	/** Start offset in the source string, inclusive. */
	start: number;
	/** End offset in the source string, exclusive (includes its trailing line break). */
	end: number;
}

export interface IcsLine extends Span {
	/** Uppercase property name, e.g. "DTSTART". */
	name: string;
	/** Uppercase parameter names; outer double quotes are stripped from values. */
	params: ReadonlyMap<string, string>;
	/** The parameters exactly as written, each with its ";" (unfolded); "" without any. */
	paramText: string;
	/** Raw property value (not text-unescaped). */
	value: string;
}

export interface IcsComponent extends Span {
	/** Uppercase component name, e.g. "VCALENDAR", "VEVENT", "VTIMEZONE". */
	name: string;
	/** Direct property lines of this component (excluding nested components). */
	properties: IcsLine[];
	/** Direct child components in source order. */
	children: IcsComponent[];
	endLine: IcsLine;
}

type IcsParseResult = { ok: true; calendar: IcsComponent } | { ok: false; reason: string };

export interface TextEdit extends Span {
	text: string;
}

interface RawTextPiece {
	/** Raw text of the line before its escaped line break (not unescaped). */
	text: string;
	/** The escaped line break that followed (`\n` or `\N`), or `""` for the last piece. */
	sep: string;
}

/** Removes ASCII control characters forbidden in iCalendar text, keeping tab and normalized line breaks. */
export function cleanIcsText(text: string): string {
	const unix = unixLineEnds(text);
	let out = "";
	let start = 0;
	for (let i = 0; i < unix.length; i++) {
		const code = unix.charCodeAt(i);
		if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f) {
			out += unix.slice(start, i);
			start = i + 1;
		}
	}
	return start === 0 ? unix : out + unix.slice(start);
}

/** Escapes iCalendar TEXT values (backslashes, semicolons, commas and line breaks) after cleaning control chars. */
export function escapeIcsText(text: string): string {
	return cleanIcsText(text).replace(/[\\;,\n]/gu, (ch) => ESCAPE_MAP.get(ch) ?? ch);
}

/** Unescapes iCalendar TEXT values (escaped backslashes, semicolons, commas and newlines). */
export function unescapeIcsText(raw: string): string {
	return raw.replace(/\\([\\;,nN])/gu, (_match, ch: string) => UNESCAPE_MAP.get(ch) ?? ch);
}

/** Splits raw iCalendar TEXT on unescaped `\n` / `\N`, preserving every other escape sequence and separator. */
export function splitRawIcsLines(raw: string): RawTextPiece[] {
	const pieces: RawTextPiece[] = [];
	let start = 0;
	let i = 0;
	while (i < raw.length) {
		if (raw.charCodeAt(i) === 92 && i + 1 < raw.length) {
			const next = raw.charCodeAt(i + 1);
			if (next === 110 || next === 78) {
				pieces.push({ text: raw.slice(start, i), sep: raw.slice(i, i + 2) });
				i += 2;
				start = i;
				continue;
			}
			i += 2;
			continue;
		}
		i++;
	}
	pieces.push({ text: raw.slice(start), sep: "" });
	return pieces;
}

/**
 * Formats one property line, folded at 75 UTF-8 bytes without splitting any code point, ending in CRLF. `params` is
 * the parameters to write, or a parsed line's `paramText` to write back as it was.
 */
export function formatIcsLine(name: string, value: string, params: string | Readonly<Record<string, string>> = ""): string {
	let raw = name;
	if (typeof params === "string") raw += params;
	else {
		for (const [key, val] of Object.entries(params)) {
			raw += PARAM_QUOTE_RE.test(val) ? `;${key}="${val}"` : `;${key}=${val}`;
		}
	}
	raw += `:${value}`;

	const parts: string[] = [];
	let sliceStart = 0;
	let bytes = 0;
	let i = 0;
	while (i < raw.length) {
		const cp = raw.codePointAt(i) as number;
		const step = cp > 0xffff ? 2 : 1;
		const charBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
		if (bytes + charBytes > MAX_LINE_BYTES && i > sliceStart) {
			parts.push(raw.slice(sliceStart, i));
			sliceStart = i;
			bytes = 1; // Leading space on continuation lines counts toward the 75-byte limit.
		}
		bytes += charBytes;
		i += step;
	}
	parts.push(raw.slice(sliceStart));
	return `${parts.join(`${CRLF} `)}${CRLF}`;
}

/** Applies non-overlapping edits to `source`, returning `source` untouched when there are none. */
export function applyTextEdits(source: string, edits: readonly TextEdit[]): string {
	if (edits.length === 0) return source;
	const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
	let out = "";
	let cursor = 0;
	for (const edit of sorted) {
		out += source.slice(cursor, edit.start);
		out += edit.text;
		cursor = edit.end;
	}
	return out + source.slice(cursor);
}

interface RawLogicalLine extends Span {
	raw: string;
}

function unfoldLines(text: string): { ok: true; lines: RawLogicalLine[] } | { ok: false; reason: string } {
	const lines: RawLogicalLine[] = [];
	let pos = text.startsWith("\uFEFF") ? 1 : 0;
	let curStart = -1;
	let curEnd = -1;
	let chunks: string[] = [];

	const flush = (): void => {
		if (curStart !== -1) {
			lines.push({ raw: chunks.length === 1 ? chunks[0]! : chunks.join(""), start: curStart, end: curEnd });
			curStart = -1;
			curEnd = -1;
			chunks = [];
		}
	};

	while (pos < text.length) {
		const nl = text.indexOf("\n", pos);
		const lineEnd = nl === -1 ? text.length : nl + 1;
		const contentEnd = nl === -1 ? text.length : nl > pos && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
		if (contentEnd === pos) {
			flush();
			pos = lineEnd;
			continue;
		}
		const first = text.charCodeAt(pos);
		if (first === 32 || first === 9) {
			if (curStart === -1) return { ok: false, reason: "Fold continuation without a preceding line" };
			chunks.push(text.slice(pos + 1, contentEnd));
			curEnd = lineEnd;
		} else {
			flush();
			curStart = pos;
			curEnd = lineEnd;
			chunks = [text.slice(pos, contentEnd)];
		}
		pos = lineEnd;
	}
	flush();
	return { ok: true, lines };
}

function parseContentLine(logical: RawLogicalLine): IcsLine | null {
	const { raw, start, end } = logical;
	let i = 0;
	while (i < raw.length) {
		const ch = raw.charCodeAt(i);
		if (ch === 58 || ch === 59) break; // ':' or ';'
		i++;
	}
	if (i >= raw.length) return null;
	const name = raw.slice(0, i);
	if (!NAME_RE.test(name)) return null;

	const params = new Map<string, string>();
	const paramStart = i;
	while (i < raw.length && raw.charCodeAt(i) === 59) {
		i++; // skip ';'
		const pStart = i;
		while (i < raw.length) {
			const ch = raw.charCodeAt(i);
			if (ch === 61 || ch === 58 || ch === 59 || ch === 34) break; // '=', ':', ';', '"'
			i++;
		}
		if (i >= raw.length || raw.charCodeAt(i) !== 61) return null;
		const pName = raw.slice(pStart, i);
		if (!NAME_RE.test(pName)) return null;
		i++; // skip '='

		const vStart = i;
		let inQuotes = false;
		while (i < raw.length) {
			const ch = raw.charCodeAt(i);
			if (ch === 34) inQuotes = !inQuotes;
			else if (!inQuotes && (ch === 58 || ch === 59)) break;
			i++;
		}
		if (inQuotes || i >= raw.length) return null;
		const rawVal = raw.slice(vStart, i);
		const val = rawVal.length >= 2 && rawVal.startsWith('"') && rawVal.endsWith('"') ? rawVal.slice(1, -1) : rawVal;
		params.set(pName.toUpperCase(), val);
	}

	if (i >= raw.length || raw.charCodeAt(i) !== 58) return null;
	return {
		name: name.toUpperCase(),
		params,
		paramText: raw.slice(paramStart, i),
		value: raw.slice(i + 1),
		start,
		end,
	};
}

type OpenComponent = Pick<IcsComponent, "name" | "properties" | "children"> & { start: number };

/** Parses an iCalendar document into its VCALENDAR component tree with source spans. Never throws. */
export function parseIcs(text: string): IcsParseResult {
	const unfolded = unfoldLines(text);
	if (!unfolded.ok) return unfolded;

	const stack: OpenComponent[] = [];
	const roots: IcsComponent[] = [];

	for (const rawLine of unfolded.lines) {
		const line = parseContentLine(rawLine);
		if (line === null) return { ok: false, reason: "Malformed content line" };

		if (line.name === "BEGIN") {
			if (line.params.size > 0 || !NAME_RE.test(line.value)) {
				return { ok: false, reason: "Invalid BEGIN line" };
			}
			stack.push({ name: line.value.toUpperCase(), properties: [], children: [], start: line.start });
		} else if (line.name === "END") {
			if (line.params.size > 0) return { ok: false, reason: "Invalid END line" };
			const top = stack.pop();
			if (top === undefined || top.name !== line.value.toUpperCase()) {
				return { ok: false, reason: "Mismatched END line" };
			}
			const finished: IcsComponent = {
				name: top.name,
				properties: top.properties,
				children: top.children,
				endLine: line,
				start: top.start,
				end: line.end,
			};
			const parent = stack[stack.length - 1];
			if (parent === undefined) roots.push(finished);
			else parent.children.push(finished);
		} else {
			const top = stack[stack.length - 1];
			if (top === undefined) return { ok: false, reason: "Property outside any component" };
			top.properties.push(line);
		}
	}

	if (stack.length > 0) return { ok: false, reason: "Unclosed component" };
	if (roots.length !== 1 || roots[0]!.name !== "VCALENDAR") {
		return { ok: false, reason: "Expected a single VCALENDAR component" };
	}
	return { ok: true, calendar: roots[0]! };
}
