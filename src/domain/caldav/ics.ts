import { unixLineEnds } from "../text";

// Low-level iCalendar (RFC 5545) line and component reader/writer.
// Tracks exact source spans so callers can edit owned lines in place and keep everything else byte for byte.

const MAX_LINE_BYTES = 75;
const CRLF = "\r\n";
const NAME_RE = /^[A-Za-z0-9-]+$/u;
const PARAM_QUOTE_RE = /[;:,]/u;

const ESCAPE_MAP: Readonly<Record<string, string>> = {
	"\\": "\\\\",
	";": "\\;",
	",": "\\,",
	"\n": "\\n",
};

const UNESCAPE_MAP: Readonly<Record<string, string>> = {
	"\\": "\\",
	";": ";",
	",": ",",
	n: "\n",
	N: "\n",
};

export interface IcsLine {
	/** Uppercase property name, e.g. "DTSTART". */
	name: string;
	/** Uppercase parameter names; outer double quotes are stripped from values. */
	params: ReadonlyMap<string, string>;
	/** Raw property value (not text-unescaped). */
	value: string;
	/** Start offset in the source string, inclusive. */
	start: number;
	/** End offset in the source string, exclusive (includes its trailing line break). */
	end: number;
}

export interface IcsComponent {
	/** Uppercase component name, e.g. "VCALENDAR", "VEVENT", "VTIMEZONE". */
	name: string;
	/** Direct property lines of this component (excluding nested components). */
	properties: IcsLine[];
	/** Direct child components in source order. */
	children: IcsComponent[];
	beginLine: IcsLine;
	endLine: IcsLine;
	start: number;
	end: number;
}

export type IcsParseResult = { ok: true; calendar: IcsComponent } | { ok: false; reason: string };

export interface TextEdit {
	start: number;
	end: number;
	text: string;
}

/** Escapes iCalendar TEXT values (backslashes, semicolons, commas and line breaks) after normalizing line endings. */
export function escapeIcsText(text: string): string {
	return unixLineEnds(text).replace(/[\\;,\n]/gu, (ch) => ESCAPE_MAP[ch] ?? ch);
}

/** Unescapes iCalendar TEXT values (escaped backslashes, semicolons, commas and newlines). */
export function unescapeIcsText(raw: string): string {
	return raw.replace(/\\([\\;,nN])/gu, (_match, ch: string) => UNESCAPE_MAP[ch] ?? ch);
}

/** Formats one property line, folded at 75 UTF-8 bytes without splitting any code point, ending in CRLF. */
export function formatIcsLine(name: string, value: string, params?: Readonly<Record<string, string>>): string {
	let raw = name;
	if (params !== undefined) {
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

interface RawLogicalLine {
	raw: string;
	start: number;
	end: number;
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
		value: raw.slice(i + 1),
		start,
		end,
	};
}

interface OpenComponent {
	name: string;
	properties: IcsLine[];
	children: IcsComponent[];
	beginLine: IcsLine;
}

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
			stack.push({ name: line.value.toUpperCase(), properties: [], children: [], beginLine: line });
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
				beginLine: top.beginLine,
				endLine: line,
				start: top.beginLine.start,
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
