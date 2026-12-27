import { describe, expect, it } from "vitest";
import { newEvent, readEvent } from "../../src/domain/caldav/event";
import { parseIcs } from "../../src/domain/caldav/ics";
import { readXml } from "../../src/domain/caldav/xml";
import { makeTask, timed } from "../persistence/fixtures";
import { perfLog, timeBoth } from "./measure";

// #37: a calendar server can send any text. Each character is looked at a fixed number of times, so a very long line or
// zone name is read in time that grows with the text, not with its square.
//
// Four times the text takes about four times as long; with the square it would take sixteen times as long.
const GROWTH = 8;
// A flat allowance for timer noise on a fast short run.
const NOISE_MS = 2;

const event = newEvent(makeTask("t1", { scheduled: timed("2027-01-05T10:00", "Europe/Berlin") }), "u1", "2026-12-27T12:00:00.000Z");
const withZone = (zone: string): string => event.replace(/^DTSTART;TZID=[^:]*/mu, `DTSTART;TZID=${zone}`);
const withTitle = (title: string): string => event.replace(/^SUMMARY:.*/mu, `SUMMARY:${title}`);

describe("reading a long answer of a calendar server (#37)", () => {
	it.each<[string, (length: number) => string, (text: string) => boolean, boolean]>([
		["one line that is no calendar", (n) => "x".repeat(n), (text) => parseIcs(text).ok, false],
		["a quote that never closes", (n) => `BEGIN:VCALENDAR\r\nSUMMARY;CN="${"a".repeat(n)}`, (text) => parseIcs(text).ok, false],
		["a title on one line", (n) => withTitle("a".repeat(n)), (text) => readEvent(text, "Europe/Berlin").kind === "event", true],
		["a zone name with many parts", (n) => withZone(`${"a/".repeat(n / 2)}a`), (text) => readEvent(text, "Europe/Berlin").kind === "event", false],
		["XML with many elements", (n) => `<a>${"<b c='d'>e</b>".repeat(n / 15)}</a>`, (text) => readXml(text) !== null, true],
		["XML that opens many elements and closes none", (n) => "<a>".repeat(n / 3), (text) => readXml(text) !== null, false],
		["XML with a very long tag", (n) => `<a ${"b='c' ".repeat(n / 6)}`, (text) => readXml(text) !== null, false],
		["XML with spaces where a name should be", (n) => `<a${" ".repeat(n)}<`, (text) => readXml(text) !== null, false],
		["XML with many signs that start an entity", (n) => `<a>${"&".repeat(n)}</a>`, (text) => readXml(text) !== null, false],
	])("%s: 60,000 characters take well under 16 times as long as 15,000", (name, textOf, read, readable) => {
		const short = textOf(15_000);
		const longer = textOf(60_000);
		expect([read(short), read(longer)]).toEqual([readable, readable]);
		const { small, large } = timeBoth(() => read(short), () => read(longer));
		const report = `${small.toFixed(2)} ms -> ${large.toFixed(2)} ms`;
		perfLog(`calendar answer, ${name}, 15,000 -> 60,000 characters: ${report}`);
		expect(large, report).toBeLessThan(small * GROWTH + NOISE_MS);
	});
});
