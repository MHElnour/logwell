import { unixLineEnds } from "../text";

// A small, strict reader for the XML a calendar server answers with. Pure. Anything that is not whole, well-formed XML
// is null: a web page or an answer that was cut off is never read as a short list.

export interface XmlElement {
	/** The name without its prefix. */
	name: string;
	attributes: ReadonlyMap<string, string>;
	children: XmlElement[];
	/** The text directly in the element. */
	text: string;
}

interface OpenElement {
	rawName: string;
	element: XmlElement;
	textParts: string[];
}

const ENTITY_PAIRS: readonly (readonly [string, string])[] = [
	["&", "amp"],
	["<", "lt"],
	[">", "gt"],
	['"', "quot"],
	["'", "apos"],
];
const ESCAPE_MAP: ReadonlyMap<string, string> = new Map(ENTITY_PAIRS.map(([ch, name]) => [ch, `&${name};`]));
const ENTITY_MAP: ReadonlyMap<string, string> = new Map(ENTITY_PAIRS.map(([ch, name]) => [name, ch]));
const ESCAPE_RE = /[&<>"']/gu;
const QNAME_RE = /[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?/yu;
const DEC_RE = /^\d+$/u;
const HEX_RE = /^[0-9A-Fa-f]+$/u;

function stripPrefix(name: string): string {
	const colon = name.indexOf(":");
	return colon === -1 ? name : name.slice(colon + 1);
}

function isSpace(code: number): boolean {
	return code === 32 || code === 9 || code === 10;
}

function isXmlCodePoint(cp: number): boolean {
	return cp === 0x09 || cp === 0x0a || cp === 0x0d || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
}

function decodeEntity(ref: string): string | null {
	if (ref.startsWith("#")) {
		const isHex = ref.startsWith("#x");
		const digits = ref.slice(isHex ? 2 : 1);
		if (!(isHex ? HEX_RE : DEC_RE).test(digits)) return null;
		const cp = parseInt(digits, isHex ? 16 : 10);
		return isXmlCodePoint(cp) ? String.fromCodePoint(cp) : null;
	}
	return ENTITY_MAP.get(ref) ?? null;
}

/** Replaces the five named entities and numeric character references; null on any bare "&" or invalid reference. */
function decodeEntities(raw: string): string | null {
	let amp = raw.indexOf("&");
	if (amp === -1) return raw;
	const parts: string[] = [];
	let start = 0;
	while (amp !== -1) {
		const semi = raw.indexOf(";", amp + 1);
		if (semi === -1) return null;
		const decoded = decodeEntity(raw.slice(amp + 1, semi));
		if (decoded === null) return null;
		if (amp > start) parts.push(raw.slice(start, amp));
		parts.push(decoded);
		start = semi + 1;
		amp = raw.indexOf("&", start);
	}
	if (start < raw.length) parts.push(raw.slice(start));
	return parts.join("");
}

/** The one element the text holds, or null when the text is not whole, well-formed XML. */
export function readXml(source: string): XmlElement | null {
	const s = unixLineEnds(source.startsWith("\uFEFF") ? source.slice(1) : source);
	const len = s.length;
	let pos = 0;

	const skipSpace = (): boolean => {
		const start = pos;
		while (pos < len && isSpace(s.charCodeAt(pos))) pos++;
		return pos > start;
	};

	const readName = (): string | null => {
		QNAME_RE.lastIndex = pos;
		const m = QNAME_RE.exec(s);
		if (m === null) return null;
		pos = QNAME_RE.lastIndex;
		return m[0];
	};

	const stack: OpenElement[] = [];
	let root: XmlElement | null = null;

	while (pos < len) {
		if (s.charCodeAt(pos) !== 60) {
			const next = s.indexOf("<", pos);
			const end = next === -1 ? len : next;
			const rawText = s.slice(pos, end);
			pos = end;
			if (stack.length === 0) {
				for (let i = 0; i < rawText.length; i++) if (!isSpace(rawText.charCodeAt(i))) return null;
				continue;
			}
			if (rawText.includes("]]>")) return null;
			const decoded = decodeEntities(rawText);
			if (decoded === null) return null;
			stack[stack.length - 1]!.textParts.push(decoded);
			continue;
		}

		if (pos + 1 >= len) return null;
		const second = s.charCodeAt(pos + 1);

		// Comment, CDATA, or disallowed declaration (DOCTYPE, ENTITY, ...).
		if (second === 33) {
			if (s.startsWith("<!--", pos)) {
				const dash = s.indexOf("--", pos + 4);
				if (dash === -1 || s.charCodeAt(dash + 2) !== 62) return null;
				pos = dash + 3;
				continue;
			}
			if (s.startsWith("<![CDATA[", pos)) {
				if (stack.length === 0) return null;
				const end = s.indexOf("]]>", pos + 9);
				if (end === -1) return null;
				stack[stack.length - 1]!.textParts.push(s.slice(pos + 9, end));
				pos = end + 3;
				continue;
			}
			return null;
		}

		// Processing instruction (including the XML declaration at the start).
		if (second === 63) {
			const piStart = pos;
			pos += 2;
			const target = readName();
			if (target === null) return null;
			if (target.toLowerCase() === "xml" && piStart !== 0) return null;
			if (!s.startsWith("?>", pos) && !skipSpace()) return null;
			const end = s.indexOf("?>", pos);
			if (end === -1) return null;
			pos = end + 2;
			continue;
		}

		// Closing tag.
		if (second === 47) {
			pos += 2;
			const rawName = readName();
			if (rawName === null) return null;
			skipSpace();
			if (pos >= len || s.charCodeAt(pos) !== 62) return null;
			pos++;
			const top = stack.pop();
			if (top === undefined || top.rawName !== rawName) return null;
			top.element.text = top.textParts.join("");
			continue;
		}

		// Opening or self-closing tag.
		if (stack.length === 0 && root !== null) return null;
		pos++;
		const rawName = readName();
		if (rawName === null) return null;

		const attrs = new Map<string, string>();
		const seenAttrs = new Set<string>();
		let selfClosing = false;

		while (true) {
			const spaced = skipSpace();
			if (pos >= len) return null;
			const ch = s.charCodeAt(pos);
			if (ch === 62) {
				pos++;
				break;
			}
			if (ch === 47 && s.charCodeAt(pos + 1) === 62) {
				selfClosing = true;
				pos += 2;
				break;
			}
			if (!spaced) return null;
			const rawAttr = readName();
			if (rawAttr === null || seenAttrs.has(rawAttr)) return null;
			seenAttrs.add(rawAttr);
			skipSpace();
			if (pos >= len || s.charCodeAt(pos) !== 61) return null;
			pos++;
			skipSpace();
			if (pos >= len) return null;
			const quote = s.charAt(pos);
			if (quote !== '"' && quote !== "'") return null;
			pos++;
			const qEnd = s.indexOf(quote, pos);
			if (qEnd === -1) return null;
			const rawVal = s.slice(pos, qEnd);
			if (rawVal.includes("<")) return null;
			const decodedVal = decodeEntities(rawVal);
			if (decodedVal === null) return null;
			attrs.set(stripPrefix(rawAttr), decodedVal);
			pos = qEnd + 1;
		}

		const element: XmlElement = { name: stripPrefix(rawName), attributes: attrs, children: [], text: "" };
		const parent = stack[stack.length - 1];
		if (parent === undefined) root = element;
		else parent.element.children.push(element);
		if (!selfClosing) stack.push({ rawName, element, textParts: [] });
	}

	return stack.length === 0 ? root : null;
}

/** Text as it is written inside an element. */
export function escapeXml(text: string): string {
	return text.replace(ESCAPE_RE, (ch) => ESCAPE_MAP.get(ch) ?? ch);
}
