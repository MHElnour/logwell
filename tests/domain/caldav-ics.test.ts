import { describe, expect, it } from "vitest";
import { updatedEvent } from "../../src/domain/caldav/event";
import { applyTextEdits, cleanIcsText, escapeIcsText, formatIcsLine, parseIcs, splitRawIcsLines, unescapeIcsText } from "../../src/domain/caldav/ics";
import { elapsed } from "../perf/measure";
import { day, makeTask } from "../persistence/fixtures";

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

describe("iCalendar text escaping and raw line splitting", () => {
	it("strips forbidden control characters while keeping tab and normalized line breaks", () => {
		expect(cleanIcsText("a\u0000b\u0007c\u000bd\u001fe\u007ff\tg\r\nh\ri")).toBe("abcdef\tg\nh\ni");
	});

	it("escapes backslashes, semicolons, commas, control characters and all line endings", () => {
		expect(escapeIcsText("a\\b;c,d\u0007\ne\r\nf\rg")).toBe("a\\\\b\\;c\\,d\\ne\\nf\\ng");
	});

	it("unescapes escaped characters, including uppercase \\N, without misreading \\\\n", () => {
		expect(unescapeIcsText("a\\\\b\\;c\\,d\\ne\\Nf")).toBe("a\\b;c,d\ne\nf");
		expect(unescapeIcsText("C:\\\\new")).toBe("C:\\new");
	});

	it("splits raw text on unescaped \\n and \\N while preserving separators, \\\\n, other escapes and a trailing backslash", () => {
		expect(splitRawIcsLines("")).toEqual([{ text: "", sep: "" }]);
		expect(splitRawIcsLines('say \\"hi\\" 10\\:30\\NC:\\\\new\\nnext')).toEqual([
			{ text: 'say \\"hi\\" 10\\:30', sep: "\\N" },
			{ text: "C:\\\\new", sep: "\\n" },
			{ text: "next", sep: "" },
		]);
		expect(splitRawIcsLines("C:\\\\\\nnext")).toEqual([
			{ text: "C:\\\\", sep: "\\n" },
			{ text: "next", sep: "" },
		]);
		expect(splitRawIcsLines("abc\\")).toEqual([{ text: "abc\\", sep: "" }]);
		expect(splitRawIcsLines("a\\n")).toEqual([
			{ text: "a", sep: "\\n" },
			{ text: "", sep: "" },
		]);
	});
});

describe("line formatting and folding", () => {
	it("writes short lines with CRLF and quotes parameter values only when needed", () => {
		expect(formatIcsLine("SUMMARY", "Hello")).toBe("SUMMARY:Hello\r\n");
		expect(formatIcsLine("DTSTART", "20270105", { VALUE: "DATE" })).toBe("DTSTART;VALUE=DATE:20270105\r\n");
		expect(formatIcsLine("ORGANIZER", "mailto:a@example.com", { CN: "Lee; Ann: Office" })).toBe(
			'ORGANIZER;CN="Lee; Ann: Office":mailto:a@example.com\r\n',
		);
	});

	it("folds at 75 UTF-8 bytes without splitting multi-byte characters or surrogate pairs", () => {
		const exact75 = "A".repeat(75 - "SUMMARY:".length);
		expect(formatIcsLine("SUMMARY", exact75)).toBe(`SUMMARY:${exact75}\r\n`);

		const samples = [
			"A".repeat(180),
			`${"a".repeat(65)}üüüüüüüüüü`,
			`${"a".repeat(65)}日本語日本語日本語日本語`,
			`${"a".repeat(64)}😀👩‍👩‍👧😀👩‍👩‍👧😀👩‍👩‍👧`.repeat(2),
		];
		for (const sample of samples) {
			const formatted = formatIcsLine("SUMMARY", sample);
			expect(formatted.endsWith("\r\n")).toBe(true);
			expect(formatted).not.toContain("\uFFFD");
			const physical = formatted.slice(0, -2).split("\r\n");
			expect(physical.length).toBeGreaterThan(1);
			for (const line of physical) expect(utf8Bytes(line)).toBeLessThanOrEqual(75);
			const parsed = parseIcs(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n${formatted}END:VEVENT\r\nEND:VCALENDAR\r\n`);
			expect(parsed.ok).toBe(true);
			if (parsed.ok) expect(parsed.calendar.children[0]?.properties[0]?.value).toBe(sample);
		}
	});
});

describe("changing a line keeps its parameters as written", () => {
	const task = makeTask("t1", { title: "New", scheduled: day("2027-01-05"), deadline: day("2027-01-09") });

	it.each<[string, string, string]>([
		["a quoted part before a comma", 'SUMMARY;X="a",b:Old', 'SUMMARY;X="a",b:New'],
		["one name twice", "SUMMARY;X=a;X=b:Old", "SUMMARY;X=a;X=b:New"],
		["lower-case names", "SUMMARY;language=de:Old", "SUMMARY;language=de:New"],
		["quotes that are not needed", 'SUMMARY;CN="Ann":Old', 'SUMMARY;CN="Ann":New'],
		["a fold inside the parameters", 'SUMMARY;X="a: \r\n b":Old', 'SUMMARY;X="a: b":New'],
		["on the description too", 'DESCRIPTION;x="a",b;x=c:Old', 'DESCRIPTION;x="a",b;x=c:Deadline: 9 January\\nOld'],
	])("%s", (_name, line, expected) => {
		const source = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART;VALUE=DATE:20270105\r\n${line}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
		const out = updatedEvent(source, task, "2027-01-02T09:00:00.000Z");
		expect(out?.replace(/\r\n /gu, "").split("\r\n")).toContain(expected);
	});
});

describe("parsing iCalendar structure", () => {
	it("handles BOM, LF endings, space/tab folds, lowercase names, underscores and quoted parameters", () => {
		const text = [
			"\uFEFFbegin:vcalendar",
			"version:2.0",
			"begin:vevent",
			"x-app_name:1",
			'organizer;cn="Lee; Ann: Office":mailto:ann@example.com',
			"summary:Call",
			"\t the",
			"  bank",
			"begin:valarm",
			"summary:Alarm",
			"end:valarm",
			"end:vevent",
			"end:vcalendar",
			"",
		].join("\n");

		const res = parseIcs(text);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.calendar.name).toBe("VCALENDAR");
		expect(res.calendar.children).toHaveLength(1);
		const vevent = res.calendar.children[0]!;
		expect(vevent.name).toBe("VEVENT");
		expect(vevent.children.map((c) => c.name)).toEqual(["VALARM"]);
		expect(vevent.properties.map((p) => p.name)).toEqual(["X-APP_NAME", "ORGANIZER", "SUMMARY"]);
		expect(vevent.properties[1]?.params.get("CN")).toBe("Lee; Ann: Office");
		expect(vevent.properties[1]?.value).toBe("mailto:ann@example.com");
		expect(vevent.properties[2]?.value).toBe("Call the bank");
	});

	it("records exact spans for folded properties and components so edits preserve untouched bytes", () => {
		const source = [
			"BEGIN:VCALENDAR",
			"VERSION:2.0",
			"BEGIN:VEVENT",
			"LOCATION:Room 4,",
			"  custom fold",
			"SUMMARY:Old",
			"END:VEVENT",
			"END:VCALENDAR",
			"",
		].join("\r\n");

		const res = parseIcs(source);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		const vevent = res.calendar.children[0]!;
		const loc = vevent.properties[0]!;
		const sum = vevent.properties[1]!;
		expect(source.slice(loc.start, loc.end)).toBe("LOCATION:Room 4,\r\n  custom fold\r\n");
		expect(applyTextEdits(source, [])).toBe(source);
		const edited = applyTextEdits(source, [
			{ start: sum.start, end: sum.end, text: "SUMMARY:New\r\n" },
			{ start: vevent.endLine.start, end: vevent.endLine.start, text: "SEQUENCE:1\r\n" },
			{ start: vevent.endLine.start, end: vevent.endLine.start, text: "DTSTAMP:20261227T120000Z\r\n" },
		]);
		expect(edited).toContain("LOCATION:Room 4,\r\n  custom fold\r\n");
		expect(edited).toContain("SUMMARY:New\r\nSEQUENCE:1\r\nDTSTAMP:20261227T120000Z\r\nEND:VEVENT\r\n");
	});

	it.each<[string, string]>([
		["empty text", ""],
		["fold with no preceding line", " folded\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"],
		["missing colon", "BEGIN:VCALENDAR\r\nSUMMARY\r\nEND:VCALENDAR\r\n"],
		["invalid property name", "BEGIN:VCALENDAR\r\nBAD NAME:1\r\nEND:VCALENDAR\r\n"],
		["parameter without equals", "BEGIN:VCALENDAR\r\nDTSTART;TZID:20270105\r\nEND:VCALENDAR\r\n"],
		["unclosed quoted parameter", 'BEGIN:VCALENDAR\r\nDTSTART;TZID="Europe/Berlin:20270105\r\nEND:VCALENDAR\r\n'],
		["invalid BEGIN name", "BEGIN:BAD NAME\r\nEND:BAD NAME\r\n"],
		["mismatched END", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n"],
		["unclosed component", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n"],
		["property outside component", "UID:1\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"],
		["non-VCALENDAR root", "BEGIN:VEVENT\r\nUID:1\r\nEND:VEVENT\r\n"],
		["two VCALENDAR roots", "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"],
	])("rejects malformed input: %s", (_name, input) => {
		expect(parseIcs(input).ok).toBe(false);
	});

	it("handles 200 KB of text without line breaks well under a second", () => {
		const bigGarbage = "x".repeat(200_000);
		const bigQuoted = `BEGIN:VCALENDAR\r\nSUMMARY;CN="${"a".repeat(200_000)}`;
		const bigValue = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:${"a".repeat(200_000)}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

		const ms = elapsed(() => {
			expect(parseIcs(bigGarbage).ok).toBe(false);
			expect(parseIcs(bigQuoted).ok).toBe(false);
			const parsed = parseIcs(bigValue);
			expect(parsed.ok).toBe(true);
			if (parsed.ok) expect(parsed.calendar.children[0]?.properties[0]?.value.length).toBe(200_000);
		});
		expect(ms).toBeLessThan(500);
	});
});
