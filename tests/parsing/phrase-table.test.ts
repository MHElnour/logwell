import { createHash } from "node:crypto";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { plainRule } from "../../src/domain/recurrence";
import { newRepeat } from "../../src/domain/repeatMoves";
import { dateSpecWallDate } from "../../src/domain/time";
import { MONTH_LONG, type RepeatRule, type WeekStart } from "../../src/domain/types";
import type { Chip, DateLocale, ParseResult, ParsedField } from "../../src/parsing/types";
import { blockingKinds, briefChips, CATEGORIES, chipLines, chipOf, dateSpecOf, deadlineOf, endOf, inZones, parseAt, recOf, scheduledOf, ZONES, type ParseOptions } from "./helpers";

// #12: the closed table of repeat phrases
// Quick Add reads, and the one home for "typed text to rule, start and end". Every row runs in New York, Berlin and
// Tokyo, in en and en-GB where a date is spelt. A phrase outside the table is never applied: it stays title text, or,
// as an `every …`, shows "Recurrence not supported yet". Wednesday 2026-10-07 10:00 in each zone unless a row says
// otherwise.

const LOCALES = ["en", "en-GB"] as const;
const NOTICE = "Recurrence not supported yet";
const USE = "Use as date?";
const ENDS_BEFORE = "Ends before its first date.";
const WEEKDAYS = "weekly:MO,TU,WE,TH,FR";
const DAILY = plainRule("daily");
const FRIDAYS: RepeatRule = { ...plainRule("weekly"), weekdays: ["FR"] };

/** A date spelt as the locale reads it: "Oct 12" in en, "12 Oct" in en-GB. */
const spelt = (locale: DateLocale, month: string, day: number): string => (locale === "en" ? `${month} ${day}` : `${day} ${month}`);
const applied = (r: ParseResult): string[] => r.chips.filter((c) => c.status === "applied").map((c) => `${c.kind}|${c.text}`);
const DATE_KINDS: readonly Chip["kind"][] = ["scheduled", "deadline", "repeatEnd"];

interface Row {
	in: string;
	title: string;
	/** The typed repeat as a ruleKey (see helpers.ts); absent means none. */
	rec?: string;
	s?: string;
	d?: string;
	/** "2026-12-01" (a date end) or "5x" (a count end); absent means no end. */
	end?: string;
	/** The chips that block saving, by kind. */
	blocking?: string[];
	/** Every chip as chipLine prints it, notices included; absent means not checked. */
	chips?: string[];
	/** Every chip as kind|status|text; absent means not checked. */
	brief?: string[];
	/** The date chips (scheduled, deadline, repeat end) as kind|status|text; absent means not checked. */
	dates?: string[];
	/** The first date of the series started from the reading on Wednesday 2026-10-07. */
	first?: string;
	/** "any" reads the row the same in en and en-GB. */
	locale?: DateLocale | "any";
	/** The local wall time of the reference instant. */
	local?: string;
	manual?: ParsedField[];
	/** The **Week starts on** setting; Monday when absent. */
	weekStart?: WeekStart;
	/** A start date picked by hand. */
	startDate?: string;
	/** A repeat picked by hand. */
	pickedRule?: RepeatRule;
	/** The planned duration in minutes, the list id, the section id and the priority; null means none, absent means not checked. */
	dur?: number | null;
	cat?: string | null;
	sec?: string | null;
	pri?: 1 | 2 | 3 | null;
	/** The existing tag keys and the new tag names; absent means not checked. */
	tags?: string[];
	nt?: string[];
	/** The vault's lists, sections and tags, in place of the test vault's. */
	vault?: Pick<ParseOptions, "categories" | "sections" | "tags">;
}

function check(row: Row, zone: string, locale: DateLocale = row.locale === "any" || row.locale === undefined ? "en" : row.locale): void {
	const r = parseAt(row.in, zone, { ...row.vault, locale, local: row.local, manual: row.manual, weekStart: row.weekStart, startDate: row.startDate, pickedRule: row.pickedRule });
	const because = `${JSON.stringify(row.in)} ${locale} ${zone}: ${briefChips(r).join(" ; ")}`;
	expect(r.title, because).toBe(row.title);
	expect(recOf(r), because).toBe(row.rec);
	expect(scheduledOf(r), because).toBe(row.s);
	expect(deadlineOf(r), because).toBe(row.d);
	expect(endOf(r), because).toBe(row.end);
	expect(blockingKinds(r), because).toEqual(row.blocking ?? []);
	const absent = <T>(v: T | null | undefined): T | undefined => v ?? undefined;
	if (row.dur !== undefined) expect(r.fields.plannedDurationMin, because).toBe(absent(row.dur));
	if (row.cat !== undefined) expect(r.fields.categoryId, because).toBe(absent(row.cat));
	if (row.sec !== undefined) expect(r.fields.sectionId, because).toBe(absent(row.sec));
	if (row.pri !== undefined) expect(r.fields.priority, because).toBe(absent(row.pri));
	if (row.tags !== undefined) expect(r.fields.tagKeys, because).toEqual(row.tags);
	if (row.nt !== undefined) expect(r.fields.newTags, because).toEqual(row.nt);
	if (row.chips !== undefined) expect(chipLines(r), because).toEqual(row.chips);
	if (row.brief !== undefined) expect(briefChips(r), because).toEqual(row.brief);
	if (row.dates !== undefined) expect(briefChips(r).filter((_, i) => DATE_KINDS.includes(r.chips[i]!.kind)), because).toEqual(row.dates);
	if (row.first !== undefined) {
		const { start } = newRepeat(r.fields.scheduled ?? null, r.fields.recurrence!, r.fields.recurrenceEnd, { today: "2026-10-07", zone, weekStart: "MO" });
		expect(dateSpecWallDate(start), because).toBe(row.first);
	}
	for (const chip of r.chips) expect(chip.text, because).toBe(row.in.slice(chip.span.start, chip.span.end));
}

/** Checks a row in every zone, and in both locales for a row read the same in either. */
function checkRow(row: Row): void {
	inZones((zone) => {
		if (row.locale === "any") for (const locale of LOCALES) check(row, zone, locale);
		else check(row, zone);
	});
}

/** The phrase is an `every …` Quick Add does not build: one unsupported chip with the notice, and nothing applied. */
function unsupported(input: string, zone: string, phrase = input.replace(/^Gym /u, "")): void {
	const r = parseAt(input, zone);
	const because = `${JSON.stringify(input)} ${zone}: ${briefChips(r).join(" ; ")}`;
	const repeats = r.chips.filter((c) => c.kind === "recurrence");
	expect(repeats.length, because).toBeGreaterThan(0);
	for (const c of repeats) expect([c.status, c.notice], because).toEqual(["unsupported", NOTICE]);
	expect(repeats[0]!.text, because).toBe(phrase);
	expect(applied(r), because).toEqual([]);
	expect(r.fields, because).toEqual({ tagKeys: [], newTags: [] });
	expect(r.title, because).toBe(input);
	expect(r.blocking, because).toEqual([]);
}

/** The phrase is plain title text: no repeat, nothing applied, the title whole. */
function titleText(input: string, zone: string): void {
	const r = parseAt(input, zone);
	const because = `${JSON.stringify(input)} ${zone}: ${briefChips(r).join(" ; ")}`;
	expect(r.chips.some((c) => c.kind === "recurrence" || c.kind === "repeatEnd"), because).toBe(false);
	expect(applied(r), because).toEqual([]);
	expect(r.fields, because).toEqual({ tagKeys: [], newTags: [] });
	expect(r.title, because).toBe(input);
}

describe("1. Repeat forms", () => {
	// Ranges of weekdays after `every`, `every week (on)` and `weekly (on)` are repeat-grammar.test.ts's.
	const rows: Row[] = [
		{ in: "Gym every day", title: "Gym", rec: "daily" },
		{ in: "Gym daily", title: "Gym", rec: "daily" },
		{ in: "Gym every morning", title: "Gym", rec: "daily" },
		{ in: "Gym every afternoon", title: "Gym", rec: "daily" },
		{ in: "Gym every evening", title: "Gym", rec: "daily" },
		{ in: "Gym every night", title: "Gym", rec: "daily" },
		{ in: "Gym every 3 days", title: "Gym", rec: "daily/3" },
		{ in: "Gym every other day", title: "Gym", rec: "daily/2" },
		{ in: "Gym every weekday", title: "Gym", rec: WEEKDAYS },
		{ in: "Gym every workday", title: "Gym", rec: WEEKDAYS },
		{ in: "Gym weekdays", title: "Gym", rec: WEEKDAYS },
		{ in: "Gym workdays", title: "Gym", rec: WEEKDAYS },
		{ in: "Gym every weekend", title: "Gym", rec: "weekly:SA,SU" },
		{ in: "Gym weekends", title: "Gym", rec: "weekly:SA,SU" },
		{ in: "Gym every week", title: "Gym", rec: "weekly" },
		{ in: "Gym weekly", title: "Gym", rec: "weekly" },
		{ in: "Gym every 2 weeks", title: "Gym", rec: "weekly/2" },
		{ in: "Gym every other week", title: "Gym", rec: "weekly/2" },
		{ in: "Gym fortnightly", title: "Gym", rec: "weekly/2" },
		{ in: "Gym every monday", title: "Gym", rec: "weekly:MO" },
		{ in: "Gym every mon", title: "Gym", rec: "weekly:MO" },
		{ in: "Gym mondays", title: "Gym", rec: "weekly:MO" },
		{ in: "Gym every other monday", title: "Gym", rec: "weekly/2:MO" },
		{ in: "Gym every mon, wed, fri", title: "Gym", rec: "weekly:MO,WE,FR" },
		{ in: "Gym every mon wed fri", title: "Gym", rec: "weekly:MO,WE,FR", chips: ["applied|recurrence|every mon wed fri|r=weekly:MO,WE,FR"] },
		{ in: "Gym every mon and fri", title: "Gym", rec: "weekly:MO,FR" },
		{ in: "Gym every mon & fri", title: "Gym", rec: "weekly:MO,FR" },
		{ in: "Gym weekly on mon, fri", title: "Gym", rec: "weekly:MO,FR" },
		{ in: "Gym weekly mon, fri", title: "Gym", rec: "weekly:MO,FR" },
		{ in: "Gym every week on mon, fri", title: "Gym", rec: "weekly:MO,FR" },
		{ in: "Gym mondays and fridays", title: "Gym", rec: "weekly:MO,FR" },
		{ in: "Gym every 2 weeks on mon, fri", title: "Gym", rec: "weekly/2:MO,FR" },
		{ in: "Gym every 2 weeks tuesday", title: "Gym", rec: "weekly/2:TU" },
		{ in: "Gym every other week on tue", title: "Gym", rec: "weekly/2:TU" },
		// weekday lists with plain spaces
		{ in: "Gym every mon wed and fri", title: "Gym", rec: "weekly:MO,WE,FR" },
		{ in: "Gym every Monday Wednesday", title: "Gym", rec: "weekly:MO,WE" },
		{ in: "Gym every monday friday", title: "Gym", rec: "weekly:MO,FR" },
		{ in: "Gym every sat sun", title: "Gym", rec: "weekly:SA,SU" },
		{ in: "Gym every mon wed fri at 7am", title: "Gym", rec: "weekly:MO,WE,FR@07:00" },
		{ in: "Gym every week on Monday", title: "Gym", rec: "weekly:MO" },
		{ in: "Gym every other week on tue thu", title: "Gym", rec: "weekly/2:TU,TH" },
		// more weekdays after `every other` or `every N weeks` are part of the repeat, never a date
		{ in: "Trash every other monday and wednesday", title: "Trash", rec: "weekly/2:MO,WE" },
		{ in: "Trash every other monday wed", title: "Trash", rec: "weekly/2:MO,WE" },
		{ in: "Gym every week monday", title: "Gym", rec: "weekly:MO" },
		// a range of weekdays is every weekday from the first to the last, round the week
		{ in: "Gym every tuesday to thursday", title: "Gym", rec: "weekly:TU,WE,TH" },
		{ in: "Gym every other fri-mon", title: "Gym", rec: "weekly/2:MO,FR,SA,SU" },
		{ in: "Gym every 2 weeks on mon-wed at 9am", title: "Gym", rec: "weekly/2:MO,TU,WE@09:00" },
		// `sat` and `sun` continue a space-joined list only at the end of the text; the full names always do
		{ in: "Apply every monday sun cream", title: "Apply sun cream", rec: "weekly:MO" },
		{ in: "Gym every monday sat exam prep", title: "Gym sat exam prep", rec: "weekly:MO" },
		{ in: "Gym every mon wed sat", title: "Gym", rec: "weekly:MO,WE,SA" },
		{ in: "Mow lawn every saturday sun", title: "Mow lawn", rec: "weekly:SA,SU" },
		{ in: "Gym every mon sat at 9am", title: "Gym", rec: "weekly:MO,SA@09:00" },
		{ in: "Gym every saturday sunday mornings", title: "Gym mornings", rec: "weekly:SA,SU" },
		{ in: "Gym every mon, sat and stretch", title: "Gym and stretch", rec: "weekly:MO,SA" },
		// no stray `on` or comma in the title
		{ in: "Gym on mondays", title: "Gym", rec: "weekly:MO" },
		{ in: "Party on the last friday of the month", title: "Party", rec: "monthly:FR#-1" },
		{ in: "Practice daily, for 10 times", title: "Practice", rec: "daily", end: "10x" },
		{ in: "Pay every month", title: "Pay", rec: "monthly" },
		{ in: "Pay monthly", title: "Pay", rec: "monthly" },
		{ in: "Pay every 3 months", title: "Pay", rec: "monthly/3" },
		{ in: "Pay every other month", title: "Pay", rec: "monthly/2" },
		{ in: "Pay quarterly", title: "Pay", rec: "monthly/3" },
		{ in: "Pay every quarter", title: "Pay", rec: "monthly/3" },
		{ in: "Pay every 15th", title: "Pay", rec: "monthly:d15" },
		{ in: "Pay every 1st of the month", title: "Pay", rec: "monthly:d1" },
		{ in: "Pay every 22nd of each month", title: "Pay", rec: "monthly:d22" },
		{ in: "Pay every month on the 15th", title: "Pay", rec: "monthly:d15" },
		{ in: "Pay every month on 15", title: "Pay", rec: "monthly:d15" },
		{ in: "Pay monthly on the 15th", title: "Pay", rec: "monthly:d15" },
		{ in: "Pay monthly on day 15", title: "Pay", rec: "monthly:d15" },
		{ in: "Pay on the 15th of every month", title: "Pay", rec: "monthly:d15" },
		{ in: "Pay the 15th of each month", title: "Pay", rec: "monthly:d15" },
		{ in: "Pay rent monthly on the 1st", title: "Pay rent", rec: "monthly:d1" },
		{ in: "Pay every last day of the month", title: "Pay", rec: "monthly:last" },
		{ in: "Pay monthly on the last day", title: "Pay", rec: "monthly:last" },
		{ in: "Pay last day of the month", title: "Pay", rec: "monthly:last" },
		{ in: "Pay last day of every month", title: "Pay", rec: "monthly:last" },
		{ in: "Gym every first friday", title: "Gym", rec: "monthly:FR#1" },
		{ in: "Gym every second friday", title: "Gym", rec: "monthly:FR#2" },
		{ in: "Gym every third friday", title: "Gym", rec: "monthly:FR#3" },
		{ in: "Gym every fourth friday", title: "Gym", rec: "monthly:FR#4" },
		{ in: "Gym every last friday", title: "Gym", rec: "monthly:FR#-1" },
		{ in: "Gym every 1st friday", title: "Gym", rec: "monthly:FR#1" },
		{ in: "Gym every 2nd friday", title: "Gym", rec: "monthly:FR#2" },
		{ in: "Gym every 3rd friday", title: "Gym", rec: "monthly:FR#3" },
		{ in: "Gym every 4th friday", title: "Gym", rec: "monthly:FR#4" },
		{ in: "Gym every 2nd friday of the month", title: "Gym", rec: "monthly:FR#2" },
		{ in: "Gym last friday of the month", title: "Gym", rec: "monthly:FR#-1" },
		// the Nth weekday of the month, with or without `every`
		{ in: "Report last Friday of the month", title: "Report", rec: "monthly:FR#-1", chips: ["applied|recurrence|last Friday of the month|r=monthly:FR#-1"] },
		{ in: "Report the 2nd Tuesday of every month", title: "Report", rec: "monthly:TU#2" },
		{ in: "Last Friday of the month report", title: "report", rec: "monthly:FR#-1" },
		{ in: "Report every first monday of each month", title: "Report", rec: "monthly:MO#1" },
		{ in: "Gym every year", title: "Gym", rec: "yearly" },
		{ in: "Gym yearly", title: "Gym", rec: "yearly" },
		{ in: "Gym annually", title: "Gym", rec: "yearly" },
		{ in: "Gym every 2 years", title: "Gym", rec: "yearly/2" },
		{ in: "Gym every other year", title: "Gym", rec: "yearly/2" },
		{ in: "Taxes every year", title: "Taxes", rec: "yearly", chips: ["applied|recurrence|every year|r=yearly"] },
		{ in: "Gym every 999 days", title: "Gym", rec: "daily/999" },
		// day parts: a plain daily repeat, no time
		{ in: "Yoga every morning", title: "Yoga", rec: "daily", chips: ["applied|recurrence|every morning|r=daily"] },
		{ in: "Brush teeth every night", title: "Brush teeth", rec: "daily" },
		// bare repeat words at the end of the text, after title text
		{ in: "Sync weekly", title: "Sync", rec: "weekly" },
		{ in: "Clean fortnightly", title: "Clean", rec: "weekly/2" },
		{ in: "Bills monthly", title: "Bills", rec: "monthly" },
		{ in: "Taxes annually", title: "Taxes", rec: "yearly" },
		{ in: "Standup weekdays", title: "Standup", rec: WEEKDAYS },
		{ in: "Hike weekends", title: "Hike", rec: "weekly:SA,SU" },
		{ in: "Sync weekly @Study", title: "Sync", rec: "weekly" },
		{ in: "Stretch daily tomorrow", title: "Stretch", rec: "daily", s: "2026-10-08" },
		// text that only looks like a repeat stays text
		{ in: "Read every chapter", title: "Read every chapter", chips: [] },
		{ in: "Do it every time", title: "Do it every time", chips: [] },
		{ in: "Monthly report draft", title: "Monthly report draft", chips: [] },
		{ in: "@Study daily", title: "daily" },
		{ in: "Shop for 5 apples", title: "Shop for 5 apples", chips: [] },
		{ in: "Read every day 20 pages", title: "Read 20 pages", rec: "daily" },
		// yearly on a date: the date is the start, Feb 29 the next leap day or the year typed
		{ in: "Birthday every year on Feb 29 2032", title: "Birthday", rec: "yearly", s: "2032-02-29" },
		{ in: "Birthday every year on 02/29", title: "Birthday", rec: "yearly", s: "2028-02-29" },
		{ in: "Birthday every year on 29/02", locale: "en-GB", title: "Birthday", rec: "yearly", s: "2028-02-29" },
		{ in: "Birthday every year on the 29th of February", title: "Birthday", rec: "yearly", s: "2028-02-29" },
	];
	it.each(rows)("#12: $in", (row) => checkRow(row));

	it.each<Row>([
		{ in: "Report every month on the last day of month", title: "Report", rec: "monthly:last", brief: ["recurrence|applied|every month on the last day of month"] },
		{ in: "Report every 2 months on the last day of month", title: "Report", rec: "monthly/2:last" },
		{ in: "Report monthly on the last day of month", title: "Report", rec: "monthly:last", brief: ["recurrence|applied|monthly on the last day of month"] },
		{ in: "Report every month on the last day of month at 9am", title: "Report", rec: "monthly:last@09:00" },
		// with `the`
		{ in: "Report every month on the last day of the month", title: "Report", rec: "monthly:last", brief: ["recurrence|applied|every month on the last day of the month"] },
		{ in: "Report every 2 months on the last day of the month", title: "Report", rec: "monthly/2:last" },
		{ in: "Report every month on the last day of the month at 9am", title: "Report", rec: "monthly:last@09:00", brief: ["recurrence|applied|every month on the last day of the month at 9am"] },
		// without `of month`, as before
		{ in: "Report every month on the last day", title: "Report", rec: "monthly:last" },
		// without `the`, and without `on`
		{ in: "Pay rent every month on last day of month", local: "2026-11-10T10:00", title: "Pay rent", rec: "monthly:last", brief: ["recurrence|applied|every month on last day of month"] },
		{ in: "Pay rent every month last day of month", local: "2026-11-10T10:00", title: "Pay rent", rec: "monthly:last", brief: ["recurrence|applied|every month last day of month"] },
		{ in: "Pay rent every month on last day of the month", title: "Pay rent", rec: "monthly:last" },
		{ in: "Pay rent every month last day of the month", title: "Pay rent", rec: "monthly:last" },
		{ in: "Pay rent every 2 months last day of month at 9am", title: "Pay rent", rec: "monthly/2:last@09:00" },
		{ in: "Pay rent monthly on last day of month", title: "Pay rent", rec: "monthly:last" },
		// the last day of a month by its name is the first date, as before
		{ in: "Pay rent every month last day of March", title: "Pay rent", rec: "monthly", s: "2027-03-31" },
	])("#324: the last day of month as the day of a monthly repeat: $in", (row) => checkRow(row));

	it("#12: the Nth weekday of each or every month, anywhere in the text; of the month alone stays text", () => {
		const days = { monday: "MO", tuesday: "TU", friday: "FR", sunday: "SU" } as const;
		const nth = { "1st": 1, first: 1, "2nd": 2, second: 2, "3rd": 3, third: 3, "4th": 4, fourth: 4, last: -1 } as const;
		inZones((zone) => {
			for (const [ord, n] of Object.entries(nth)) {
				for (const [day, code] of Object.entries(days)) {
					for (const each of ["each", "every"]) check({ in: `Report the ${ord} ${day} of ${each} month`, title: "Report", rec: `monthly:${code}#${n}` }, zone);
					if (ord === "last") continue;
					const input = `Report the ${ord} ${day} of the month review`;
					const r = parseAt(input, zone);
					expect(r.chips.some((c) => c.kind === "recurrence"), `${input} ${zone}`).toBe(false);
					expect(r.title, `${input} ${zone}`).toContain(`the ${ord}`);
				}
			}
		});
	});

	it("#12: every year on <date>, yearly on <date>, annually on <date> start on that date", () => {
		inZones((zone) => {
			for (const locale of LOCALES) {
				const may5 = spelt(locale, "May", 5);
				for (const form of ["every year on", "yearly on", "annually on"]) {
					check({ in: `Bday ${form} ${may5}`, title: "Bday", rec: "yearly", s: "2027-05-05" }, zone, locale);
				}
				check({ in: `Bday every year on ${spelt(locale, "Feb", 29)}`, title: "Bday", rec: "yearly", s: "2028-02-29" }, zone, locale);
			}
		});
	});

	it("#12: N is 1 to 999 in digits; number words are not read", () => {
		inZones((zone) => {
			unsupported("Gym every 0 days", zone);
			unsupported("Gym every 1000 days", zone);
			unsupported("Gym every two weeks", zone);
		});
	});

	it("#12: a bare word counts only when its phrase ends the text", () => {
		inZones((zone) => {
			titleText("Daily standup", zone);
			titleText("Weekly review", zone);
			titleText("Gym daily with Ann", zone);
			titleText("Mondays are hard", zone);
			check({ in: "Stretch daily", title: "Stretch", rec: "daily", chips: ["applied|recurrence|daily|r=daily"] }, zone);
			check({ in: "Stretch daily at 7am", title: "Stretch", rec: "daily@07:00" }, zone);
			check({ in: "Pills daily until Dec 1", title: "Pills", rec: "daily", end: "2026-12-01" }, zone);
			check({ in: "Pills daily starting Oct 12", title: "Pills", rec: "daily", s: "2026-10-12" }, zone);
		});
		// "Daily standup" keeps its title and its date.
		check({ in: "Daily standup tomorrow", title: "Daily standup", s: "2026-10-08" }, "America/New_York");
	});
});

describe("2. Time", () => {
	it.each([
		{ in: "Gym every monday at 9am", title: "Gym", rec: "weekly:MO@09:00" },
		{ in: "Gym every monday at 7:30pm", title: "Gym", rec: "weekly:MO@19:30" },
		{ in: "Gym every day at noon", title: "Gym", rec: "daily@12:00" },
		{ in: "Gym every day at 17:00", title: "Gym", rec: "daily@17:00" },
		{ in: "Pay monthly on the 1st at 9am", title: "Pay", rec: "monthly:d1@09:00" },
		{ in: "Gym mondays at 6pm", title: "Gym", rec: "weekly:MO@18:00" },
	])("#12: $in", (row) => checkRow(row));

	it("#12: an unclear hour is a choice; nothing applies until it is chosen, and saving waits for it", () => {
		inZones((zone) => {
			const r = parseAt("Gym every day at 7", zone);
			expect(briefChips(r), zone).toEqual(["recurrence|choice|every day at 7"]);
			expect(r.chips[0]!.alternatives!.map((a) => a.label), zone).toEqual(["07:00", "19:00"]);
			expect(r.fields.recurrence, zone).toBeUndefined();
			expect(r.blocking, zone).toEqual([r.chips[0]!.id]);
		});
	});

	it("#12: a repeat picked by hand wins: the typed hour's choice is a replacement and never blocks saving", () => {
		inZones((zone) => {
			const r = parseAt("Gym every day at 7", zone, { manual: ["recurrence"] });
			expect(r.chips[0], zone).toMatchObject({ kind: "recurrence", status: "choice", notice: "Replace repeat?" });
			expect(r.blocking, zone).toEqual([]);
		});
	});
});

describe("3. Start", () => {
	it.each<Row>([
		{ in: "Gym every Monday starting next week", title: "Gym", rec: "weekly:MO", s: "2026-10-14" },
		{ in: "Gym every day starting on Oct 10", title: "Gym", rec: "daily", s: "2026-10-10" },
		// A weekly repeat with picked weekdays starts on its first such weekday on or after its start (today, or the
		// typed date): `every 2 weeks on Monday` typed on a Wednesday first falls on the coming Monday.
		{ in: "Pay the bank every 2 weeks on Monday", title: "Pay the bank", rec: "weekly/2:MO", first: "2026-10-12" },
		{ in: "Pay the bank every other monday", title: "Pay the bank", rec: "weekly/2:MO", first: "2026-10-12" },
		{ in: "Pay the bank every 2 weeks monday", title: "Pay the bank", rec: "weekly/2:MO", first: "2026-10-12" },
		{ in: "Cleaners every other week on friday", title: "Cleaners", rec: "weekly/2:FR", first: "2026-10-09" },
		{ in: "Review every 2 weeks on tue, thu", title: "Review", rec: "weekly/2:TU,TH", first: "2026-10-08" },
		{ in: "Gym every 3 weeks on mon-wed", title: "Gym", rec: "weekly/3:MO,TU,WE", first: "2026-10-07" },
		{ in: "Gym every monday", title: "Gym", rec: "weekly:MO", first: "2026-10-12" },
		{ in: "Gym every week on monday", title: "Gym", rec: "weekly:MO", first: "2026-10-12" },
		{ in: "Pay the bank every 2 weeks on Monday starting Oct 14", title: "Pay the bank", rec: "weekly/2:MO", s: "2026-10-14", first: "2026-10-19" },
	])("#12: $in", (row) => checkRow(row));

	it("#12: starting, from, beginning, on and a bare date after the form", () => {
		inZones((zone) => {
			for (const locale of LOCALES) {
				const oct12 = spelt(locale, "Oct", 12);
				const oct15 = spelt(locale, "Oct", 15);
				check({ in: `Gym every day starting ${oct12}`, title: "Gym", rec: "daily", s: "2026-10-12" }, zone, locale);
				check({ in: `Gym every day from ${oct12}`, title: "Gym", rec: "daily", s: "2026-10-12" }, zone, locale);
				check({ in: `Gym every day beginning ${oct12}`, title: "Gym", rec: "daily", s: "2026-10-12" }, zone, locale);
				check({ in: `Pay every month on ${oct15}`, title: "Pay", rec: "monthly", s: "2026-10-15" }, zone, locale);
				check({ in: `Gym every day ${oct12}`, title: "Gym", rec: "daily", s: "2026-10-12" }, zone, locale);
				check({ in: `Gym every day, ${oct12}`, title: "Gym", rec: "daily", s: "2026-10-12" }, zone, locale);
				check({ in: `Pay every month ${oct15}`, title: "Pay", rec: "monthly", s: "2026-10-15" }, zone, locale);
				check({ in: "Gym every day starting monday", title: "Gym", rec: "daily", s: "2026-10-12" }, zone, locale);
				check({ in: "Gym every day on monday", title: "Gym", rec: "daily", s: "2026-10-12" }, zone, locale);
			}
		});
	});
});

describe("4. End", () => {
	it.each<Row>([
		{ in: "Pills every day until Dec 1", title: "Pills", rec: "daily", end: "2026-12-01", chips: ["applied|recurrence|every day|r=daily", "applied|repeatEnd|until Dec 1"] },
		{ in: "Pills every day for 5 times", title: "Pills", rec: "daily", end: "5x", chips: ["applied|recurrence|every day|r=daily", "applied|repeatEnd|for 5 times"] },
		// A count needs `for`: a bare "5 times" is title text, as "3 times a day" is.
		{ in: "Pills every day 5 times", title: "Pills 5 times", rec: "daily" },
		{ in: "Gym every monday at 7am for 1 time", title: "Gym", rec: "weekly:MO@07:00", end: "1x" },
		{ in: "Pills every day for 5 days", title: "Pills", rec: "daily", end: "2026-10-11" },
		// N periods after the start: the day before the Nth period from the start
		{ in: "Gym every day for 2 weeks", title: "Gym", rec: "daily", end: "2026-10-20" },
		{ in: "Gym every Monday for 3 weeks", title: "Gym", rec: "weekly:MO", end: "2026-10-27" },
		{ in: "Pay every month for 6 months", title: "Pay", rec: "monthly", end: "2027-04-06" },
		{ in: "Pay every year for 2 years", title: "Pay", rec: "yearly", end: "2028-10-06" },
		{ in: "Gym every monday for 3 mondays", title: "Gym", rec: "weekly:MO", end: "2026-10-27" },
		{ in: "Gym every day for 10 days starting Oct 10", title: "Gym", rec: "daily", s: "2026-10-10", end: "2026-10-19" },
		{ in: "Pills every day until friday", title: "Pills", rec: "daily", end: "2026-10-09" },
		// Said on a Friday, `until friday` is next Friday, not today.
		{ in: "Pills every day until friday", local: "2026-10-09T10:00", title: "Pills", rec: "daily", end: "2026-10-16" },
		{ in: "Gym every Monday until Nov 30 starting Oct 12", title: "Gym", rec: "weekly:MO", s: "2026-10-12", end: "2026-11-30" },
		// elsewhere `for` stays a duration
		{ in: "Gym every day for 45m", title: "Gym", rec: "daily" },
		// An end must name a day: a month alone is no end, and stays the uncertain date it is.
		{ in: "Pills every day until march", title: "Pills until march", rec: "daily", brief: ["recurrence|applied|every day", "scheduled|suggestion|until march"] },
		// An end right after the first weekday is valid, as the series starts there.
		{ in: "Pay the bank every 2 weeks on Monday until Oct 14", title: "Pay the bank", rec: "weekly/2:MO", end: "2026-10-14" },
		{ in: "Pay the bank every 2 weeks on Monday until Oct 11", title: "Pay the bank until Oct 11", rec: "weekly/2:MO", blocking: ["repeatEnd"], dates: ["repeatEnd|invalid|until Oct 11"] },
		// An end that leaves no date, or comes before the first date, blocks saving.
		{ in: "Gym every friday until Oct 8", title: "Gym until Oct 8", rec: "weekly:FR", blocking: ["repeatEnd"], chips: ["applied|recurrence|every friday|r=weekly:FR", `invalid|repeatEnd|until Oct 8|n=${ENDS_BEFORE}`] },
		{ in: "Pills every day for 0 times", title: "Pills for 0 times", rec: "daily", blocking: ["repeatEnd"], chips: ["applied|recurrence|every day|r=daily", "invalid|repeatEnd|for 0 times|n=End after 1 to 999 times."] },
		{ in: "Read daily for 1000 times", title: "Read for 1000 times", rec: "daily", blocking: ["repeatEnd"], chips: ["applied|recurrence|daily|r=daily", "invalid|repeatEnd|for 1000 times|n=End after 1 to 999 times."] },
		{ in: "Birthday every year on Feb 29 ending Feb 28 2028", title: "Birthday ending Feb 28 2028", rec: "yearly", s: "2028-02-29", blocking: ["repeatEnd"], chips: ["applied|recurrence|every year on|r=yearly", "applied|scheduled|Feb 29", `invalid|repeatEnd|ending Feb 28 2028|n=${ENDS_BEFORE}`] },
		// `for N <periods>` anywhere after a repeat is its end, never part of a date; without a repeat nothing changes.
		{ in: "Gym every day starting Friday for 2 weeks", title: "Gym", rec: "daily", s: "2026-10-09", end: "2026-10-22" },
		{ in: "Gym every day for 2 weeks starting Friday", title: "Gym", rec: "daily", s: "2026-10-09", end: "2026-10-22" },
		{ in: "Gym every day from Friday for 2 weeks", title: "Gym", rec: "daily", s: "2026-10-09", end: "2026-10-22" },
		{ in: "Travel for 2 weeks", title: "Travel for 2 weeks", brief: [] },
		{ in: "Do it for 5 times", title: "Do it for 5 times", brief: [] },
		{ in: "Wait for 2 days", title: "Wait for 2 days", brief: [] },
		// `for N …` before the repeat stays title text, and is never read as a date.
		{ in: "Plan meals for 7 days every sunday", title: "Plan meals for 7 days", rec: "weekly:SU", brief: ["recurrence|applied|every sunday"] },
		{ in: "Plan meals for 7 days every sunday.", title: "Plan meals for 7 days", rec: "weekly:SU", brief: ["recurrence|applied|every sunday"] },
		{ in: "Pack for 3 days trip every friday", title: "Pack for 3 days trip", rec: "weekly:FR", brief: ["recurrence|applied|every friday"] },
		{ in: "Pack for 3 days daily", title: "Pack for 3 days", rec: "daily", brief: ["recurrence|applied|daily"] },
		// An end after the typed start date takes its comma and leaves the date text alone.
		{ in: "Taxes every year on April 15, for 3 times", title: "Taxes", rec: "yearly", s: "2027-04-15", end: "3x", brief: ["recurrence|applied|every year on", "scheduled|applied|April 15", "repeatEnd|applied|, for 3 times"] },
		{ in: "Taxes every year on April 15 for 5 years", title: "Taxes", rec: "yearly", s: "2027-04-15", end: "2032-04-14", brief: ["recurrence|applied|every year on", "scheduled|applied|April 15", "repeatEnd|applied|for 5 years"] },
		// The end typed before the start gives both; a yearless end before the typed start is the next such date after it.
		{ in: "Gym every day until Dec 1 starting Oct 12", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01" },
		{ in: "Gym every day until Oct 1 starting Oct 12", title: "Gym", rec: "daily", s: "2026-10-12", end: "2027-10-01" },
		{ in: "Gym every day starting Oct 12 until Oct 1", title: "Gym", rec: "daily", s: "2026-10-12", end: "2027-10-01" },
		{ in: "Pills every day until Dec 1 starting Dec 10", title: "Pills", rec: "daily", s: "2026-12-10", end: "2027-12-01", chips: ["applied|recurrence|every day|r=daily", "applied|repeatEnd|until Dec 1", "applied|scheduled|starting Dec 10"] },
		// `until` after a comma agrees with the merged range: the end is the next such date after the start.
		{ in: "Birthday every year on May 5 until Dec 1", title: "Birthday", rec: "yearly", s: "2027-05-05", end: "2027-12-01" },
		{ in: "Birthday every year on May 5, until Dec 1", title: "Birthday", rec: "yearly", s: "2027-05-05", end: "2027-12-01" },
		// An end with its own year, or naming its own day, stays where it is: invalid before the start.
		{ in: "Birthday every year on May 5, until Dec 1 2026", title: "Birthday until Dec 1 2026", rec: "yearly", s: "2027-05-05", blocking: ["repeatEnd"], dates: ["scheduled|applied|May 5", "repeatEnd|invalid|until Dec 1 2026"] },
		{ in: "Pills every day until Oct 1 2027 starting Oct 3", title: "Pills until Oct 1 2027", rec: "daily", s: "2027-10-03", blocking: ["repeatEnd"], dates: ["repeatEnd|invalid|until Oct 1 2027", "scheduled|applied|starting Oct 3"] },
		// `for N …` counts from the start the model has (a date picked by hand or a preset); a typed date wins over it,
		// as it does on save, and only a typed start moves a yearless end.
		{ in: "Stretch daily for 2 weeks", startDate: "2026-10-20", title: "Stretch", rec: "daily", end: "2026-11-02" },
		{ in: "Stretch daily until Oct 15", startDate: "2026-10-20", title: "Stretch until Oct 15", rec: "daily", blocking: ["repeatEnd"], chips: ["applied|recurrence|daily|r=daily", `invalid|repeatEnd|until Oct 15|n=${ENDS_BEFORE}`] },
		{ in: "Stretch daily for 2 weeks starting Oct 10", startDate: "2026-10-20", title: "Stretch", rec: "daily", s: "2026-10-10", end: "2026-10-23" },
		// A repeat picked by hand: `until <date>` is its end, not a deadline, checked against that repeat; under a picked
		// repeat with no rule handed in, the typed one is a replacement; `for N …` never ends it and stays text.
		{ in: "Gym until Oct 8", pickedRule: FRIDAYS, title: "Gym until Oct 8", blocking: ["repeatEnd"], chips: [`invalid|repeatEnd|until Oct 8|n=${ENDS_BEFORE}`] },
		{ in: "Gym until Oct 9", pickedRule: FRIDAYS, title: "Gym", end: "2026-10-09", brief: ["repeatEnd|applied|until Oct 9"] },
		{ in: "Pills until Dec 1", manual: ["recurrence"], title: "Pills", end: "2026-12-01" },
		{ in: "Pills every day until Dec 1", manual: ["recurrence"], title: "Pills every day until Dec 1", chips: ["suggestion|recurrence|every day|r=daily|n=Replace repeat?", "suggestion|repeatEnd|until Dec 1|n=Replace repeat?"] },
		{ in: "Daily standup for 2 weeks", manual: ["recurrence"], title: "Daily standup for 2 weeks", brief: [] },
	])("#12: $in", (row) => checkRow(row));

	it("#12: until, till, ending, ending on, ends on, to, through", () => {
		inZones((zone) => {
			for (const locale of LOCALES) {
				const dec1 = spelt(locale, "Dec", 1);
				for (const lead of ["until", "till", "ending", "ending on", "ends on", "to", "through"]) {
					check({ in: `Pills every day ${lead} ${dec1}`, title: "Pills", rec: "daily", end: "2026-12-01" }, zone, locale);
				}
			}
		});
	});

	it("#12: a first and a last date", () => {
		inZones((zone) => {
			for (const locale of LOCALES) {
				const oct12 = spelt(locale, "Oct", 12);
				const dec1 = spelt(locale, "Dec", 1);
				const both: Row = { in: "", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01" };
				for (const range of [`from ${oct12} until ${dec1}`, `from ${oct12} to ${dec1}`, `starting ${oct12} until ${dec1}`, `starting ${oct12} to ${dec1}`, `starting ${oct12} ending ${dec1}`, `${oct12} to ${dec1}`]) {
					check({ ...both, in: `Gym every day ${range}` }, zone, locale);
				}
				// Two bare weekdays: neither a start and end nor the repeat's days, unless `starting` or `beginning` leads them.
				for (const input of ["Gym every day Mon-Fri", "Gym daily Mon-Fri", "Gym every day from Monday to Friday"]) {
					const r = parseAt(input, zone, { locale });
					expect(recOf(r), input).toBe("daily");
					expect([r.fields.scheduled, r.fields.recurrenceEnd], input).toEqual([undefined, undefined]);
					expect(chipOf(r, "scheduled")?.status, input).toBe("suggestion");
				}
				check({ in: "Gym every day starting Monday until Friday", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-10-16" }, zone, locale);
				check({ in: "Gym every day starting monday ending friday", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-10-16" }, zone, locale);
				check({ in: "Gym every day beginning Monday to Friday", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-10-16" }, zone, locale);
			}
		});
	});

	it("#12: start and end parts come in any order after the form and its time", () => {
		inZones((zone) => {
			check({ in: "Gym every day at 7am until Dec 1 starting Oct 12", title: "Gym", rec: "daily@07:00", s: "2026-10-12", end: "2026-12-01" }, zone);
			check({ in: "Gym every day starting Oct 12 at 7am", title: "Gym", rec: "daily", s: "2026-10-12T07:00" }, zone);
		});
	});

	// A weekday list keeps every day before a dash or `to`: the date after it is read on its own, a dash leading the
	// start as a plain date right after the repeat does, and `to` or `through` leading the end as `until` does.
	it.each<Row>([
		{ in: "Gym every mon, wed - 2026-10-05", title: "Gym", rec: "weekly:MO,WE", s: "2026-10-05" },
		{ in: "Gym every mon, wed - Oct 26", title: "Gym", rec: "weekly:MO,WE", s: "2026-10-26" },
		{ in: "Gym every mon, wed – Oct 26", title: "Gym", rec: "weekly:MO,WE", s: "2026-10-26" },
		{ in: "Gym every week on mon, wed - Oct 26", title: "Gym", rec: "weekly:MO,WE", s: "2026-10-26" },
		{ in: "Gym every other mon, wed - Oct 26", title: "Gym", rec: "weekly/2:MO,WE", s: "2026-10-26" },
		{ in: "Gym every wed - Oct 21", title: "Gym", rec: "weekly:WE", s: "2026-10-21" },
		{ in: "Gym every mon, wed to Oct 26", title: "Gym", rec: "weekly:MO,WE", end: "2026-10-26" },
		{ in: "Gym every mon, wed through Oct 26", title: "Gym", rec: "weekly:MO,WE", end: "2026-10-26" },
		{ in: "Gym every wed to Oct 21", title: "Gym", rec: "weekly:WE", end: "2026-10-21" },
		// Without a repeat, `to` leads nothing.
		{ in: "Walk to Oct 26 meeting", title: "Walk to meeting", s: "2026-10-26" },
	])("#212: $in", (row) => checkRow(row));

	it("#12: an end must be a date: `until <time>` after a repeat is a visible suggestion, never applied", () => {
		inZones((zone) => {
			for (const [input, rec] of [
				["Pills every day until 5pm", "daily"],
				["Gym every monday until 5pm", "weekly:MO"],
			] as const) {
				check({ in: input, title: input.replace(/ every \w+/u, ""), rec }, zone);
				const r = parseAt(input, zone);
				expect(chipOf(r, "scheduled"), `${input} ${zone}`).toMatchObject({ status: "suggestion", text: "until 5pm", notice: "Use as date?" });
			}
			const choice = parseAt("Gym every day until 5", zone);
			expect(choice.fields.recurrenceEnd, zone).toBeUndefined();
			expect(briefChips(choice), zone).toEqual(["recurrence|applied|every day"]);
			expect(choice.title, zone).toBe("Gym until 5");
		});
	});

	it("#12: an end that rolls more than a year past the start is a suggestion", () => {
		inZones((zone) => {
			const r = parseAt("Gym every day starting Mar 1 until Feb 29", zone, { local: "2028-02-29T10:00" });
			expect(scheduledOf(r), zone).toBe("2028-03-01");
			expect(r.fields.recurrenceEnd, zone).toBeUndefined();
			expect(chipOf(r, "repeatEnd"), zone).toMatchObject({ status: "suggestion", notice: "Use as end date?", end: { kind: "date", date: "2032-02-29" } });
		});
	});
});

describe("4b. Date ranges", () => {
	// Under a typed repeat, a date range (`starting Oct 12 to Dec 1`, `from … till …`, or the range right after the
	// repeat) is the repeat's start and end, when both sides name a day. The start keeps its own year; an end without a
	// year before the start moves forward as chrono's own range does (a weekday by a week, a month and day by a year).
	it.each<Row>([
		{ in: "Gym every day starting Oct 12 to Dec 1", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|starting Oct 12", "repeatEnd|applied|to Dec 1"] },
		{ in: "Gym every day starting Oct 12 until Dec 1", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|starting Oct 12", "repeatEnd|applied|until Dec 1"] },
		{ in: "Gym every day from Oct 12 till Dec 1", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|from Oct 12", "repeatEnd|applied|till Dec 1"] },
		{ in: "Gym every day Oct 12 to Dec 1", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|Oct 12", "repeatEnd|applied|to Dec 1"] },
		{ in: "Gym every day starting Oct 12 through Dec 1", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|starting Oct 12", "repeatEnd|applied|through Dec 1"] },
		{ in: "Gym every day starting Oct 12 - Dec 1", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|starting Oct 12", "repeatEnd|applied|- Dec 1"] },
		{ in: "Gym every Monday starting Oct 12 till Dec 1", title: "Gym", rec: "weekly:MO", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|starting Oct 12", "repeatEnd|applied|till Dec 1"] },
		{ in: "Standup every weekday starting Monday until Friday", title: "Standup", rec: WEEKDAYS, s: "2026-10-12", end: "2026-10-16", dates: ["scheduled|applied|starting Monday", "repeatEnd|applied|until Friday"] },
		{ in: "Standup every day starting Monday until Friday", title: "Standup", rec: "daily", s: "2026-10-12", end: "2026-10-16", dates: ["scheduled|applied|starting Monday", "repeatEnd|applied|until Friday"] },
		{ in: "Taxes every year starting April 15 until Apr 16 2030", title: "Taxes", rec: "yearly", s: "2027-04-15", end: "2030-04-16", dates: ["scheduled|applied|starting April 15", "repeatEnd|applied|until Apr 16 2030"] },
		{ in: "Taxes every year on April 15 until Apr 16 2030", title: "Taxes", rec: "yearly", s: "2027-04-15", end: "2030-04-16", dates: ["scheduled|applied|April 15", "repeatEnd|applied|until Apr 16 2030"] },
		{ in: "Gym every day from 12/10 to 1/12", locale: "en-GB", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|from 12/10", "repeatEnd|applied|to 1/12"] },
		{ in: "Gym every day starting 12 Oct until 1 Dec", locale: "en-GB", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-12-01", dates: ["scheduled|applied|starting 12 Oct", "repeatEnd|applied|until 1 Dec"] },
		// An end without a year before the start moves forward a year; the start keeps its own date.
		{ in: "Gym every day starting Dec 20 to Jan 5", title: "Gym", rec: "daily", s: "2026-12-20", end: "2027-01-05", dates: ["scheduled|applied|starting Dec 20", "repeatEnd|applied|to Jan 5"] },
		{ in: "Gym every day starting Oct 12 to Oct 1", title: "Gym", rec: "daily", s: "2026-10-12", end: "2027-10-01", dates: ["scheduled|applied|starting Oct 12", "repeatEnd|applied|to Oct 1"] },
		// A start with its own year keeps it; the end without one moves to the first such date on or after the start.
		{ in: "Gym every day starting Oct 12 2027 to Dec 1", title: "Gym", rec: "daily", s: "2027-10-12", end: "2027-12-01", dates: ["scheduled|applied|starting Oct 12 2027", "repeatEnd|applied|to Dec 1"] },
		// A start with its own year in the past: the end counts from the start, not from today.
		{ in: "Gym every day starting Sep 28 2026 to Oct 3", title: "Gym", rec: "daily", s: "2026-09-28", end: "2026-10-03", dates: ["scheduled|applied|starting Sep 28 2026", "repeatEnd|applied|to Oct 3"] },
		// A weekday end said on that weekday, after the start: the first one on or after the start, never a choice.
		{ in: "Gym every day starting Monday until Wednesday", title: "Gym", rec: "daily", s: "2026-10-12", end: "2026-10-14", dates: ["scheduled|applied|starting Monday", "repeatEnd|applied|until Wednesday"] },
		{ in: "Rent every month on the 15th from Nov 15 to Mar 15", title: "Rent", rec: "monthly:d15", s: "2026-11-15", end: "2027-03-15", dates: ["scheduled|applied|from Nov 15", "repeatEnd|applied|to Mar 15"] },
		// A date range after a comma is not more repeat words: the repeat keeps its form.
		{ in: "Pills every day, Oct 12 to Dec 1", title: "Pills", rec: "daily", s: "2026-10-12", end: "2026-12-01", brief: ["recurrence|applied|every day", "scheduled|applied|Oct 12", "repeatEnd|applied|to Dec 1"] },
		{ in: "Pills every day, 12 Oct - 1 Dec", title: "Pills", rec: "daily", s: "2026-10-12", end: "2026-12-01", brief: ["recurrence|applied|every day", "scheduled|applied|12 Oct", "repeatEnd|applied|- 1 Dec"] },
		// An end with its own year before the start, or naming its own day before it, is invalid and blocks saving.
		{ in: "Gym every day starting Oct 12 2026 to Oct 1 2026", title: "Gym to Oct 1 2026", rec: "daily", s: "2026-10-12", blocking: ["repeatEnd"], chips: ["applied|recurrence|every day|r=daily", "applied|scheduled|starting Oct 12 2026", `invalid|repeatEnd|to Oct 1 2026|n=${ENDS_BEFORE}`] },
		{ in: "Gym every day starting Oct 20 until this friday", title: "Gym until this friday", rec: "daily", s: "2026-10-20", blocking: ["repeatEnd"], chips: ["applied|recurrence|every day|r=daily", "applied|scheduled|starting Oct 20", `invalid|repeatEnd|until this friday|n=${ENDS_BEFORE}`] },
		{ in: "Gym every day starting Oct 20 until tomorrow", title: "Gym until tomorrow", rec: "daily", s: "2026-10-20", blocking: ["repeatEnd"], chips: ["applied|recurrence|every day|r=daily", "applied|scheduled|starting Oct 20", `invalid|repeatEnd|until tomorrow|n=${ENDS_BEFORE}`] },
		// A start said on its weekday stays the today-or-next-week choice; the end counts from today.
		{ in: "Gym every day starting Wednesday until Friday", title: "Gym starting Wednesday", rec: "daily", end: "2026-10-09", brief: ["recurrence|applied|every day", "scheduled|choice|starting Wednesday", "repeatEnd|applied|until Friday"] },
		// A start with its own year whose hour is a choice: the end counts from that date, not today.
		{ in: "Gym every day starting Sep 28 2026 at 5 to Oct 3", title: "Gym starting Sep 28 2026 at 5", rec: "daily", end: "2026-10-03", brief: ["recurrence|applied|every day", "scheduled|choice|starting Sep 28 2026 at 5", "repeatEnd|applied|to Oct 3"] },
		{ in: "Gym every day starting 2026-10-01 at 5 until Oct 5", title: "Gym starting 2026-10-01 at 5", rec: "daily", end: "2026-10-05", brief: ["recurrence|applied|every day", "scheduled|choice|starting 2026-10-01 at 5", "repeatEnd|applied|until Oct 5"] },
		{ in: "Gym every day starting Oct 1 2026 at 12 until Oct 5", title: "Gym starting Oct 1 2026 at 12", rec: "daily", end: "2026-10-05", brief: ["recurrence|applied|every day", "scheduled|choice|starting Oct 1 2026 at 12", "repeatEnd|applied|until Oct 5"] },
		// A range that is not right after the repeat and has no start word stays one suggestion.
		{ in: "Gym every day with Ann Oct 12 to Dec 1", title: "Gym with Ann Oct 12 to Dec 1", rec: "daily", brief: ["recurrence|applied|every day", "scheduled|suggestion|Oct 12 to Dec 1"] },
		// A repeat picked by hand never splits a range: it stays one suggestion.
		{ in: "Gym starting Oct 12 to Dec 1", pickedRule: DAILY, title: "Gym starting Oct 12 to Dec 1", brief: ["scheduled|suggestion|starting Oct 12 to Dec 1"] },
		// A repeat's time that is a choice keeps its form before two weekdays.
		{ in: "Gym every day at 7 Mon-Fri", title: "Gym every day at 7 Mon-Fri", blocking: ["recurrence"], brief: ["recurrence|choice|every day at 7", "scheduled|suggestion|Mon-Fri"] },
	])("#12: $in", (row) => checkRow(row));

	// Two bare weekdays joined as a range after a repeat form that is complete name the days of the week, not a start and
	// an end: they stay the one visible suggestion they always were, unless `starting` or `beginning` leads them. The
	// first weekday of the range is not one more repeat word: the repeat keeps its form.
	it.each<Row>([
		{ in: "Standup every week from Monday to Friday", title: "Standup from Monday to Friday", rec: "weekly", brief: ["recurrence|applied|every week", "scheduled|suggestion|from Monday to Friday"] },
		{ in: "Run every week from Mon to Fri at 7am", title: "Run from Mon to Fri at 7am", rec: "weekly", brief: ["recurrence|applied|every week", "scheduled|suggestion|from Mon to Fri at 7am"] },
		{ in: "Gym daily Mon-Fri", title: "Gym Mon-Fri", rec: "daily", brief: ["recurrence|applied|daily", "scheduled|suggestion|Mon-Fri"] },
		{ in: "Gym daily Mon to Fri", title: "Gym Mon to Fri", rec: "daily", brief: ["recurrence|applied|daily", "scheduled|suggestion|Mon to Fri"] },
		{ in: "Shop every weekday from Monday to Friday", title: "Shop from Monday to Friday", rec: WEEKDAYS, brief: ["recurrence|applied|every weekday", "scheduled|suggestion|from Monday to Friday"] },
		{ in: "Gym every day Mon-Fri", title: "Gym Mon-Fri", rec: "daily", brief: ["recurrence|applied|every day", "scheduled|suggestion|Mon-Fri"] },
		{ in: "Gym every day Mon–Fri", title: "Gym Mon–Fri", rec: "daily", brief: ["recurrence|applied|every day", "scheduled|suggestion|Mon–Fri"] },
		{ in: "Gym every day Monday to Friday", title: "Gym Monday to Friday", rec: "daily", brief: ["recurrence|applied|every day", "scheduled|suggestion|Monday to Friday"] },
		{ in: "Gym every day mon until fri", title: "Gym mon until fri", rec: "daily", brief: ["recurrence|applied|every day", "scheduled|suggestion|mon until fri"] },
		{ in: "Gym every month Mon-Fri", title: "Gym Mon-Fri", rec: "monthly", brief: ["recurrence|applied|every month", "scheduled|suggestion|Mon-Fri"] },
		{ in: "Gym every weekday Mon-Fri", title: "Gym Mon-Fri", rec: WEEKDAYS, brief: ["recurrence|applied|every weekday", "scheduled|suggestion|Mon-Fri"] },
		{ in: "Gym every monday Mon-Fri", title: "Gym Mon-Fri", rec: "weekly:MO", brief: ["recurrence|applied|every monday", "scheduled|suggestion|Mon-Fri"] },
	].map((row) => ({ ...row, locale: "any" as const })))("#12: $in stays one suggestion", (row) => checkRow(row));

	// Inputs the range rule never reads: a side that is only a time, or an end before the start with no typed repeat.
	// They stay ONE visible suggestion and nothing is applied silently (no start, no end, no deadline from it); the text
	// stays in the title. Without a typed repeat a range of two dates is the schedule and the deadline ("8. Dates").
	it.each<Row>([
		{ in: "Meeting tomorrow until 5pm", title: "Meeting tomorrow until 5pm", dates: ["scheduled|suggestion|tomorrow until 5pm"] },
		{ in: "Party Friday until midnight", title: "Party Friday until midnight", dates: ["scheduled|suggestion|Friday until midnight"] },
		{ in: "Meeting Oct 12 until noon", title: "Meeting Oct 12 until noon", dates: ["scheduled|suggestion|Oct 12 until noon"] },
		{ in: "Meeting 12 Oct until 5pm", locale: "en-GB", title: "Meeting 12 Oct until 5pm", dates: ["scheduled|suggestion|12 Oct until 5pm"] },
		{ in: "Trip 20/10 until 12/10", locale: "en-GB", title: "Trip 20/10 until 12/10", dates: ["scheduled|suggestion|20/10 until 12/10"] },
		{ in: "Work from 9 until 5", title: "Work from 9 until 5", dates: ["scheduled|suggestion|from 9 until 5"] },
		{ in: "Call 2pm until 3pm", title: "Call 2pm until 3pm", dates: ["scheduled|suggestion|2pm until 3pm"] },
		{ in: "Daily standup from Oct 12 to Dec 1", title: "Daily standup from Oct 12 to Dec 1", dates: ["scheduled|suggestion|Oct 12 to Dec 1"] },
		// A time alone is never an end: after a repeat, `until <time>` is a visible suggestion, never applied.
		{ in: "Gym every day at 9 until 5pm", title: "Gym every day at 9 until 5pm", blocking: ["recurrence"], dates: ["scheduled|suggestion|until 5pm"] },
		{ in: "Gym every day starting Oct 12 until 5pm", title: "Gym starting Oct 12 until 5pm", rec: "daily", dates: ["scheduled|suggestion|starting Oct 12 until 5pm"] },
		{ in: "Gym every day starting Oct 12 to 15", title: "Gym starting Oct 12 to 15", rec: "daily", dates: ["scheduled|suggestion|starting Oct 12 to 15"] },
		{ in: "Gym every day from Oct 12", title: "Gym", rec: "daily", s: "2026-10-12", dates: ["scheduled|applied|from Oct 12"] },
	])("#12: $in is left as it is", (row) => checkRow(row));

	// A range whose end is only a time suggests its start as that start reads typed alone: the date library dates such an
	// end today and moves a later start back a week to keep the range in order, or reads a day of the month as an hour.
	it.each<{ in: string; text: string; value: string }>([
		{ in: "Party Friday until midnight", text: "Friday until midnight", value: "2026-10-09" },
		{ in: "Party Friday till midnight", text: "Friday till midnight", value: "2026-10-09" },
		{ in: "Party Friday to midnight", text: "Friday to midnight", value: "2026-10-09" },
		{ in: "Party Friday 8pm until midnight", text: "Friday 8pm until midnight", value: "2026-10-09T20:00" },
		{ in: "Meeting Tuesday until noon", text: "Tuesday until noon", value: "2026-10-13" },
		{ in: "Meeting this Friday until noon", text: "this Friday until noon", value: "2026-10-09" },
		{ in: "Meeting next Friday until noon", text: "next Friday until noon", value: "2026-10-16" },
		{ in: "Meeting last Friday until noon", text: "last Friday until noon", value: "2026-10-02" },
		{ in: "Meeting Oct 9 until 9am", text: "Oct 9 until 9am", value: "2026-10-09" },
		{ in: "Meeting Dec 1 until 5pm", text: "Dec 1 until 5pm", value: "2026-12-01" },
		{ in: "Meeting tomorrow until 5pm", text: "tomorrow until 5pm", value: "2026-10-08" },
		{ in: "Meeting today until 5pm", text: "today until 5pm", value: "2026-10-07" },
		{ in: "Meeting in 3 days until noon", text: "in 3 days until noon", value: "2026-10-10" },
		{ in: "Meeting Oct 12 until noon", text: "Oct 12 until noon", value: "2026-10-12" },
		{ in: "Meeting Friday 3pm-5pm", text: "Friday 3pm-5pm", value: "2026-10-09T15:00" },
		{ in: "Meeting Friday 3-5pm", text: "Friday 3-5pm", value: "2026-10-09T15:00" },
		{ in: "Meeting Friday from 3pm to 5pm", text: "Friday from 3pm to 5pm", value: "2026-10-09T15:00" },
		{ in: "Meeting Saturday 10am-2pm", text: "Saturday 10am-2pm", value: "2026-10-10T10:00" },
	])("$in suggests its start as typed alone", (row) => {
		inZones((zone) => {
			const r = parseAt(row.in, zone);
			const because = `${JSON.stringify(row.in)} ${zone}: ${briefChips(r).join(" ; ")}`;
			const dates = r.chips.filter((c) => DATE_KINDS.includes(c.kind));
			expect(dates.map((c) => `${c.status}|${c.text}`), because).toEqual([`suggestion|${row.text}`]);
			expect(dates[0]!.date, because).toEqual(dateSpecOf(row.value, zone));
			expect(r.title, because).toBe(row.in);
			expect(r.fields.scheduled, because).toBeUndefined();
		});
	});
});

describe("5. Not supported", () => {
	it.each<Row>([
		{ in: "Call every 3 hours", title: "Call every 3 hours", chips: [`unsupported|recurrence|every 3 hours|n=${NOTICE}`] },
		{ in: "Pills every 8 hours", title: "Pills every 8 hours", chips: [`unsupported|recurrence|every 8 hours|n=${NOTICE}`] },
		{ in: "Stretch every 30 minutes", title: "Stretch every 30 minutes", chips: [`unsupported|recurrence|every 30 minutes|n=${NOTICE}`] },
		{ in: "Gym every 2nd and 4th Tuesday", title: "Gym every 2nd and 4th Tuesday", chips: [`unsupported|recurrence|every 2nd and 4th Tuesday|n=${NOTICE}`] },
		{ in: "Rent every month on the 15th and 30th", title: "Rent every month on the 15th and 30th", chips: [`unsupported|recurrence|every month on the 15th and 30th|n=${NOTICE}`] },
		{ in: "Gym every 2nd day", title: "Gym every 2nd day", chips: [`unsupported|recurrence|every 2nd day|n=${NOTICE}`] },
		{ in: "Taxes every May", title: "Taxes every May", chips: [`unsupported|recurrence|every May|n=${NOTICE}`] },
		{ in: "Pay every 32nd", title: "Pay every 32nd", chips: [`unsupported|recurrence|every 32nd|n=${NOTICE}`] },
		{ in: "Gym every other 2nd tuesday", title: "Gym every other 2nd tuesday", chips: [`unsupported|recurrence|every other 2nd tuesday|n=${NOTICE}`] },
		// An end of an unsupported repeat is never a date.
		{ in: "Call every 3 hours until Friday", title: "Call every 3 hours until Friday", chips: [`unsupported|recurrence|every 3 hours|n=${NOTICE}`, `unsupported|repeatEnd|until Friday|n=${NOTICE}`] },
		// A range after it stays one chip that applies nothing, never a start and an end: led by a start word it is the
		// repeat's part, not supported with it; on its own it is the suggestion a range is.
		{ in: "Check server every 3 hours from Oct 12 to Oct 20", title: "Check server every 3 hours from Oct 12 to Oct 20", brief: ["recurrence|unsupported|every 3 hours", "scheduled|unsupported|from Oct 12 to Oct 20"] },
		{ in: "Standup every 2nd and 4th tuesday from Oct 12 to Dec 1", title: "Standup every 2nd and 4th tuesday from Oct 12 to Dec 1", brief: ["recurrence|unsupported|every 2nd and 4th tuesday", "scheduled|unsupported|from Oct 12 to Dec 1"] },
		{ in: "Call every 3 hours, Oct 12 to Oct 20", title: "Call every 3 hours, Oct 12 to Oct 20", brief: ["recurrence|unsupported|every 3 hours", "scheduled|suggestion|Oct 12 to Oct 20"] },
		// `every year on` followed by no readable date is not supported, never a repeat from today.
		{ in: "Bday every year on 45", title: "Bday every year on 45", brief: ["recurrence|unsupported|every year on"] },
		{ in: "Birthday every year on Feb 29 2027", title: "Birthday every year on Feb 29 2027", brief: ["recurrence|unsupported|every year on"] },
		{ in: "Birthday every year on Feb 30", title: "Birthday every year on Feb 30", brief: ["recurrence|unsupported|every year on"] },
	])("#12: $in", (row) => checkRow(row));

	it("#12: hourly or minute repeats", () => {
		inZones((zone) => {
			unsupported("Gym every 3 hours", zone);
			unsupported("Gym every 30 minutes", zone);
		});
	});

	it("#12: several times or several patterns", () => {
		inZones((zone) => {
			unsupported("Gym every monday at 9 and friday at 5", zone);
			unsupported("Gym every day and every week", zone);
			unsupported("Gym every day every week", zone, "every day");
			unsupported("Gym every day, every week", zone);
		});
	});

	it("#12: exceptions", () => {
		inZones((zone) => unsupported("Gym every day except sunday", zone));
	});

	it("#12: frequencies per period stay title text and are never an end", () => {
		inZones((zone) => {
			check({ in: "Pills every day 3 times a day", title: "Pills 3 times a day", rec: "daily" }, zone);
			check({ in: "Gym every week twice a week", title: "Gym twice a week", rec: "weekly" }, zone);
			check({ in: "Gym every week 2 times a week", title: "Gym 2 times a week", rec: "weekly" }, zone);
			check({ in: "Pay every month twice a month", title: "Pay twice a month", rec: "monthly" }, zone);
			check({ in: "Pills every day 3 times", title: "Pills 3 times", rec: "daily" }, zone);
			titleText("Drink water 3 times a day", zone);
			titleText("Gym twice a week", zone);
		});
	});

	it("#12: several days of the month", () => {
		inZones((zone) => unsupported("Pay every month on the 1st and 15th", zone, "every month on the 1st and 15th"));
	});

	it("#12: a fifth weekday", () => {
		inZones((zone) => {
			unsupported("Gym every 5th friday", zone);
			unsupported("Gym every fifth friday", zone);
		});
	});

	it("#12: biweekly and bimonthly stay title text", () => {
		inZones((zone) => {
			titleText("Gym biweekly", zone);
			titleText("Gym bimonthly", zone);
		});
	});

	it("#12: each monday and each day stay title text", () => {
		inZones((zone) => {
			titleText("Call each monday", zone);
			titleText("Call each day", zone);
		});
	});

	it("#12: a day part after a weekday stays text", () => {
		inZones((zone) => {
			const r = parseAt("Gym every sunday evening", zone);
			expect(recOf(r), zone).toBe("weekly:SU");
			expect(r.title, zone).toBe("Gym evening");
			expect(applied(r), zone).toEqual(["recurrence|every sunday"]);
		});
	});

	it("#12: a time without `at` is read on its own", () => {
		inZones((zone) => check({ in: "Gym every monday 9am", title: "Gym", rec: "weekly:MO", s: "2026-10-08T09:00" }, zone));
	});

	it("#12: the 1st of the month without each or every stays title text", () => {
		inZones((zone) => {
			check({ in: "Visit the 1st of the month market Saturday", title: "Visit the 1st of the month market", s: "2026-10-10" }, zone);
			check({ in: "Report the 2nd tuesday of the month", title: "Report the 2nd of the month", s: "2026-10-13" }, zone);
		});
	});

	it("#12: a date after a weekly form with `on` stays text: no start", () => {
		inZones((zone) => {
			for (const input of ["Gym every week on Oct 12", "Gym every 2 weeks on Oct 12", "Gym every monday on Oct 12", "Gym weekly on Oct 12"]) {
				const r = parseAt(input, zone);
				const because = `${input} ${zone}: ${briefChips(r).join(" ; ")}`;
				expect(r.fields.recurrence, because).toBeDefined();
				expect(r.fields.scheduled, because).toBeUndefined();
				expect(r.title, because).toBe(`Gym on Oct 12`);
			}
			check({ in: "Gym every week starting Oct 12", title: "Gym", rec: "weekly", s: "2026-10-12" }, zone);
		});
	});

	it("#12: start or end words before the repeat are not its parts: they read as without a repeat", () => {
		inZones((zone) => {
			check({ in: "Wait until Friday then call the bank every monday", title: "Wait then call the bank", rec: "weekly:MO", d: "2026-10-09" }, zone);
			check({ in: "Stay until Dec 1 and water plants every day", title: "Stay and water plants", rec: "daily", d: "2026-12-01" }, zone);
			check({ in: "Until Dec 1 take pills every day", title: "take pills", rec: "daily", d: "2026-12-01" }, zone);
			check({ in: "Starting Monday run every day", title: "Starting run", rec: "daily", s: "2026-10-12" }, zone);
			check({ in: "Trip ending Dec 1 then stretch daily", title: "Trip ending then stretch", s: "2026-12-01", rec: "daily" }, zone);
			check({ in: "Call from Oct 12 to Dec 1 then every monday", title: "Call from Oct 12 to Dec 1 then", rec: "weekly:MO" }, zone);
		});
	});

	it("#12: a start or end part after a repeat Quick Add cannot build applies nothing", () => {
		inZones((zone) => {
			unsupported("Take pills every 8 hours starting tomorrow", zone, "every 8 hours");
			unsupported("Take pills every 8 hours on Monday", zone, "every 8 hours");
			unsupported("Take pills every 8 hours from Oct 12 to Dec 1", zone, "every 8 hours");
			unsupported("Take pills every 8 hours until Friday", zone, "every 8 hours");
			unsupported("Take pills every 8 hours until 5pm", zone, "every 8 hours");
			unsupported("Gym every day every week starting Monday", zone, "every day");
			// A date right after it, with no lead word, applies nothing either: at most a visible suggestion.
			for (const input of ["Take pills every 8 hours tomorrow", "Take pills every 8 hours, Oct 12", "Take pills every 8 hours next week"]) {
				unsupported(input, zone, "every 8 hours");
				expect(chipOf(parseAt(input, zone), "scheduled")?.status, `${input} ${zone}`).toBe("suggestion");
			}
		});
	});

	it("#12: a date joined by and, & or a comma after a repeat Quick Add cannot build applies nothing", () => {
		inZones((zone) => {
			for (const [input, phrase] of [
				["Gym every May 5 and Dec 25", "every May 5"],
				["Gym every May 5, Dec 25", "every May 5"],
				["Gym every May 5 & Dec 25", "every May 5"],
				["Gym every May 5, and Dec 25", "every May 5"],
				["Take pills every 8 hours and tomorrow", "every 8 hours"],
				["Take pills every 8 hours & Oct 12", "every 8 hours"],
			] as const) {
				unsupported(input, zone, phrase);
				expect(chipOf(parseAt(input, zone), "scheduled")?.status, `${input} ${zone}`).toBe("suggestion");
			}
			// Title words between the repeat and the date: the date is read on its own, as without a repeat.
			const r = parseAt("Take pills every 8 hours and call the bank tomorrow", zone);
			expect(chipOf(r, "recurrence"), zone).toMatchObject({ status: "unsupported", notice: NOTICE });
			expect(r.fields.scheduled, zone).toEqual({ kind: "date", date: "2026-10-08" });
		});
	});

	it("#12: a repeat with two starts", () => {
		inZones((zone) => {
			for (const input of ["Bday every year on May 5 from Oct 12", "Bday every year on May 5 from Oct 12 to Dec 1", "Bday every year on May 5 starting Oct 12"]) {
				const r = parseAt(input, zone);
				const because = `${input} ${zone}: ${briefChips(r).join(" ; ")}`;
				expect(chipOf(r, "recurrence"), because).toMatchObject({ status: "unsupported", notice: NOTICE });
				expect(applied(r), because).toEqual([]);
				expect(r.fields, because).toEqual({ tagKeys: [], newTags: [] });
				expect(r.title, because).toBe(input);
				expect(r.blocking, because).toEqual([]);
			}
		});
	});

	it("#12: an unsupported repeat masks its words from the date reader", () => {
		for (const input of ["Call every 3 hours", "Gym every 2nd and 4th Tuesday", "Taxes every May 5"]) {
			const r = parseAt(input, "America/New_York");
			expect(r.fields.scheduled, input).toBeUndefined();
			expect(r.chips.every((c) => c.kind === "recurrence" && c.status === "unsupported"), input).toBe(true);
		}
	});
});

describe("6. Rules that always hold", () => {
	it("#12: a value picked by hand wins: the typed start of a yearly repeat is a suggestion and never blocks saving", () => {
		inZones((zone) => {
			for (const input of ["Bday every year on May 5", "Bday every year on May 5 at 7"]) {
				const r = parseAt(input, zone, { manual: ["scheduled"] });
				const because = `${input} ${zone}`;
				expect(r.blocking, because).toEqual([]);
				expect(recOf(r), because).toBe("yearly");
				expect(r.fields.scheduled, because).toBeUndefined();
				expect(chipOf(r, "scheduled")?.notice, because).toBe("Replace date?");
				// The typed date stays text until it is used, like every suggestion.
				expect(r.title, because).toBe(input.replace(" every year on", ""));
			}
		});
	});

	it("#12: a later explicit date wins over a weekday word earlier in the title", () => {
		inZones((zone) => check({ in: "Call Tuesday team every day, Oct 12", title: "Call Tuesday team", rec: "daily", s: "2026-10-12" }, zone));
	});

	it("#12: without a repeat, until <date> is a deadline and the other lead words stay text", () => {
		inZones((zone) => {
			check({ in: "Trip until Dec 1", title: "Trip", d: "2026-12-01" }, zone);
			check({ in: "Wait until tomorrow", title: "Wait", d: "2026-10-08" }, zone);
			check({ in: "Daily standup until friday", title: "Daily standup", d: "2026-10-09" }, zone);
			check({ in: "Trip ending Dec 1", title: "Trip ending", s: "2026-12-01" }, zone);
			check({ in: "Trip starting Dec 1", title: "Trip starting", s: "2026-12-01" }, zone);
			check({ in: "Trip till Dec 1", title: "Trip till", s: "2026-12-01" }, zone);
			check({ in: "Trip beginning Dec 1", title: "Trip beginning", s: "2026-12-01" }, zone);
			check({ in: "Call from Dec 1", title: "Call from", s: "2026-12-01" }, zone);
			check({ in: "Edit the ending tomorrow", title: "Edit the ending", s: "2026-10-08" }, zone);
			check({ in: "Read the beginning tomorrow", title: "Read the beginning", s: "2026-10-08" }, zone);
			check({ in: "Fix the movie ending friday", title: "Fix the movie ending", s: "2026-10-09" }, zone);
			check({ in: "Watch the starting lineup friday", title: "Watch the starting lineup", s: "2026-10-09" }, zone);
			check({ in: "Practice till tomorrow", title: "Practice till", s: "2026-10-08" }, zone);
		});
	});

	it("#12: the title keeps everything not read, with no stray commas or spaces", () => {
		inZones((zone) => {
			check({ in: "Read every day, 20 pages", title: "Read 20 pages", rec: "daily" }, zone);
			check({ in: "Party May 5, 20 guests", title: "Party 20 guests", s: "2027-05-05", brief: ["scheduled|applied|May 5"] }, zone);
			check({ in: "Pills every day, until Dec 1", title: "Pills", rec: "daily", end: "2026-12-01" }, zone);
			check({ in: "Pay rent, until Oct 20", title: "Pay rent", d: "2026-10-20" }, zone);
			check({ in: "Birthday every year on Jun 3, 25 people", title: "Birthday 25 people", rec: "yearly", s: "2027-06-03" }, zone);
			check({ in: "Buy milk, eggs, tomorrow", title: "Buy milk, eggs", s: "2026-10-08" }, zone);
			check({ in: "Call Bob, Mary every day", title: "Call Bob, Mary", rec: "daily" }, zone);
		});
	});

	it.each<[name: string, row: Row]>([
		["after a month and day", { in: "Pay rent Oct 31 1200", title: "Pay rent 1200", s: "2026-10-31", brief: ["scheduled|applied|Oct 31"] }],
		["after a day and month", { in: "Pay rent 31 Oct 1200", locale: "any", title: "Pay rent 1200", s: "2026-10-31", brief: ["scheduled|applied|31 Oct"] }],
		["after a comma", { in: "Pay rent Oct 31, 1200", title: "Pay rent 1200", s: "2026-10-31", brief: ["scheduled|applied|Oct 31"] }],
		["after a deadline", { in: "Pay rent by Oct 31 1200", title: "Pay rent 1200", d: "2026-10-31", brief: ["deadline|applied|by Oct 31"] }],
		["after a date in the middle of a title", { in: "Pay Oct 31 1200 euros", title: "Pay 1200 euros", s: "2026-10-31" }],
		["after a weekday, a month and a day", { in: "Pay rent Sat, Oct 31, 1200", title: "Pay rent 1200", s: "2026-10-31" }],
		["before a month and day", { in: "Pay 1200 Oct 31", title: "Pay 1200", s: "2026-10-31", brief: ["scheduled|applied|Oct 31"] }],
		["before a month and day, with a currency sign", { in: "Pay $1200 Oct 31", title: "Pay $1200", s: "2026-10-31" }],
		["after a date and before EOD", { in: "Pay rent Oct 31 EOD 1200", title: "Pay rent 1200", d: "2026-10-31" }],
		["after both days of a range", { in: "Trip Oct 20 to Oct 25 1200", title: "Trip 1200", s: "2026-10-20", d: "2026-10-25" }],
		["the last number that is none", { in: "Pay rent Oct 31 1999", title: "Pay rent 1999", s: "2026-10-31" }],
		["the first number after the years", { in: "Pay rent Oct 31 2100", title: "Pay rent 2100", s: "2026-10-31" }],
		["a later number", { in: "Pay rent Oct 31 2500", title: "Pay rent 2500", s: "2026-10-31" }],
		["an amount that could be a year", { in: "Pay Oct 31 2027€", title: "Pay 2027€", s: "2026-10-31" }],
		["after a month with no day", { in: "Pay rent Oct 1200", title: "Pay rent Oct 1200", brief: [] }],
		// the year is still the next one in which the day comes
		["after a day that has passed this year", { in: "Pay rent May 5 1200", title: "Pay rent 1200", s: "2027-05-05", brief: ["scheduled|applied|May 5"] }],
		["over 2099, after a day that has passed this year", { in: "Pay rent May 5 2500", title: "Pay rent 2500", s: "2027-05-05" }],
		["after a day and month that has passed this year", { in: "Pay rent 5 May 1200", locale: "any", title: "Pay rent 1200", s: "2027-05-05" }],
		["after a deadline that has passed this year", { in: "Pay rent by May 5 1200", title: "Pay rent 1200", d: "2027-05-05" }],
		["after numbers that have passed this year", { in: "Pay rent 5/5 1200", locale: "any", title: "Pay rent 1200", s: "2027-05-05" }],
		["after a day of this month that has passed", { in: "Pay rent Oct 5 1200", title: "Pay rent 1200", s: "2027-10-05" }],
		["after February 29", { in: "Pay rent Feb 29 1200", title: "Pay rent 1200", s: "2028-02-29" }],
		["after today", { in: "Pay rent Oct 7 1200", title: "Pay rent 1200", s: "2026-10-07" }],
		["after a day of January, typed on December 31", { in: "Pay rent Jan 5 1200", local: "2026-12-31T10:00", title: "Pay rent 1200", s: "2027-01-05" }],
		["after December 31, typed on that day", { in: "Pay rent Dec 31 1200", local: "2026-12-31T10:00", title: "Pay rent 1200", s: "2026-12-31" }],
		["after December 31, typed on January 1", { in: "Pay rent Dec 31 1200", local: "2027-01-01T10:00", title: "Pay rent 1200", s: "2027-12-31" }],
		["after January 1, typed on that day", { in: "Pay rent Jan 1 1200", local: "2027-01-01T10:00", title: "Pay rent 1200", s: "2027-01-01" }],
		// a time after the number is the date's, as right after the date, and the number alone stays
		["before a time after at", { in: "Pay rent Oct 31 1200 at 5pm", title: "Pay rent 1200", s: "2026-10-31T17:00", brief: ["scheduled|applied|Oct 31 1200 at 5pm"] }],
		["before a time", { in: "Pay rent Oct 31 1200 5pm", title: "Pay rent 1200", s: "2026-10-31T17:00" }],
		["before a time in 24 hours", { in: "Pay rent 31 Oct 1200 17:00", locale: "any", title: "Pay rent 1200", s: "2026-10-31T17:00" }],
		["before noon", { in: "Pay rent Oct 31 1200 at noon", title: "Pay rent 1200", s: "2026-10-31T12:00" }],
		["between commas before a time", { in: "Pay rent Oct 31, 1200, 5pm", title: "Pay rent 1200", s: "2026-10-31T17:00" }],
		["over 2999, before a time", { in: "Pay rent Oct 31 3500 at 5pm", title: "Pay rent 3500", s: "2026-10-31T17:00" }],
		["before a time and other words", { in: "Pay rent Oct 31 1200 at 5pm to Anna", title: "Pay rent 1200 to Anna", s: "2026-10-31T17:00" }],
		["before a time, after a deadline", { in: "Pay rent by Oct 31 1200 at 5pm", title: "Pay rent 1200", d: "2026-10-31T17:00" }],
		["before a time, after a day that has passed this year", { in: "Pay rent May 5 1200 at 5pm", title: "Pay rent 1200", s: "2027-05-05T17:00" }],
		["before a time, typed on December 31", { in: "Pay rent Jan 1 1200 at 5pm", local: "2026-12-31T10:00", title: "Pay rent 1200", s: "2027-01-01T17:00" }],
		["before a time, typed on January 1", { in: "Pay rent Dec 31 1200 5pm", local: "2027-01-01T10:00", title: "Pay rent 1200", s: "2027-12-31T17:00" }],
		["before the end of the day", { in: "Pay rent May 5 1200 EOD", title: "Pay rent 1200", d: "2027-05-05" }],
		["beside a repeat word that is title text", { in: "Pay weekly rent Oct 31 1200 at 5pm", title: "Pay weekly rent 1200", s: "2026-10-31T17:00" }],
		["with other words before a time, which is then on its own", { in: "Pay Oct 31 1200 euros at 5pm", title: "Pay Oct 31 1200 euros", s: "2026-10-07T17:00" }],
		["2000 before the date, with a currency sign", { in: "Pay $2000 Oct 31", locale: "any", title: "Pay $2000", s: "2026-10-31", brief: ["scheduled|applied|Oct 31"] }],
		["after a date, joined to another number", { in: "Call Oct 20 1200-1300", locale: "any", title: "Call 1200-1300", s: "2026-10-20", brief: ["scheduled|applied|Oct 20"] }],
		["in a date with a month by its name", { in: "Order Oct-31-1200", locale: "any", title: "Order Oct-31-1200", brief: [] }],
		["in a date of numbers", { in: "Order 10/31/1200", title: "Order 10/31/1200", brief: [] }],
		["in a date of numbers, the year first", { in: "Order 2500-10-31", locale: "any", title: "Order 2500-10-31", brief: [] }],
	])("#324: a number of four digits that is not 2000 to 2099 is title text beside any date: %s", (_name, row) => {
		for (const zone of ZONES) for (const locale of row.locale === "any" ? LOCALES : [row.locale ?? "en"]) check(row, zone, locale);
	});

	it.each<[name: string, row: Row]>([
		["this year", { in: "Pay rent Oct 31 2026", title: "Pay rent", s: "2026-10-31" }],
		["next year", { in: "Pay rent Oct 31 2027", title: "Pay rent", s: "2027-10-31" }],
		["next year, before an amount", { in: "Pay Oct 31 2027 $50", title: "Pay $50", s: "2027-10-31" }],
		["the last year", { in: "Pay rent Oct 31, 2099", title: "Pay rent", s: "2099-10-31" }],
	])("#324: a number from 2000 to 2099 after a date is its year: %s", (_name, row) => {
		for (const zone of ZONES) check(row, zone);
	});

	it.each<[name: string, row: Omit<Row, "title">, offers: string[]]>([
		["a typed year", { in: "Report Oct 5 2025" }, ["scheduled|suggestion|Oct 5 2025=2025-10-05"]],
		["two days ago, with its year", { in: "Report Oct 5, 2026" }, ["scheduled|suggestion|Oct 5, 2026=2026-10-05"]],
		["the first year of the century", { in: "Report Oct 31 2000" }, ["scheduled|suggestion|Oct 31 2000=2000-10-31"]],
		["numbers", { in: "Report 10/5/2025" }, ["scheduled|suggestion|10/5/2025=2025-10-05"]],
		["numbers, the year first", { in: "Report 2025-10-05", locale: "any" }, ["scheduled|suggestion|2025-10-05=2025-10-05"]],
		["yesterday", { in: "Report yesterday", locale: "any" }, ["scheduled|suggestion|yesterday=2026-10-06"]],
		["yesterday with a time", { in: "Report yesterday 5pm", locale: "any" }, ["scheduled|suggestion|yesterday 5pm=2026-10-06T17:00"]],
		["a time counted back past midnight", { in: "Report 20 hours ago", locale: "any" }, ["scheduled|suggestion|20 hours ago=2026-10-06T14:00"]],
		["yesterday in the middle of a title", { in: "Report yesterday to Anna", locale: "any" }, ["scheduled|suggestion|yesterday=2026-10-06"]],
		["a deadline", { in: "Report by yesterday", locale: "any" }, ["deadline|suggestion|by yesterday=2026-10-06"]],
		["a deadline after until", { in: "Report until Oct 5 2026" }, ["deadline|suggestion|until Oct 5 2026=2026-10-05"]],
		["the end of a day", { in: "Report yesterday EOD", locale: "any" }, ["deadline|suggestion|yesterday EOD=2026-10-06"]],
		["both days of a range", { in: "Report Oct 1 2025 to Oct 5 2025" }, ["scheduled|suggestion|Oct 1 2025=2025-10-01", "deadline|suggestion|to Oct 5 2025=2025-10-05"]],
	])("#324: a date that is over is only offered, and its words stay in the title: %s", (_name, row, offers) => {
		for (const zone of ZONES) {
			check({ ...row, title: row.in }, zone);
			for (const locale of row.locale === "any" ? LOCALES : [row.locale ?? "en"]) {
				const chips = parseAt(row.in, zone, { local: "2026-10-07T10:00", locale }).chips;
				expect(chips.map((c) => `${c.kind}|${c.status}|${c.text}=${c.date?.kind === "date" ? c.date.date : c.date?.local}`), `${locale} ${zone}`).toEqual(offers);
			}
		}
	});

	it.each<[name: string, row: Row]>([
		["a weekday", { in: "Send Friday's report", locale: "any", title: "Send Friday's report", chips: ["suggestion|scheduled|Friday|d=2026-10-09|n=Use as date?"] }],
		["a weekday with a curly apostrophe", { in: "Send Friday’s report", locale: "any", title: "Send Friday’s report", brief: ["scheduled|suggestion|Friday"] }],
		["a weekday, typed on December 31", { in: "Send Friday's report", locale: "any", local: "2026-12-31T10:00", title: "Send Friday's report", chips: ["suggestion|scheduled|Friday|d=2027-01-01|n=Use as date?"] }],
		["today", { in: "Read today's news", locale: "any", title: "Read today's news", brief: ["scheduled|suggestion|today"] }],
		["yesterday", { in: "Review yesterday's notes", locale: "any", title: "Review yesterday's notes", chips: ["suggestion|scheduled|yesterday|d=2026-10-06|n=Use as date?"] }],
		["tonight", { in: "Watch tonight's show", locale: "any", title: "Watch tonight's show", brief: ["scheduled|suggestion|tonight"] }],
		["next week", { in: "Plan next week's menu", locale: "any", title: "Plan next week's menu", brief: ["scheduled|suggestion|next week"] }],
		["a month and day", { in: "Plan Oct 31's party", title: "Plan Oct 31's party", brief: ["scheduled|suggestion|Oct 31"] }],
		["a weekday, a month and a day", { in: "Plan Sat, Oct 31's party", title: "Plan Sat, Oct 31's party", brief: ["scheduled|suggestion|Sat, Oct 31"] }],
		["the weekday typed in", { in: "Send Wednesday's report", locale: "any", title: "Send Wednesday's report", brief: ["scheduled|choice|Wednesday"] }],
		["a weekday with a day that is not its", { in: "Send Friday 15th's report", locale: "any", title: "Send Friday 15th's report", blocking: [], brief: ["scheduled|choice|Friday 15th"] }],
		["after a deadline word", { in: "Print it before Friday's meeting", locale: "any", title: "Print it before Friday's meeting", brief: ["deadline|suggestion|before Friday"] }],
		["the whole text", { in: "Friday's", locale: "any", title: "Friday's", brief: ["scheduled|suggestion|Friday"] }],
		// a date or a time beside it is read as without it
		["before another date", { in: "Send Friday's report tomorrow", locale: "any", title: "Send Friday's report", s: "2026-10-08" }],
		["before a day and EOD", { in: "Send Friday's report tomorrow EOD", locale: "any", title: "Send Friday's report", d: "2026-10-08", brief: ["scheduled|suggestion|Friday", "deadline|applied|tomorrow EOD"] }],
		["tomorrow, before today and EOD", { in: "Finish tomorrow's slides today EOD", locale: "any", title: "Finish tomorrow's slides", d: "2026-10-07" }],
		["before a time", { in: "Monday's meeting at 5pm", locale: "any", title: "Monday's meeting", s: "2026-10-07T17:00" }],
		["right after a time", { in: "Call 5pm tomorrow's guest", locale: "any", title: "Call tomorrow's guest", s: "2026-10-07T17:00", brief: ["scheduled|applied|5pm", "scheduled|suggestion|tomorrow"] }],
		["next month, right after a time", { in: "Call 5pm next month's guest", locale: "any", title: "Call next month's guest", s: "2026-10-07T17:00" }],
		["after another day and to", { in: "Trip Monday to Friday's party", locale: "any", title: "Trip to Friday's party", s: "2026-10-12", brief: ["scheduled|applied|Monday", "scheduled|suggestion|Friday"] }],
		["right after EOD", { in: "EOD Friday's report", locale: "any", title: "Friday's report", d: "2026-10-07" }],
		["after a time and EOD", { in: "Send 5pm EOD Friday's report", locale: "any", title: "Send Friday's report", d: "2026-10-07T17:00" }],
		["after by end of week and a comma", { in: "Send by end of week, Friday's report", locale: "any", title: "Send Friday's report", d: "2026-10-11" }],
		["right after end of week", { in: "Send end of week Friday's report", locale: "any", title: "Send end of week Friday's report", brief: ["deadline|suggestion|end of week", "scheduled|suggestion|Friday"] }],
		["beside a repeat word that is title text", { in: "Prepare Friday's weekly report", locale: "any", title: "Prepare Friday's weekly report", brief: ["scheduled|suggestion|Friday"] }],
		["beside a repeat, as before", { in: "Send Friday's report every week", locale: "any", title: "Send 's report", rec: "weekly", s: "2026-10-09" }],
	])("#324: a day with 's stays in the title and is only offered: %s", (_name, row) => {
		for (const zone of ZONES) for (const locale of row.locale === "any" ? LOCALES : [row.locale ?? "en"]) check(row, zone, locale);
	});

	it.each<[name: string, row: Row]>([
		["an hour of today that has passed", { in: "Report today 8am", locale: "any", title: "Report", s: "2026-10-07T08:00" }],
		["a time counted back within today", { in: "Report 2 hours ago", locale: "any", title: "Report", s: "2026-10-07T08:00" }],
		["today with its year", { in: "Report Oct 7 2026", title: "Report", s: "2026-10-07" }],
		["a day before today with no year is next year's", { in: "Report Oct 5", title: "Report", s: "2027-10-05" }],
		["a later day beside one that is over", { in: "Report tomorrow yesterday", locale: "any", title: "Report yesterday", s: "2026-10-08" }],
		["the end of a range whose start is over", { in: "Report yesterday to Friday", locale: "any", title: "Report yesterday", d: "2026-10-09" }],
		["the start of a repeat", { in: "Report every day starting Oct 5 2026", title: "Report", s: "2026-10-05", rec: "daily" }],
		["the start of a repeat, yesterday", { in: "Report every day yesterday", locale: "any", title: "Report", s: "2026-10-06", rec: "daily" }],
	])("#324: a date that is not over, or is part of a repeat, is applied: %s", (_name, row) => {
		for (const zone of ZONES) check(row, zone);
	});

	it("#12: a two-digit number after a comma is never a year, with or without a repeat; four digits are a year", () => {
		inZones((zone) => {
			check({ in: "Birthday every year on 3 Jun, 25 people", locale: "en-GB", title: "Birthday 25 people", rec: "yearly", s: "2027-06-03" }, zone);
			check({ in: "Party 5 May, 20 guests", locale: "en-GB", title: "Party 20 guests", s: "2027-05-05", brief: ["scheduled|applied|5 May"] }, zone);
			for (const locale of LOCALES) {
				const jun3 = spelt(locale, "Jun", 3);
				check({ in: `Party ${jun3}, 2028 people`, locale, title: "Party people", s: "2028-06-03" }, zone);
			}
		});
	});
});

// #69: everyday phrasings Quick Add reads, from the approved table; outside it nothing changes. Wednesday 2026-10-07
// 10:00 in each zone.
describe("7. Everyday phrasings", () => {
	const WORK = "cat-work-0006";
	const ADMIN = "sec-admin-0001";

	describe("#268: @ is only for lists", () => {
		const list = (name: string) => ({ cat: "cat-clock-0008", vault: { categories: [...CATEGORIES, { id: "cat-clock-0008", name }] } });
		/** A list that does not exist: the text stays in the title, and saving stops to ask for a list. */
		const unknown = (name: string) => ({ blocking: ["category"], brief: [`category|unresolved|@${name}`] });

		it.each<Row>([
			// a clock time after @ names a list like any other word
			{ in: "Call mom @4pm", title: "Call mom @4pm", ...unknown("4pm") },
			{ in: "Call mom @4pm", title: "Call mom", ...list("4pm"), brief: ["category|applied|@4pm"] },
			{ in: "Call mom @noon", title: "Call mom @noon", ...unknown("noon") },
			{ in: "Call mom @noon", title: "Call mom", ...list("Noon"), brief: ["category|applied|@noon"] },
			{ in: "Call @4pm-5pm", title: "Call @4pm-5pm", dur: null, ...unknown("4pm-5pm") },
			{ in: "Call @4pm-5pm", title: "Call", dur: null, ...list("4pm-5pm"), brief: ["category|applied|@4pm-5pm"] },
			{ in: "Gym every day @9am", title: "Gym @9am", rec: "daily", blocking: ["category"], brief: ["recurrence|applied|every day", "category|unresolved|@9am"] },
			{ in: "Gym every day @9am", title: "Gym", rec: "daily", ...list("9am"), brief: ["recurrence|applied|every day", "category|applied|@9am"] },
			{ in: "Meet tomorrow @4pm", title: "Meet @4pm", s: "2026-10-08", blocking: ["category"], brief: ["scheduled|applied|tomorrow", "category|unresolved|@4pm"] },
			// a ":" ends a name, and digits alone are text
			{ in: "Call @4:30pm", title: "Call @4:30pm", brief: [] },
			{ in: "Call @4:30pm", title: "Call :30pm", ...list("4"), brief: ["category|applied|@4"] },
			{ in: "Call @4 pm", title: "Call @4 pm", brief: [] },
			{ in: "Call @9:00 tomorrow", title: "Call @9:00", s: "2026-10-08", brief: ["scheduled|applied|tomorrow"] },
			{ in: "Call mom @0900", title: "Call mom @0900", brief: [] },
			{ in: "File the forms @2024", title: "File the forms @2024", brief: [] },
			{ in: "Call mom @4p", title: "Call mom @4p", ...unknown("4p") },
			// after `at`, a time reads as before
			{ in: "Call mom at 4pm", title: "Call mom", s: "2026-10-07T16:00", brief: ["scheduled|applied|at 4pm"] },
			{ in: "Call mom at noon", title: "Call mom", s: "2026-10-07T12:00", brief: ["scheduled|applied|at noon"] },
			{ in: "Call at 4pm-5pm", title: "Call at 4pm-5pm", dur: null, brief: ["scheduled|suggestion|at 4pm-5pm"] },
			{ in: "Gym every day at 9am", title: "Gym", rec: "daily@09:00", brief: ["recurrence|applied|every day at 9am"] },
			// everything after # is a tag, a time too
			{ in: "Call mom #home", title: "Call mom", tags: ["home"] },
			{ in: "Call mom #0900", title: "Call mom #0900", brief: [] },
			{ in: "File the forms #2024", title: "File the forms #2024", brief: [] },
			{ in: "Call mom #4p", title: "Call mom", nt: ["4p"], brief: ["tag|applied|#4p"] },
		])("#268: $in", (row) => checkRow(row));
	});

	describe("24-hour clock after at", () => {
		it.each<Row>([
			{ in: "Call at 0900", title: "Call", s: "2026-10-08T09:00", brief: ["scheduled|applied|at 0900"] },
			{ in: "Call at 0920", title: "Call", s: "2026-10-08T09:20" },
			{ in: "Call at 1730", title: "Call", s: "2026-10-07T17:30" },
			{ in: "Call at 2460", title: "Call at 2460", brief: [] },
			{ in: "Call at 0975", title: "Call at 0975", brief: [] },
			{ in: "Call 0900", title: "Call 0900", brief: [] },
			// read exactly as `at` the same time: after a date, after a repeat, before a start, in a time range (a suggestion)
			{ in: "Standup tomorrow at 0900", title: "Standup", s: "2026-10-08T09:00", brief: ["scheduled|applied|tomorrow at 0900"] },
			{ in: "Lunch at 1230 tomorrow", title: "Lunch", s: "2026-10-08T12:30" },
			{ in: "Call at 1200", title: "Call", s: "2026-10-07T12:00" },
			{ in: "Call at 0000", title: "Call", s: "2026-10-08T00:00" },
			{ in: "Gym every day at 0900", title: "Gym", rec: "daily@09:00", brief: ["recurrence|applied|every day at 0900"] },
			{ in: "Gym every day at 0900 starting tomorrow", title: "Gym", rec: "daily@09:00", s: "2026-10-08" },
			{ in: "Meeting at 0900-1000", title: "Meeting at 0900-1000", dur: null, brief: ["scheduled|suggestion|at 0900-1000"] },
			{ in: "Shift at 0900 to 1700", title: "Shift at 0900 to 1700", dur: null, brief: ["scheduled|suggestion|at 0900 to 1700"] },
		])("#69: $in", (row) => checkRow(row));
	});

	describe("a time range after a repeat's time", () => {
		it.each<Row>([
			// the repeat takes the start time; the rest stays in the title, with no date or duration of its own
			{ in: "Gym every monday at 5:30pm-6:30pm", title: "Gym -6:30pm", rec: "weekly:MO@17:30", dur: null, brief: ["recurrence|applied|every monday at 5:30pm"] },
			{ in: "Gym every monday at 1730-1830", title: "Gym -1830", rec: "weekly:MO@17:30", dur: null, brief: ["recurrence|applied|every monday at 1730"] },
			{ in: "Gym every day at 9am-10am", title: "Gym -10am", rec: "daily@09:00", dur: null, brief: ["recurrence|applied|every day at 9am"] },
			{ in: "Gym every day at 10am-9am", title: "Gym -9am", rec: "daily@10:00", dur: null, brief: ["recurrence|applied|every day at 10am"] },
			{ in: "Gym every weekday at 7am-8am starting tomorrow", title: "Gym -8am", rec: "weekly:MO,TU,WE,TH,FR@07:00", s: "2026-10-08", dur: null, brief: ["recurrence|applied|every weekday at 7am", "scheduled|applied|starting tomorrow"] },
			{ in: "Gym every monday at 6pm to 7pm", title: "Gym to 7pm", rec: "weekly:MO@18:00", dur: null, brief: ["recurrence|applied|every monday at 6pm"] },
			// without `at` the range is not the repeat's time: only a suggestion, as before
			{ in: "Gym every monday 6-7pm", title: "Gym 6-7pm", rec: "weekly:MO", dur: null, brief: ["recurrence|applied|every monday", "scheduled|suggestion|6-7pm"] },
			{ in: "Gym mondays 6-7pm", title: "Gym 6-7pm", rec: "weekly:MO", dur: null, brief: ["recurrence|applied|mondays", "scheduled|suggestion|6-7pm"] },
			// a single time and a range without a repeat as before
			{ in: "Gym every day at 9am", title: "Gym", rec: "daily@09:00", brief: ["recurrence|applied|every day at 9am"] },
			{ in: "Meeting 3-4pm", title: "Meeting 3-4pm", dur: null, brief: ["scheduled|suggestion|3-4pm"] },
		])("#69: $in", (row) => checkRow(row));
	});

	describe("a time right before a repeat", () => {
		it.each<Row>([
			// `at` and a time with only spaces before the repeat is the repeat's time, as one typed after it
			{ in: "Wake at 0600 every day", title: "Wake", rec: "daily@06:00", brief: ["recurrence|applied|at 0600 every day"] },
			{ in: "Wake at 6am every day", title: "Wake", rec: "daily@06:00", brief: ["recurrence|applied|at 6am every day"] },
			{ in: "Gym at 5:30pm every monday", title: "Gym", rec: "weekly:MO@17:30", brief: ["recurrence|applied|at 5:30pm every monday"] },
			{ in: "Gym at 7am weekdays", title: "Gym", rec: "weekly:MO,TU,WE,TH,FR@07:00", brief: ["recurrence|applied|at 7am weekdays"] },
			// a date between them: the time goes with the date, as before
			{ in: "Wake at 6am tomorrow every day", title: "Wake", rec: "daily", s: "2026-10-08T06:00", brief: ["scheduled|applied|at 6am tomorrow", "recurrence|applied|every day"] },
			// a time after the repeat and a time with no repeat, as before
			{ in: "Wake every day at 6am", title: "Wake", rec: "daily@06:00", brief: ["recurrence|applied|every day at 6am"] },
			{ in: "Call at 6am", title: "Call", s: "2026-10-08T06:00", brief: ["scheduled|applied|at 6am"] },
		])("#69: $in", (row) => checkRow(row));
	});

	describe("two times for the task", () => {
		it.each<Row>([
			// with no repeat the first time wins; a later time alone stays title text, with no chip
			{ in: "Call at 4pm and at 5pm", title: "Call and at 5pm", s: "2026-10-07T16:00", brief: ["scheduled|applied|at 4pm"] },
			{ in: "Call at 0900 or at 1000", title: "Call or at 1000", s: "2026-10-08T09:00", brief: ["scheduled|applied|at 0900"] },
			{ in: "Call tomorrow at 4pm, at 5pm", title: "Call at 5pm", s: "2026-10-08T16:00", brief: ["scheduled|applied|tomorrow at 4pm"] },
			// a time that is only a suggestion is not the first time: the later time applies, as before
			{ in: "Meeting 3-4pm tomorrow at 5pm", title: "Meeting 3-4pm tomorrow", s: "2026-10-07T17:00", brief: ["scheduled|suggestion|3-4pm tomorrow", "scheduled|applied|at 5pm"] },
			// two dates, and a date with one time, as before
			{ in: "Meet Friday tomorrow", title: "Meet", s: "2026-10-08", brief: ["scheduled|applied|Friday tomorrow"] },
			{ in: "Call tomorrow at 4pm", title: "Call", s: "2026-10-08T16:00", brief: ["scheduled|applied|tomorrow at 4pm"] },
		])("#69: $in", (row) => checkRow(row));
	});

	describe("durations need for", () => {
		it.each<Row>([
			{ in: "Gym for 2h", title: "Gym", dur: 120 },
			{ in: "Gym for 45m", title: "Gym", dur: 45 },
			{ in: "Gym for 1h 30m", title: "Gym", dur: 90 },
			{ in: "Gym 2h", title: "Gym 2h", dur: null, brief: [] },
			{ in: "Gym 30 min", title: "Gym 30 min", dur: null, brief: [] },
			{ in: "Gym 45m", title: "Gym 45m", dur: null, brief: [] },
		])("#69: $in", (row) => checkRow(row));
	});

	describe("literal text", () => {
		it.each<Row>([
			{ in: 'Read "Friday night lights"', title: 'Read "Friday night lights"', brief: [] },
			{ in: "Read “Friday night lights”", title: "Read “Friday night lights”", brief: [] },
			{ in: "Buy \\today paper", title: "Buy today paper", brief: [] },
			{ in: "Call \\@Work", title: "Call @Work", cat: null, brief: [] },
			{ in: "Fix \\!1", title: "Fix !1", pri: null, brief: [] },
			{ in: "Call \\#home", title: "Call #home", tags: [], brief: [] },
			// a backslash keeps the whole token or phrase that starts there
			{ in: "Pay \\by friday", title: "Pay by friday", brief: [] },
			{ in: "Pay \\every monday", title: "Pay every monday", brief: [] },
			{ in: "Pay \\at 5pm", title: "Pay at 5pm", brief: [] },
			{ in: "Pay \\for 2h", title: "Pay for 2h", dur: null, brief: [] },
			{ in: "Read \\[[Big]]", title: "Read [[Big]]", brief: [] },
			{ in: "Pay \\Friday's bill tomorrow", title: "Pay Friday's bill", s: "2026-10-08" },
			// an unclosed quote, a quote inside a word and single quotes are not literal
			{ in: 'Read "Friday', title: 'Read "', s: "2026-10-09" },
			{ in: 'Buy 5" screen tomorrow', title: 'Buy 5" screen', s: "2026-10-08" },
			{ in: "Read 'Friday' book", title: "Read '' book", s: "2026-10-09" },
		])("#69: $in", (row) => checkRow(row));
	});

	describe("list and section", () => {
		const SLASHED = [
			{ id: "cat-slash-0007", name: "Work/Admin" },
			{ id: WORK, name: "Work" },
		];
		it.each<Row>([
			{ in: "Report @Work/Admin", title: "Report", cat: WORK, sec: ADMIN, brief: ["category|applied|@Work/Admin"] },
			// sections are matched like list names
			{ in: "Report @work/ADMIN", title: "Report", cat: WORK, sec: ADMIN },
			// a list named with the slash wins
			{ in: "Report @Work/Admin", title: "Report", cat: "cat-slash-0007", sec: null, vault: { categories: SLASHED } },
			{ in: "Report @Work/Nope", title: "Report @Work/Nope", cat: null, blocking: ["category"], chips: ["invalid|category|@Work/Nope|n=No section named Nope in Work"] },
			{ in: "Report @Nope/Admin", title: "Report @Nope/Admin", cat: null, blocking: ["category"], chips: ["unresolved|category|@Nope/Admin|n=No list named Nope/Admin"] },
			{ in: "Report @Work/", title: "Report", cat: WORK, sec: null },
		])("#69: $in", (row) => checkRow(row));
	});

	describe("punctuation beside tokens", () => {
		it.each<Row>([
			{ in: "Pay rent !1.", title: "Pay rent", pri: 1, brief: ["priority|applied|!1"] },
			{ in: "Pay rent !1,", title: "Pay rent", pri: 1 },
			{ in: "Fix the sink #urgent!", title: "Fix the sink", tags: ["work/urgent"] },
			{ in: "Call @Work;", title: "Call", cat: WORK },
			{ in: "Pay rent (@Work)", title: "Pay rent", cat: WORK, brief: ["category|applied|@Work"] },
			{ in: "Pay rent (!2)", title: "Pay rent", pri: 2 },
			{ in: "Pay rent (#home)", title: "Pay rent", tags: ["home"] },
			{ in: "Fix (@Work, #home)", title: "Fix", cat: WORK, tags: ["home"] },
			{ in: "Report ((@Work))", title: "Report", cat: WORK },
			// `(` starts a token only at a word start
			{ in: "print(@Work)", title: "print(@Work)", cat: null, brief: [] },
			{ in: "Fix a(#b) c", title: "Fix a(#b) c", nt: [], brief: [] },
			// a lone mark beside a removed token, with whitespace or the text edge on both sides, at the start or end of the title, goes with it
			{ in: "Pay rent - tomorrow", title: "Pay rent", s: "2026-10-08" },
			{ in: "Pay rent (@Work).", title: "Pay rent", cat: WORK },
			// a mark only removed text, whitespace or the edge touches goes too
			{ in: "Pay rent tomorrow.", title: "Pay rent", s: "2026-10-08" },
			{ in: "Pay rent tomorrow!", title: "Pay rent", s: "2026-10-08" },
			{ in: "Pay rent tomorrow?", title: "Pay rent", s: "2026-10-08" },
			{ in: "Call at 0900.", title: "Call", s: "2026-10-08T09:00" },
			{ in: "Call tomorrow at noon.", title: "Call", s: "2026-10-08T12:00" },
			{ in: "Done tomorrow!", title: "Done", s: "2026-10-08" },
			{ in: "Is it Friday?", title: "Is it", s: "2026-10-09" },
			{ in: "Q&A: Friday?", title: "Q&A:", s: "2026-10-09" },
			{ in: "Call - - tomorrow", title: "Call -", s: "2026-10-08" },
			// a closing bracket split off a removed token goes like a lone mark
			{ in: "Pay rent !1)", title: "Pay rent", pri: 1 },
			{ in: "Pay rent !1]", title: "Pay rent", pri: 1 },
			{ in: "Note (see @Work)", title: "Note (see )", cat: WORK },
			// nothing left: the title is the whole input
			{ in: "Tomorrow!", title: "Tomorrow!", s: "2026-10-08" },
			{ in: "tomorrow.", title: "tomorrow.", s: "2026-10-08" },
			{ in: "Friday?", title: "Friday?", s: "2026-10-09" },
			{ in: "@Work.", title: "@Work.", cat: WORK },
			{ in: "every day.", title: "every day.", rec: "daily" },
			{ in: "- tomorrow", title: "- tomorrow", s: "2026-10-08" },
			{ in: "Pay rent – tomorrow", title: "Pay rent", s: "2026-10-08" },
			{ in: "Call mom, tomorrow", title: "Call mom", s: "2026-10-08" },
			{ in: "Pills every day, until Dec 1", title: "Pills", rec: "daily", end: "2026-12-01" },
			// a mark a word of the title touches stays, and so does one between title words
			{ in: "Wow! tomorrow", title: "Wow!", s: "2026-10-08" },
			{ in: "Plan: tomorrow review", title: "Plan: review", s: "2026-10-08" },
			{ in: "Hi. tomorrow", title: "Hi.", s: "2026-10-08" },
			{ in: "Note: tomorrow", title: "Note:", s: "2026-10-08" },
			{ in: "1. tomorrow call", title: "1. call", s: "2026-10-08" },
			{ in: "Self-review tomorrow", title: "Self-review", s: "2026-10-08" },
			{ in: "Re: invoice tomorrow", title: "Re: invoice", s: "2026-10-08" },
			{ in: "Pay rent: tomorrow", title: "Pay rent:", s: "2026-10-08" },
			{ in: "Call Ann tomorrow - about", title: "Call Ann - about", s: "2026-10-08" },
			{ in: "Fix sink #a.b", title: "Fix sink .b", nt: ["a"] },
		])("#69: $in", (row) => checkRow(row));
	});

	describe("en-GB month and day", () => {
		it.each<Row>([
			{ in: "Dentist Oct 15", locale: "en-GB", title: "Dentist", s: "2026-10-15", brief: ["scheduled|applied|Oct 15"] },
			{ in: "Dentist October 15", locale: "en-GB", title: "Dentist", s: "2026-10-15" },
			{ in: "Dentist 15 Oct", locale: "any", title: "Dentist", s: "2026-10-15" },
			{ in: "Feb 29 party", locale: "en-GB", title: "party", s: "2028-02-29" },
			{ in: "Feb 29 9am party", locale: "en-GB", title: "party", s: "2028-02-29T09:00" },
		])("#69: $in", (row) => checkRow(row));
	});
});

// #6: the approved table of date phrases Quick Add reads; outside it nothing changes. Wednesday 2026-10-07 10:00 in
// each zone unless a row says otherwise. Deadline words read exactly like `by`; `on` and `scheduled for` read exactly
// like a bare date.
describe("8. Dates", () => {
	const HOME = { id: "cat-home-0007", name: "Home" };

	describe("deadline words", () => {
		it.each<Row>([
			{ in: "Report due Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|due Friday"] },
			{ in: "Report due by Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|due by Friday"] },
			{ in: "Report due on Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|due on Friday"] },
			{ in: "Report deadline Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|deadline Friday"] },
			{ in: "Report deadline: Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|deadline: Friday"] },
			{ in: "Report before Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|before Friday"] },
			{ in: "Report within 3 days", locale: "any", title: "Report", d: "2026-10-10", brief: ["deadline|applied|within 3 days"] },
			{ in: "Report within a week", locale: "any", title: "Report", d: "2026-10-14", brief: ["deadline|applied|within a week"] },
			{ in: "Report within 2 weeks", locale: "any", title: "Report", d: "2026-10-21", brief: ["deadline|applied|within 2 weeks"] },
			{ in: "Report by Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|by Friday"] },
			{ in: "Report due tomorrow", locale: "any", title: "Report", d: "2026-10-08", brief: ["deadline|applied|due tomorrow"] },
			{ in: "Report before 5pm", locale: "any", title: "Report", d: "2026-10-07T17:00", brief: ["deadline|applied|before 5pm"] },
			// within counts days and weeks only: hours read as before
			{ in: "Call within 3 hours", locale: "any", title: "Call", s: "2026-10-07T13:00", brief: ["scheduled|applied|within 3 hours"] },
			// a deadline word not right before a date is title text
			{ in: "Due diligence tomorrow", locale: "any", title: "Due diligence", s: "2026-10-08", brief: ["scheduled|applied|tomorrow"] },
			{ in: "Read before bed", locale: "any", title: "Read before bed", brief: [] },
			{ in: "Pay within budget", locale: "any", title: "Pay within budget", brief: [] },
			// a title that would be empty keeps the whole input
			{ in: "due by Friday", locale: "any", title: "due by Friday", d: "2026-10-09" },
		])("#6: $in", (row) => checkRow(row));
	});

	describe("schedule words", () => {
		it.each<Row>([
			{ in: "Call scheduled for Monday", locale: "any", title: "Call", s: "2026-10-12", brief: ["scheduled|applied|scheduled for Monday"] },
			{ in: "Call scheduled on Monday", locale: "any", title: "Call", s: "2026-10-12", brief: ["scheduled|applied|scheduled on Monday"] },
			{ in: "Call on Monday", locale: "any", title: "Call", s: "2026-10-12", brief: ["scheduled|applied|on Monday"] },
		])("#6: $in", (row) => checkRow(row));
	});

	describe("the end of a period is a deadline", () => {
		it.each<Row>([
			{ in: "Report EOD", locale: "any", title: "Report", d: "2026-10-07", brief: ["deadline|applied|EOD"] },
			{ in: "Report end of day", locale: "any", title: "Report", d: "2026-10-07", brief: ["deadline|applied|end of day"] },
			{ in: "Report end of week", locale: "any", title: "Report", d: "2026-10-11", brief: ["deadline|applied|end of week"] },
			{ in: "Report end of month", locale: "any", title: "Report", d: "2026-10-31", brief: ["deadline|applied|end of month"] },
			{ in: "Report end of year", locale: "any", title: "Report", d: "2026-12-31", brief: ["deadline|applied|end of year"] },
			{ in: "Report by EOD", locale: "any", title: "Report", d: "2026-10-07", brief: ["deadline|applied|by EOD"] },
			{ in: "Report by end of week", locale: "any", title: "Report", d: "2026-10-11", brief: ["deadline|applied|by end of week"] },
			{ in: "eod report", locale: "any", title: "report", d: "2026-10-07", brief: ["deadline|applied|eod"] },
			// with `the` and `at the` or `by the` before it, those words go with it
			{ in: "Pay rent at the end of month", locale: "any", title: "Pay rent", d: "2026-10-31", brief: ["deadline|applied|at the end of month"] },
			{ in: "Pay rent the end of month", locale: "any", title: "Pay rent", d: "2026-10-31", brief: ["deadline|applied|the end of month"] },
			{ in: "Pay rent by the end of week", locale: "any", title: "Pay rent", d: "2026-10-11", brief: ["deadline|applied|by the end of week"] },
			// a date right after it is the deadline, one chip
			{ in: "Send report EOD Friday", locale: "any", title: "Send report", d: "2026-10-09", brief: ["deadline|applied|EOD Friday"] },
			{ in: "Send report EOD tomorrow", locale: "any", title: "Send report", d: "2026-10-08", brief: ["deadline|applied|EOD tomorrow"] },
			{ in: "Send report end of day tomorrow", locale: "any", title: "Send report", d: "2026-10-08", brief: ["deadline|applied|end of day tomorrow"] },
			{ in: "Report end of week Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|end of week Friday"] },
			{ in: "Report end of month Oct 20", locale: "any", title: "Report", d: "2026-10-20", brief: ["deadline|applied|end of month Oct 20"] },
			// two ends of a period: the one at the end of the title is the deadline, the other is only offered
			{ in: "Report end of week end of month", locale: "any", title: "Report end of week", d: "2026-10-31", brief: ["deadline|suggestion|end of week", "deadline|applied|end of month"] },
			// other words with end of are text
			{ in: "Read end of story", locale: "any", title: "Read end of story", brief: [] },
		])("#6: $in", (row) => checkRow(row));
	});

	describe("the end and the last day of a period", () => {
		type Named = [name: string, row: Row];
		const due = (name: string, phrase: string, d: string): Named => [name, { in: `Report ${phrase}`, locale: "any", title: "Report", d, brief: [`deadline|applied|${phrase}`] }];
		const scheduled = (name: string, phrase: string, s: string): Named => [name, { in: `Report ${phrase}`, locale: "any", title: "Report", s, brief: [`scheduled|applied|${phrase}`] }];
		/** The whole text stays the title and nothing is filled in. */
		const text = (name: string, phrase: string, brief?: string[]): Named => [name, { in: `Report ${phrase}`, locale: "any", title: `Report ${phrase}`, ...(brief === undefined ? {} : { brief }) }];

		it.each<Named>([
			due("this week ends on its last day", "end of week", "2026-10-11"),
			due("the week is this week", "end of the week", "2026-10-11"),
			due("this week", "end of this week", "2026-10-11"),
			due("next week is seven days later", "end of next week", "2026-10-18"),
			due("this month", "end of month", "2026-10-31"),
			due("the month is this month", "end of the month", "2026-10-31"),
			due("this month, said so", "end of this month", "2026-10-31"),
			due("next month", "end of next month", "2026-11-30"),
			due("this year", "end of year", "2026-12-31"),
			due("the year is this year", "end of the year", "2026-12-31"),
			due("this year, said so", "end of this year", "2026-12-31"),
			due("next year", "end of next year", "2027-12-31"),
			due("the month typed in still counts", "end of October", "2026-10-31"),
			due("a short month name", "end of Oct", "2026-10-31"),
			due("a month still to come this year", "end of December", "2026-12-31"),
			due("a short name of a month still to come", "end of Dec", "2026-12-31"),
			due("a month that is over is next year's", "end of March", "2027-03-31"),
			due("a short name of a month that is over", "end of Mar", "2027-03-31"),
			due("last month is next year's", "end of September", "2027-09-30"),
			due("Sep", "end of Sep", "2027-09-30"),
			due("Sept", "end of Sept", "2027-09-30"),
			due("May is a month here", "end of May", "2027-05-31"),
			due("a month with its year", "end of March 2027", "2027-03-31"),
			due("February of a leap year", "end of February 2028", "2028-02-29"),
			due("the day is today", "end of day", "2026-10-07"),
			due("the day, with the", "end of the day", "2026-10-07"),
			due("today", "end of today", "2026-10-07"),
			due("tomorrow", "end of tomorrow", "2026-10-08"),
			due("a weekday is its next date", "end of Friday", "2026-10-09"),
			due("a weekday of next week", "end of next week Friday", "2026-10-16"),
			due("this and a weekday is its next date", "end of this Friday", "2026-10-09"),
			due("the short word", "EOD", "2026-10-07"),
		])("#324: the end of a period is a deadline on its last day: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			scheduled("this week", "last day of week", "2026-10-11"),
			scheduled("the week is this week", "last day of the week", "2026-10-11"),
			scheduled("this week, said so", "last day of this week", "2026-10-11"),
			scheduled("next week", "last day of next week", "2026-10-18"),
			scheduled("this month", "last day of month", "2026-10-31"),
			scheduled("this month, said so", "last day of this month", "2026-10-31"),
			scheduled("next month", "last day of next month", "2026-11-30"),
			scheduled("this year", "last day of year", "2026-12-31"),
			scheduled("the year is this year", "last day of the year", "2026-12-31"),
			scheduled("next year", "last day of next year", "2027-12-31"),
			scheduled("the month typed in still counts", "last day of October", "2026-10-31"),
			scheduled("a month that is over is next year's", "last day of March", "2027-03-31"),
			scheduled("a short month name", "last day of Sept", "2027-09-30"),
			scheduled("a month with its year", "last day of March 2027", "2027-03-31"),
			scheduled("February of a leap year", "last day of February 2028", "2028-02-29"),
			scheduled("the before it", "the last day of March", "2027-03-31"),
			scheduled("on before it", "on last day of March", "2027-03-31"),
			scheduled("on the before it", "on the last day of March", "2027-03-31"),
			["the last day of the month stays a monthly repeat", { in: "Report last day of the month", locale: "any", title: "Report", rec: "monthly:last", brief: ["recurrence|applied|last day of the month"] }],
			["on the last day of the month stays a monthly repeat", { in: "Report on the last day of the month", locale: "any", title: "Report", rec: "monthly:last", brief: ["recurrence|applied|on the last day of the month"] }],
			["the last day of each month stays a monthly repeat", { in: "Report last day of each month", locale: "any", title: "Report", rec: "monthly:last" }],
			["every last day of the month stays a monthly repeat", { in: "Report every last day of the month", locale: "any", title: "Report", rec: "monthly:last" }],
		])("#324: the last day of a period is a scheduled date: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			due("at", "at end of month", "2026-10-31"),
			due("the", "the end of month", "2026-10-31"),
			due("at the", "at the end of the month", "2026-10-31"),
			due("by the end", "by the end of the month", "2026-10-31"),
			due("before the end", "before end of March", "2027-03-31"),
			due("due the end", "due end of next month", "2026-11-30"),
			due("by the end of a weekday with this", "by end of this Friday", "2026-10-09"),
			due("due by the end", "due by the end of next week", "2026-10-18"),
			due("due on the end", "due on end of year", "2026-12-31"),
			due("deadline the end", "deadline end of October", "2026-10-31"),
			due("deadline: the end", "deadline: the end of tomorrow", "2026-10-08"),
			due("by the last day", "by last day of March", "2027-03-31"),
			due("before the last day", "before the last day of next month", "2026-11-30"),
			due("due on the last day", "due on the last day of the year", "2026-12-31"),
			due("deadline: the last day", "deadline: last day of week", "2026-10-11"),
			due("a deadline word before the last day of the month makes it this month's, not a repeat", "by the last day of the month", "2026-10-31"),
			due("due before the last day of the month", "due last day of the month", "2026-10-31"),
			due("due on before the last day of the month", "due on the last day of the month", "2026-10-31"),
		])("#324: the words in front of the end and the last day of a period: %s", (_name, row) => checkRow(row));

		it.each<[typed: string, phrase: string, monday: string, sunday: string, saturday: string]>([
			["2026-10-07", "end of week", "2026-10-11", "2026-10-10", "2026-10-09"],
			["2026-10-07", "end of next week", "2026-10-18", "2026-10-17", "2026-10-16"],
			["2026-10-10", "end of week", "2026-10-11", "2026-10-10", "2026-10-16"],
			["2026-10-11", "end of week", "2026-10-11", "2026-10-17", "2026-10-16"],
			["2026-10-07", "last day of the week", "2026-10-11", "2026-10-10", "2026-10-09"],
		])("#324: a week ends on the last day of the week that Week starts on sets: typed on %s, %s", (typed, phrase, monday, sunday, saturday) => {
			const last = phrase.startsWith("last");
			for (const [weekStart, date] of [["MO", monday], ["SU", sunday], ["SA", saturday]] as const) {
				checkRow({ in: `Report ${phrase}`, locale: "any", local: `${typed}T10:00`, weekStart, title: "Report", ...(last ? { s: date } : { d: date }) });
			}
		});

		it.each<[name: string, typed: string, phrase: string, date: string]>([
			["the month's last day is today", "2026-10-31", "end of month", "2026-10-31"],
			["a month that ended yesterday is next year's", "2026-11-01", "end of October", "2027-10-31"],
			["next month over the end of the year", "2026-12-28", "end of next month", "2027-01-31"],
			["the year's last day is today", "2026-12-31", "end of year", "2026-12-31"],
			["next month is shorter", "2027-01-31", "end of next month", "2027-02-28"],
			["a month by its name on its last day", "2026-10-31", "end of October", "2026-10-31"],
			["next month on the year's last day", "2026-12-31", "end of next month", "2027-01-31"],
			["the month's last day on the first day of the next month", "2026-11-01", "last day of month", "2026-11-30"],
			["February in a leap year", "2028-02-01", "end of month", "2028-02-29"],
			["February by its name in a leap year", "2028-01-15", "end of February", "2028-02-29"],
			["the last day of February in a leap year", "2028-02-01", "last day of February", "2028-02-29"],
			["February on the leap day", "2028-02-29", "end of February", "2028-02-29"],
			["February the day after the leap day is next year's", "2028-03-01", "end of February", "2029-02-28"],
			["February in the year after a leap year", "2029-01-15", "end of February", "2029-02-28"],
			["the last day of February in the year after a leap year", "2029-02-01", "last day of February", "2029-02-28"],
			["February of a leap year typed with its year the year before", "2027-06-01", "last day of Feb 2028", "2028-02-29"],
		])("#324: on the last day of a period, over the end of a year and in a leap year: %s", (_name, typed, phrase, date) => {
			const field = phrase.startsWith("last") ? { s: date } : { d: date };
			for (const hour of ["00:05", "10:00", "23:55"]) checkRow({ in: `Report ${phrase}`, locale: "any", local: `${typed}T${hour}`, title: "Report", ...field });
		});

		it.each<Named>([
			due("a time after at", "end of March at 5pm", "2027-03-31T17:00"),
			due("a time right after", "end of March 5pm", "2027-03-31T17:00"),
			scheduled("a time after the last day", "last day of March at 5pm", "2027-03-31T17:00"),
			["a list, a tag and a priority after it", { in: "Report end of next month @Work #home !1", locale: "any", title: "Report", d: "2026-11-30", cat: "cat-work-0006", tags: ["home"], pri: 1 }],
			["a duration after it", { in: "Report end of next month for 2h", locale: "any", title: "Report", d: "2026-11-30", dur: 120 }],
			["a comma after it goes with it, as with other dates", { in: "Report end of next month, call Anna", locale: "any", title: "Report call Anna", d: "2026-11-30" }],
			["a colon after it at the start of the title", { in: "End of month: report", locale: "any", title: "report", d: "2026-10-31" }],
			["in brackets", { in: "Report (by the end of next month)", locale: "any", title: "Report", d: "2026-11-30" }],
			["the whole text", { in: "end of next month", locale: "any", title: "end of next month", d: "2026-11-30" }],
			["a date after the end of the day is the deadline", { in: "Report end of the day tomorrow", locale: "any", title: "Report", d: "2026-10-08", brief: ["deadline|applied|end of the day tomorrow"] }],
			["a date after the end of the week is the deadline", { in: "Report end of the week Friday", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|end of the week Friday"] }],
			["a date after the end of a month is the deadline", { in: "Report end of next month Oct 20", locale: "en", title: "Report", d: "2026-10-20", brief: ["deadline|applied|end of next month Oct 20"] }],
			["a weekday before the end of a month that ends on another weekday is a choice of the two", { in: "Report Friday end of month", locale: "any", title: "Report Friday end of month", blocking: ["deadline"], chips: ["choice|deadline|Friday end of month|a=Sat, Oct 31=2026-10-31/Fri, Oct 30=2026-10-30|n=The 31st is a Saturday"] }],
			// a weekday beside the end of this week, before or after it, is the day of the week meant
			due("a weekday before the end of the week", "Friday end of week", "2026-10-09"),
			due("a weekday before the end of the week, with a deadline word", "by Friday end of week", "2026-10-09"),
			due("a weekday and a comma before the end of the week", "Friday, end of the week", "2026-10-09"),
			due("a weekday and a time around the end of the week", "Friday end of week 5pm", "2026-10-09T17:00"),
			// a weekday outside this week, by the setting, is a choice of the two, as with a longer period
			["a weekday past the end of the week", { in: "Report Monday end of week", locale: "any", title: "Report Monday end of week", blocking: ["deadline"], chips: ["choice|deadline|Monday end of week|a=Sun, Oct 11=2026-10-11/Mon, Oct 12=2026-10-12|n=The 11th is a Sunday"] }],
			["a weekday and a comma past the end of the week, with a deadline word", { in: "Report by Monday, end of week", locale: "any", title: "Report by Monday, end of week", blocking: ["deadline"], brief: ["deadline|choice|by Monday, end of week"] }],
			["a Sunday past the end of a week that starts on Sunday", { in: "Report Sunday end of week", locale: "any", weekStart: "SU", title: "Report Sunday end of week", blocking: ["deadline"], brief: ["deadline|choice|Sunday end of week"] }],
			["a Saturday in a week that starts on Sunday", { in: "Report Saturday end of week", locale: "any", weekStart: "SU", title: "Report", d: "2026-10-10" }],
			["next and a weekday before the end of the week is that day", { in: "Report next Friday end of week", locale: "any", title: "Report", d: "2026-10-16", brief: ["deadline|applied|next Friday end of week"] }],
			due("a weekday before the end of this week", "Saturday end of this week", "2026-10-10"),
			due("the last day of the week before its end", "Sunday end of week", "2026-10-11"),
			due("the weekday typed in before the end of the week", "Wednesday end of week", "2026-10-07"),
			due("a weekday with on after the end of the week", "end of week on Friday", "2026-10-09"),
			due("a weekday with on after the end of the week, with a deadline word", "by the end of the week on Friday", "2026-10-09"),
			due("a weekday and a comma after the end of the week", "end of week, Friday", "2026-10-09"),
			due("a weekday and a comma after the end of the week, with a deadline word", "by end of week, Friday", "2026-10-09"),
			due("a weekday and a dash after the end of the week", "end of week - Friday", "2026-10-09"),
			due("a weekday and a dash after the end of the week, with a deadline word", "by end of the week - Friday", "2026-10-09"),
			due("a weekday and a time after a comma after the end of the week", "end of week, Friday 5pm", "2026-10-09T17:00"),
			["a weekday and a comma after the end of the week, typed on a Saturday", { in: "Report end of week, Friday", locale: "any", local: "2026-10-10T10:00", title: "Report end of week, Friday", blocking: ["deadline"], chips: ["choice|deadline|end of week, Friday|a=Sun, Oct 11=2026-10-11/Fri, Oct 16=2026-10-16|n=The 11th is a Sunday"] }],
			["a weekday after the end of the week that is no longer in it", { in: "Report end of week Tuesday", locale: "any", title: "Report end of week Tuesday", blocking: ["deadline"], chips: ["choice|deadline|end of week Tuesday|a=Sun, Oct 11=2026-10-11/Tue, Oct 13=2026-10-13|n=The 11th is a Sunday"] }],
			["a weekday and a comma after the end of the week that is no longer in it, with a deadline word", { in: "Report by end of week, Tuesday", locale: "any", title: "Report by end of week, Tuesday", blocking: ["deadline"], brief: ["deadline|choice|by end of week, Tuesday"] }],
			["a weekday and a time after the end of the week that is no longer in it", { in: "Report end of week Tuesday 5pm", locale: "any", title: "Report end of week Tuesday 5pm", blocking: ["deadline"], chips: ["choice|deadline|end of week Tuesday 5pm|a=Sun, Oct 11=2026-10-11T17:00/Tue, Oct 13=2026-10-13T17:00|n=The 11th is a Sunday"] }],
			["a weekday after the end of the week that is in the next year, typed on December 31", { in: "Report end of week Friday", locale: "any", local: "2026-12-31T10:00", title: "Report", d: "2027-01-01" }],
			["a weekday after the end of the week that is no longer in it, typed on January 1", { in: "Report end of week Thursday", locale: "any", local: "2027-01-01T10:00", title: "Report end of week Thursday", blocking: ["deadline"], brief: ["deadline|choice|end of week Thursday"] }],
			["a weekday after the end of the week that is no longer in it, beside a repeat, is that day", { in: "Report every day end of week Tuesday", locale: "any", title: "Report", rec: "daily", d: "2026-10-13" }],
			["a weekday and a comma after the end of next week", { in: "Report end of next week, Friday", locale: "any", title: "Report", d: "2026-10-16", brief: ["deadline|applied|end of next week, Friday"] }],
			["a weekday, a time and a comma after the end of next week, with a deadline word", { in: "Report by the end of next week, Friday 5pm", locale: "any", title: "Report", d: "2026-10-16T17:00" }],
			["a time before the end of next week, a comma and a weekday", { in: "Report 5pm end of next week, Friday", locale: "any", title: "Report", d: "2026-10-16T17:00" }],
			["the weekday typed in and a comma after the end of next week", { in: "Report end of next week, Wednesday", locale: "any", title: "Report", d: "2026-10-14" }],
			["a weekday and a comma after the end of next week, typed on December 31", { in: "Report end of next week, Friday", locale: "any", local: "2026-12-31T10:00", title: "Report", d: "2027-01-08" }],
			["a weekday and a comma after the end of next week, typed on January 1", { in: "Report end of next week, Friday", locale: "any", local: "2027-01-01T10:00", title: "Report", d: "2027-01-08" }],
			["a weekday and a comma after the end of next week, with a deadline word, before other words", { in: "Report by end of next week, Friday to Anna", locale: "any", title: "Report to Anna", d: "2026-10-16" }],
			// after a deadline word it is so before other words too
			["a weekday and a comma after the end of the week, with a deadline word, before other words", { in: "Send draft by end of week, Friday to Anna", locale: "any", title: "Send draft to Anna", d: "2026-10-09", brief: ["deadline|applied|by end of week, Friday"] }],
			["a weekday, a time and a comma after the end of the week, with a deadline word, before other words", { in: "Send draft due end of week, Friday 5pm to Anna", locale: "any", title: "Send draft to Anna", d: "2026-10-09T17:00" }],
			["a time before the end of the week, a comma and a weekday, with a deadline word, before other words", { in: "Send draft by 5pm end of week, Friday to Anna", locale: "any", title: "Send draft to Anna", d: "2026-10-09T17:00" }],
			["a weekday and a comma after the end of the week, with a deadline word, before other words, typed on a Saturday", { in: "Send draft by end of week, Friday to Anna", locale: "any", local: "2026-10-10T10:00", title: "Send draft by end of week, Friday to Anna", blocking: ["deadline"], chips: ["choice|deadline|by end of week, Friday|a=Sun, Oct 11=2026-10-11/Fri, Oct 16=2026-10-16|n=The 11th is a Sunday"] }],
			["a weekday and a comma after the end of the week, with a deadline word, before other words, typed on December 31", { in: "Send draft by end of week, Friday latest", locale: "any", local: "2026-12-31T10:00", title: "Send draft latest", d: "2027-01-01" }],
			["a weekday and a comma after the end of the week, before other words, with no deadline word, is the scheduled date", { in: "Send draft end of week, Friday to Anna", locale: "any", title: "Send draft to Anna", s: "2026-10-09", d: "2026-10-11" }],
			["next and a weekday after the end of the week is that day", { in: "Report end of week, next Friday", locale: "any", title: "Report", d: "2026-10-16" }],
			["a weekday before the end of the week, typed on a Saturday", { in: "Report Friday end of week", locale: "any", local: "2026-10-10T10:00", title: "Report Friday end of week", blocking: ["deadline"], chips: ["choice|deadline|Friday end of week|a=Sun, Oct 11=2026-10-11/Fri, Oct 16=2026-10-16|n=The 11th is a Sunday"] }],
			["the weekday typed in before the end of the week, in the afternoon", { in: "Report Saturday end of week", locale: "any", local: "2026-10-10T15:00", title: "Report", d: "2026-10-10" }],
			["a weekday before the end of the week as the start of a repeat", { in: "Report every day Friday end of week", locale: "any", title: "Report", rec: "daily", s: "2026-10-09" }],
			["a weekday before by the end of the week stays the scheduled date", { in: "Report Friday by end of week", locale: "any", title: "Report", s: "2026-10-09", d: "2026-10-11" }],
			["a weekday before the end of next week is a choice of the two", { in: "Report Friday end of next week", locale: "any", title: "Report Friday end of next week", blocking: ["deadline"], brief: ["deadline|choice|Friday end of next week"] }],
			["a weekday with on after the end of a month is the scheduled date", { in: "Report end of month on Friday", locale: "any", title: "Report end of month", s: "2026-10-09", brief: ["deadline|suggestion|end of month", "scheduled|applied|on Friday"] }],
			["a weekday and a comma before the end of a month by its name", { in: "Report Wednesday, end of July", locale: "any", title: "Report Wednesday, end of July", blocking: ["deadline"], chips: ["choice|deadline|Wednesday, end of July|a=Sat, Jul 31=2027-07-31/Wed, Jul 28=2027-07-28|n=The 31st is a Saturday"] }],
			["a weekday before the end of a month that ends on it is that day", { in: "Report Monday end of next month", locale: "any", title: "Report", d: "2026-11-30", brief: ["deadline|applied|Monday end of next month"] }],
			["on and a weekday before the end of a month that ends on it", { in: "Report on Saturday end of month", locale: "any", title: "Report", d: "2026-10-31", brief: ["deadline|applied|on Saturday end of month"] }],
			["a weekday before the last day of a month that is it", { in: "Report Saturday last day of October", locale: "any", title: "Report", s: "2026-10-31", brief: ["scheduled|applied|Saturday last day of October"] }],
			["a number of days before the end of a month is a scheduled date", { in: "Report 2 days before end of month", locale: "any", title: "Report", s: "2026-10-29", brief: ["scheduled|applied|2 days before end of month"] }],
			["a date before it is the scheduled date", { in: "Report tomorrow end of month", locale: "any", title: "Report", s: "2026-10-08", d: "2026-10-31" }],
			["the end of a range of dates", { in: "Report July 10 to end of August", locale: "en", title: "Report", s: "2027-07-10", d: "2027-08-31", brief: ["scheduled|applied|July 10", "deadline|applied|to end of August"] }],
			["a range from one end to another, as before", { in: "Report end of month - end of year", locale: "any", title: "Report", s: "2026-10-31", d: "2026-12-31", brief: ["scheduled|applied|end of month", "deadline|applied|- end of year"] }],
			["a time before it goes with it", { in: "Call 5pm end of month", locale: "any", title: "Call", d: "2026-10-31T17:00", brief: ["deadline|applied|5pm end of month"] }],
			["a time before the end of a month by its name", { in: "Call 5pm end of March", locale: "any", title: "Call", d: "2027-03-31T17:00", brief: ["deadline|applied|5pm end of March"] }],
			["a time after at before it", { in: "Call at 5pm end of month", locale: "any", title: "Call", d: "2026-10-31T17:00", brief: ["deadline|applied|at 5pm end of month"] }],
			["a time before the last day of a month", { in: "Call 5pm last day of March", locale: "any", title: "Call", s: "2027-03-31T17:00", brief: ["scheduled|applied|5pm last day of March"] }],
			["scheduled for before a time and the end of a month", { in: "Call scheduled for 5pm end of month", locale: "any", title: "Call", s: "2026-10-31T17:00", brief: ["scheduled|applied|scheduled for 5pm end of month"] }],
			["a time before it beside a repeat is the start", { in: "Report every day 5pm end of month", locale: "any", title: "Report", rec: "daily", s: "2026-10-31T17:00" }],
		])("#324: the end and the last day of a period with other words: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			due("after a comma", "end of April, 2028", "2028-04-30"),
			due("after a dot", "end of Oct. 2027", "2027-10-31"),
			due("after a dot and a comma", "end of Oct., 2027", "2027-10-31"),
			due("after a comma, with a deadline word", "by end of April, 2028", "2028-04-30"),
			scheduled("after a comma, for the last day", "last day of March, 2028", "2028-03-31"),
			due("with a time after it", "end of March, 2028 at 5pm", "2028-03-31T17:00"),
			["as the end of a repeat", { in: "Report every day until end of March, 2028", locale: "any", title: "Report", rec: "daily", end: "2028-03-31" }],
			["before other words after a comma", { in: "Report end of March 2028, call Anna", locale: "any", title: "Report call Anna", d: "2028-03-31" }],
			text("a year that is over, after a comma", "end of March, 2026", []),
			text("a year that is over, after a dot", "last day of Dec. 2025", []),
			// a year the phrase does not take is never left out: the phrase is only offered
			text("a year in brackets", "end of March (2028)", ["deadline|suggestion|end of March"]),
			text("a year after a dash", "end of March - 2028", ["deadline|suggestion|end of March"]),
			text("a year right after a comma", "end of March,2028", ["deadline|suggestion|end of March"]),
			text("a year after the end of the year", "end of year, 2027", ["deadline|suggestion|end of year"]),
		])("#324: the year of a month after a dot or a comma: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			["a dash with a space", { in: "Finish report end of month - call Anna", locale: "any", title: "Finish report - call Anna", d: "2026-10-31", brief: ["deadline|applied|end of month"] }],
			["a long dash", { in: "Finish report end of month — call Anna", locale: "any", title: "Finish report — call Anna", d: "2026-10-31" }],
			["a dash before a word", { in: "Finish report end of month -call Anna", locale: "any", title: "Finish report -call Anna", d: "2026-10-31" }],
			["an opening bracket", { in: "Report end of month (draft)", locale: "any", title: "Report (draft)", d: "2026-10-31" }],
			["an opening square bracket", { in: "Report last day of March [draft]", locale: "any", title: "Report [draft]", s: "2027-03-31" }],
			["a slash", { in: "Report end of next month / Bob", locale: "any", title: "Report / Bob", d: "2026-11-30" }],
			["a slash right after it", { in: "Report end of month/Bob", locale: "any", title: "Report /Bob", d: "2026-10-31" }],
			["an emoji", { in: "Pay rent end of month 🎉", locale: "any", title: "Pay rent 🎉", d: "2026-10-31" }],
			["an emoji right after it", { in: "Pay rent end of month🎉", locale: "any", title: "Pay rent 🎉", d: "2026-10-31" }],
			["the ellipsis character", { in: "Report by the end of the month…", locale: "any", title: "Report …", d: "2026-10-31" }],
			["three dots", { in: "Report by the end of the month...", locale: "any", title: "Report ...", d: "2026-10-31" }],
			["a closing quote", { in: "Report by end of month”", locale: "any", title: "Report ”", d: "2026-10-31" }],
			["a closing single quote", { in: "'Report by end of month'", locale: "any", title: "'Report '", d: "2026-10-31" }],
			["an ampersand", { in: "Report end of month & taxes", locale: "any", title: "Report & taxes", d: "2026-10-31" }],
			["a time after a comma", { in: "Report end of March, 5pm", locale: "any", title: "Report", d: "2027-03-31T17:00" }],
			// a dash or an apostrophe that joins a word on, and a number after it, are no punctuation
			text("a dash that joins a month on", "end of March-April", ["deadline|suggestion|end of March-April"]),
			text("a number alone after a month and a comma", "end of March, 5", ["deadline|suggestion|end of March"]),
			text("a number alone in brackets after a month", "end of March (5)", ["deadline|suggestion|end of March"]),
			// a number that names no day or year of the period is title text
			["a number after a dash", { in: "Report end of month - 3 pages", locale: "any", title: "Report - 3 pages", d: "2026-10-31", brief: ["deadline|applied|end of month"] }],
			["a number in brackets", { in: "Report end of month (2 pages)", locale: "any", title: "Report (2 pages)", d: "2026-10-31", brief: ["deadline|applied|end of month"] }],
			["a number after a colon", { in: "End of month: 3 reports", locale: "any", title: "3 reports", d: "2026-10-31", brief: ["deadline|applied|End of month"] }],
			["a number after a comma", { in: "Report end of month, 3 pages", locale: "any", title: "Report 3 pages", d: "2026-10-31", brief: ["deadline|applied|end of month"] }],
			["a number and a word after a month and a dash", { in: "Report end of March - 5 pages", locale: "any", title: "Report - 5 pages", d: "2027-03-31", brief: ["deadline|applied|end of March"] }],
			["a number and a word after the last day of a month", { in: "Report last day of March (5 pages)", locale: "any", title: "Report (5 pages)", s: "2027-03-31", brief: ["scheduled|applied|last day of March"] }],
			// a slash, or a dash or an ampersand after a month, that joins another period on
			text("a month after a slash", "end of March/April", ["deadline|suggestion|end of March", "scheduled|suggestion|April"]),
			text("a month after a slash with spaces", "end of October / November", ["deadline|suggestion|end of October", "scheduled|suggestion|November"]),
			text("a period after a slash", "end of month/quarter", ["deadline|suggestion|end of month"]),
			text("a month after an ampersand", "end of March & April", ["deadline|suggestion|end of March", "scheduled|suggestion|April"]),
			text("a month after a slash, for the last day", "last day of March/April", ["scheduled|suggestion|last day of March", "scheduled|suggestion|April"]),
		])("#324: punctuation after the end and the last day of a period counts: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			["a deadline word before it in the middle of a title", { in: "Send it by end of month to Anna", locale: "any", title: "Send it to Anna", d: "2026-10-31", brief: ["deadline|applied|by end of month"] }],
			["by the end of next month", { in: "Send it by the end of next month to Anna", locale: "any", title: "Send it to Anna", d: "2026-11-30", brief: ["deadline|applied|by the end of next month"] }],
			["before the end of a month", { in: "Pay before end of March please", locale: "any", title: "Pay please", d: "2027-03-31" }],
			["by the last day of a month", { in: "Send it by last day of March to Anna", locale: "any", title: "Send it to Anna", d: "2027-03-31", brief: ["deadline|applied|by last day of March"] }],
			["due on the last day of the month", { in: "Report due on the last day of the month to Anna", locale: "any", title: "Report to Anna", d: "2026-10-31" }],
			["deadline: before it", { in: "Report deadline: end of week or sooner", locale: "any", title: "Report or sooner", d: "2026-10-11" }],
			["due by at the start of a title, typed on a Saturday", { in: "Due by end of week for Anna", locale: "any", local: "2026-10-10T10:00", title: "for Anna", d: "2026-10-11" }],
			["with the year of the month", { in: "Send it by end of March, 2028 to Anna", locale: "any", title: "Send it to Anna", d: "2028-03-31" }],
			["a number after it", { in: "Pay by end of month 200 euros", locale: "any", title: "Pay 200 euros", d: "2026-10-31", brief: ["deadline|applied|by end of month"] }],
			["a number of four digits after it", { in: "Pay by end of month 2000 euros", locale: "any", title: "Pay 2000 euros", d: "2026-10-31", brief: ["deadline|applied|by end of month"] }],
			["a number after a month that is no day of it", { in: "Pay by end of March 200 euros", locale: "any", title: "Pay 200 euros", d: "2027-03-31", brief: ["deadline|applied|by end of March"] }],
			// four digits at the end: only 20xx with no currency sign may be the year meant
			["an amount of four digits", { in: "Pay rent by end of month 1200", locale: "any", title: "Pay rent 1200", d: "2026-10-31", brief: ["deadline|applied|by end of month"] }],
			["an amount with a currency sign", { in: "Pay rent by end of month $1200", locale: "any", title: "Pay rent $1200", d: "2026-10-31" }],
			["an amount after a comma", { in: "Pay rent by end of month, 1200", locale: "any", title: "Pay rent 1200", d: "2026-10-31" }],
			["an amount in brackets", { in: "Pay rent by end of month (1200)", locale: "any", title: "Pay rent (1200)", d: "2026-10-31" }],
			["an amount with no deadline word", { in: "Pay rent end of month 1200", locale: "any", title: "Pay rent 1200", d: "2026-10-31", brief: ["deadline|applied|end of month"] }],
			["an amount with a currency sign and no deadline word", { in: "Pay rent end of month $1200", locale: "any", title: "Pay rent $1200", d: "2026-10-31" }],
			["an amount before a tag, with no deadline word", { in: "Pay rent end of month 1200 #home", locale: "any", title: "Pay rent 1200", d: "2026-10-31", tags: ["home"] }],
			["an amount after a month by its name", { in: "Pay rent by end of March 1200", locale: "any", title: "Pay rent 1200", d: "2027-03-31", brief: ["deadline|applied|by end of March"] }],
			["an amount that looks like a year, with a currency sign", { in: "Pay rent by end of month €2027", locale: "any", title: "Pay rent €2027", d: "2026-10-31" }],
			["an amount that looks like a year, with a currency sign after it", { in: "Pay rent by end of month 2027 €", locale: "any", title: "Pay rent 2027 €", d: "2026-10-31" }],
			["an amount of two digits with a currency sign after a month", { in: "Pay Tom by end of March $20", locale: "any", title: "Pay Tom $20", d: "2027-03-31" }],
			["a bare amount of time after it", { in: "Report by end of month 2h", locale: "any", title: "Report 2h", d: "2026-10-31", brief: ["deadline|applied|by end of month"] }],
			// a number that may be the day or the year meant
			text("a day after the month", "by end of March 5", ["deadline|suggestion|by end of March"]),
			text("a day after the month typed in", "by end of Oct 20", ["deadline|suggestion|by end of Oct"]),
			text("a day after the month, before other words", "by end of March 5 to Anna", ["deadline|suggestion|by end of March"]),
			text("a year after month", "by end of month 2027", ["deadline|suggestion|by end of month"]),
			text("a month after a slash", "by end of March/April", ["deadline|suggestion|by end of March", "scheduled|suggestion|April"]),
			// a period that is over stays text
			text("a period that is over", "by end of last month to Anna"),
			// a word that is no deadline word in front
			["at before it", { in: "Meet at the end of month party", locale: "any", title: "Meet at the end of month party", chips: [`suggestion|deadline|at the end of month|d=2026-10-31|n=${USE}`] }],
		])("#324: after a deadline word the end and the last day of a period count anywhere: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			["to before the end of the month", { in: "Budget to end of month", locale: "any", title: "Budget to end of month", chips: [`suggestion|deadline|to end of month|d=2026-10-31|n=${USE}`] }],
			["till before the end of a month", { in: "Budget till the end of March", locale: "any", title: "Budget till the end of March", chips: [`suggestion|deadline|till the end of March|d=2027-03-31|n=${USE}`] }],
			["through before the end of a month", { in: "Budget through the end of March", locale: "any", title: "Budget through the end of March", chips: [`suggestion|deadline|through the end of March|d=2027-03-31|n=${USE}`] }],
			["a range from a day that is not read", { in: "Trip from the 20th to the end of the month", locale: "any", title: "Trip from the 20th to the end of the month", chips: [`suggestion|deadline|to the end of the month|d=2026-10-31|n=${USE}`] }],
			["starting before it", { in: "Report starting end of month", locale: "any", title: "Report starting end of month", chips: [`suggestion|deadline|starting end of month|d=2026-10-31|n=${USE}`] }],
			["from before it", { in: "Report from end of month", locale: "any", title: "Report from end of month", chips: [`suggestion|deadline|from end of month|d=2026-10-31|n=${USE}`] }],
			["to before EOD", { in: "Report to EOD", locale: "any", title: "Report to EOD", chips: [`suggestion|deadline|to EOD|d=2026-10-07|n=${USE}`] }],
			// until makes a deadline, and a range from a date that is read has its end
			["until before it", { in: "Budget until the end of March", locale: "any", title: "Budget", d: "2027-03-31", brief: ["deadline|applied|until the end of March"] }],
			["a range from a date", { in: "Trip from Oct 20 to the end of the month", locale: "en", title: "Trip", s: "2026-10-20", d: "2026-10-31", brief: ["scheduled|applied|from Oct 20", "deadline|applied|to the end of the month"] }],
			["a range from a date, day first", { in: "Trip from 20 Oct to the end of the month", locale: "en-GB", title: "Trip", s: "2026-10-20", d: "2026-10-31" }],
			["through as the end of a repeat", { in: "Report every day through the end of March", locale: "any", title: "Report", rec: "daily", end: "2027-03-31" }],
		])("#324: the end of a period after a word that leads a date only beside a repeat is only offered, as a deadline: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			["to a month and day", { in: "Trip end of October to Nov 5", locale: "en", title: "Trip end of October to Nov 5", chips: [`suggestion|deadline|end of October to Nov 5|d=2026-10-31|n=${USE}`] }],
			["to a day and month", { in: "Trip end of October to 5 Nov", locale: "en-GB", title: "Trip end of October to 5 Nov", chips: [`suggestion|deadline|end of October to 5 Nov|d=2026-10-31|n=${USE}`] }],
			["a dash before a month and day", { in: "Trip end of October - Nov 5", locale: "en", title: "Trip end of October - Nov 5", chips: [`suggestion|deadline|end of October - Nov 5|d=2026-10-31|n=${USE}`] }],
			// a range to a weekday or to another end splits, as before
			["to a weekday", { in: "Report end of month to Friday", locale: "any", title: "Report", s: "2026-10-31", d: "2026-11-06" }],
		])("#324: a range from the end of a period to a month and day is one suggestion: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			text("alone", "last day", []),
			text("of a period that is not read", "last day of the quarter", ["scheduled|suggestion|the quarter"]),
			text("of something else", "last day of school", []),
			text("last days", "last days", []),
			["with a time after it", { in: "Bob's last day at 5pm", locale: "any", title: "Bob's last day", s: "2026-10-07T17:00", brief: ["scheduled|applied|at 5pm"] }],
			["after the, with a time after it", { in: "Report the last day at 5pm", locale: "any", title: "Report the last day", s: "2026-10-07T17:00", brief: ["scheduled|applied|at 5pm"] }],
			["last days of something, with a time after it", { in: "Report last days of summer at 9am", locale: "any", title: "Report last days of summer", s: "2026-10-08T09:00", brief: ["scheduled|applied|at 9am"] }],
			["with a time before it", { in: "Party 5pm last day of school", locale: "any", title: "Party last day of school", s: "2026-10-07T17:00", brief: ["scheduled|applied|5pm"] }],
			["with a number before it", { in: "Pay invoice 23 last day", locale: "any", title: "Pay invoice 23 last day", brief: [] }],
			["with a weekday before it", { in: "Party Friday last day of school", locale: "any", title: "Party last day of school", s: "2026-10-09", brief: ["scheduled|applied|Friday"] }],
			["with a weekday after it", { in: "Party last day of school Friday", locale: "any", title: "Party last day of school", s: "2026-10-09", brief: ["scheduled|applied|Friday"] }],
		])("#324: last day with anything that is not read after it is title text, wherever it stands, and never yesterday: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			due("a weekday before it", "Friday EOD", "2026-10-09"),
			due("a weekday and a comma before it", "Friday, EOD", "2026-10-09"),
			due("a weekday before end of day", "Friday end of day", "2026-10-09"),
			due("a weekday before at the end of the day", "Friday at the end of the day", "2026-10-09"),
			due("a weekday with its deadline word", "by Friday EOD", "2026-10-09"),
			due("a weekday with its deadline word, and a comma", "by Friday, end of day", "2026-10-09"),
			due("a weekday with its deadline word before at the end of the day", "by Friday at the end of the day", "2026-10-09"),
			due("the deadline word before the end", "Friday by EOD", "2026-10-09"),
			due("a weekday with on", "on Friday EOD", "2026-10-09"),
			due("a weekday of next week", "next Friday EOD", "2026-10-16"),
			due("tomorrow", "tomorrow EOD", "2026-10-08"),
			due("tomorrow before end of the day", "tomorrow end of the day", "2026-10-08"),
			due("today", "today EOD", "2026-10-07"),
			due("a weekday with its day number", "Friday 16th EOD", "2026-10-16"),
			["a month and day", { in: "Report Oct 20 EOD", locale: "en", title: "Report", d: "2026-10-20", brief: ["deadline|applied|Oct 20 EOD"] }],
			["a day and month", { in: "Report 20 Oct EOD", locale: "en-GB", title: "Report", d: "2026-10-20", brief: ["deadline|applied|20 Oct EOD"] }],
			["a month and day with a deadline word, and a comma", { in: "Report due Oct 20, end of the day", locale: "en", title: "Report", d: "2026-10-20", brief: ["deadline|applied|due Oct 20, end of the day"] }],
			due("the weekday typed in is today", "Wednesday EOD", "2026-10-07"),
			["the weekday typed in, on a Saturday", { in: "Report Saturday EOD", locale: "any", local: "2026-10-10T10:00", title: "Report", d: "2026-10-10", brief: ["deadline|applied|Saturday EOD"] }],
			["a weekday of next week, typed on a Saturday", { in: "Report Monday, end of day", locale: "any", local: "2026-10-10T10:00", title: "Report", d: "2026-10-12", brief: ["deadline|applied|Monday, end of day"] }],
			["a weekday that is not the day's stays a choice, as a deadline", { in: "Report Friday 15th EOD", locale: "any", title: "Report Friday 15th EOD", blocking: ["deadline"], brief: ["deadline|choice|Friday 15th EOD"] }],
			["the end belongs to the day before it", { in: "Report Monday EOD, Friday", locale: "any", title: "Report", s: "2026-10-09", d: "2026-10-12", brief: ["deadline|applied|Monday EOD", "scheduled|applied|Friday"] }],
			["a day right after the end takes it", { in: "Report Monday, EOD Friday", locale: "any", title: "Report", s: "2026-10-12", d: "2026-10-09", brief: ["scheduled|applied|Monday", "deadline|applied|EOD Friday"] }],
			["a day right after the end takes it, with no comma", { in: "Report Monday EOD Friday", locale: "any", title: "Report", s: "2026-10-12", d: "2026-10-09", brief: ["scheduled|applied|Monday", "deadline|applied|EOD Friday"] }],
			["beside a scheduled date", { in: "Report Monday due Friday EOD", locale: "any", title: "Report", s: "2026-10-12", d: "2026-10-09", brief: ["scheduled|applied|Monday", "deadline|applied|due Friday EOD"] }],
			["as the end of a repeat", { in: "Report every day until Friday EOD", locale: "any", title: "Report", rec: "daily", end: "2026-10-09", brief: ["recurrence|applied|every day", "repeatEnd|applied|until Friday EOD"] }],
			["until without a repeat", { in: "Report until Friday EOD", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|until Friday EOD"] }],
			["a month and day with on", { in: "Report on Oct 20 EOD", locale: "en", title: "Report", d: "2026-10-20", brief: ["deadline|applied|on Oct 20 EOD"] }],
			["a month and day with on, and a comma", { in: "Report on Oct 20, end of day", locale: "en", title: "Report", d: "2026-10-20", brief: ["deadline|applied|on Oct 20, end of day"] }],
			["a day and month with on", { in: "Report on 20 Oct EOD", locale: "en-GB", title: "Report", d: "2026-10-20", brief: ["deadline|applied|on 20 Oct EOD"] }],
			due("a short Saturday", "sat EOD", "2026-10-10"),
			due("a short Sunday with its deadline word", "by sun EOD", "2026-10-11"),
			due("a short Saturday and a comma", "sat, EOD", "2026-10-10"),
			due("a short Saturday before the end of day", "sat end of day", "2026-10-10"),
			due("a short Saturday with its deadline word before the end of the day", "by sat end of the day", "2026-10-10"),
			due("a short Saturday before the end of the week", "sat end of week", "2026-10-10"),
			due("this weekend", "this weekend EOD", "2026-10-10"),
			["in brackets", { in: "Report (Friday, EOD)", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|Friday, EOD"] }],
			["in brackets, the whole text", { in: "(Friday, EOD)", locale: "any", title: "(Friday, EOD)", d: "2026-10-09" }],
			["in brackets, with the deadline word before the end", { in: "Report (Friday by EOD)", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|Friday by EOD"] }],
			// a time after the pair is the time of that day
			due("tomorrow and a time after the end", "tomorrow EOD 5pm", "2026-10-08T17:00"),
			due("a weekday and a time after the end", "Friday EOD 5pm", "2026-10-09T17:00"),
			due("a weekday and a time with at after the end", "Friday, end of day at 5pm", "2026-10-09T17:00"),
			due("a weekday with its deadline word and a time after the end", "by Friday EOD 17:00", "2026-10-09T17:00"),
			due("the weekday typed in and a time after the end", "Wednesday EOD 5pm", "2026-10-07T17:00"),
			due("today and a time after the end", "today EOD 5pm", "2026-10-07T17:00"),
			["a month and day and a time after the end", { in: "Report Oct 20 EOD 5pm", locale: "en", title: "Report", d: "2026-10-20T17:00", brief: ["deadline|applied|Oct 20 EOD 5pm"] }],
			["an hour with no half of the day after the end is a choice on that day", { in: "Report tomorrow EOD at 5", locale: "any", title: "Report tomorrow EOD at 5", chips: ["choice|deadline|tomorrow EOD at 5|a=05:00=2026-10-08T05:00/17:00=2026-10-08T17:00"] }],
			// a time beside the end is the time of the day after it, wherever the time stands
			due("a time before the end and a weekday after it", "5pm EOD Friday", "2026-10-09T17:00"),
			due("a time before the end of day and tomorrow after it", "5pm end of day tomorrow", "2026-10-08T17:00"),
			due("a time with at before the end and tomorrow after it", "at 5pm EOD tomorrow", "2026-10-08T17:00"),
			due("a time before the end and a weekday with on after it", "5pm EOD on Friday", "2026-10-09T17:00"),
			due("a time before the end and a weekday after a comma", "5pm EOD, Friday", "2026-10-09T17:00"),
			due("a deadline word, a time and the end before a weekday", "by 5pm EOD Friday", "2026-10-09T17:00"),
			due("a time between the end and a weekday", "EOD 5pm Friday", "2026-10-09T17:00"),
			due("a time between the end and a weekday with on", "EOD 5pm on Friday", "2026-10-09T17:00"),
			due("a time before the end and a short Saturday after it", "5pm EOD sat", "2026-10-10T17:00"),
			due("a time before the end and a weekday before by", "Friday by 5pm EOD", "2026-10-09T17:00"),
			due("a time before the end of a named day and its date after a comma", "by 5pm end of Friday, October 16", "2026-10-16T17:00"),
			["the weekday typed in after a time and the end is today, also in the afternoon", { in: "Report 5pm EOD Wednesday", locale: "any", local: "2026-10-07T14:00", title: "Report", d: "2026-10-07T17:00", brief: ["deadline|applied|5pm EOD Wednesday"] }],
			["an hour with no half of the day before the end is a choice on the day after it", { in: "Report at 5 EOD Friday", locale: "any", title: "Report at 5 EOD Friday", chips: ["choice|deadline|at 5 EOD Friday|a=05:00=2026-10-09T05:00/17:00=2026-10-09T17:00"] }],
			due("a time before the end of the week and a weekday after it", "5pm end of week Friday", "2026-10-09T17:00"),
			due("a time between the end of the week and a weekday", "end of week 5pm Friday", "2026-10-09T17:00"),
			due("a time before the end of the week and a weekday with its day number", "5pm end of week Fri 16", "2026-10-16T17:00"),
			// `16` before a word is no day number: the time and the weekday stay apart, as before
			["a time before the end of the week, a weekday, a number and title words", { in: "Report 5pm end of week Fri 16 call Anna", locale: "any", title: "Report call Anna", s: "2026-10-07T17:00", d: "2026-10-09T16:00" }],
			// the day after the end, over a comma or with its own on
			["a month and day with on after it", { in: "Report EOD on Oct 20", locale: "en", title: "Report", d: "2026-10-20", brief: ["deadline|applied|EOD on Oct 20"] }],
			["a month and day with on after a comma", { in: "Report EOD, on Oct 20", locale: "en", title: "Report", d: "2026-10-20", brief: ["deadline|applied|EOD, on Oct 20"] }],
			["a day and month with on after it", { in: "Report EOD on 20 Oct", locale: "en-GB", title: "Report", d: "2026-10-20", brief: ["deadline|applied|EOD on 20 Oct"] }],
			due("a short Saturday after it", "EOD sat", "2026-10-10"),
			due("a weekday after a comma", "EOD, Friday", "2026-10-09"),
			due("tomorrow after a comma", "end of day, tomorrow", "2026-10-08"),
			due("a weekday with on after it", "by end of day on Friday", "2026-10-09"),
			due("a short weekday with a bare day number", "Fri 16 EOD", "2026-10-16"),
			due("a short weekday with a bare day number and a deadline word", "by Fri 16 EOD", "2026-10-16"),
			due("a short weekday with a bare day number before the end of the day", "Fri 16 at the end of the day", "2026-10-16"),
			due("a short weekday with a bare day number before by", "Fri 16 by EOD", "2026-10-16"),
			due("a short weekday with a bare day number after on", "on Fri 16 EOD", "2026-10-16"),
			due("another short weekday with a bare day number after on", "on Mon 12 EOD", "2026-10-12"),
			due("a short weekday with a bare day number after due on", "due on Fri 16 EOD", "2026-10-16"),
			// `at` before EOD, as before the end of day
			due("a day before at EOD", "tomorrow at EOD", "2026-10-08"),
			due("a weekday with its deadline word before at EOD", "by Friday at EOD", "2026-10-09"),
			due("a weekday before at EOD and a time", "Friday at EOD 5pm", "2026-10-09T17:00"),
			due("a short weekday with a bare day number before at EOD", "Fri 16 at EOD", "2026-10-16"),
			due("at EOD before a weekday", "at EOD Friday", "2026-10-09"),
			due("at EOD alone", "at EOD", "2026-10-07"),
			due("a month and day after the end of a named day and a comma", "by end of Friday, October 16", "2026-10-16"),
			["the date of the named day after a comma, before other words", { in: "Send draft by end of Friday, October 16 to Anna", locale: "any", title: "Send draft to Anna", d: "2026-10-16", brief: ["deadline|applied|by end of Friday, October 16"] }],
			["the date of the named day after a comma, day first, before other words", { in: "Send draft by end of Friday, 16 October to Anna", locale: "any", title: "Send draft to Anna", d: "2026-10-16", brief: ["deadline|applied|by end of Friday, 16 October"] }],
			due("a day and month after the end of a named day and a comma", "by end of Friday, 16 October", "2026-10-16"),
			["a date in numbers after the end of a named day and a comma", { in: "Report by end of Friday, 10/16", locale: "en", title: "Report", d: "2026-10-16", brief: ["deadline|applied|by end of Friday, 10/16"] }],
			["a date in numbers, day first", { in: "Report by end of Friday, 16/10", locale: "en-GB", title: "Report", d: "2026-10-16", brief: ["deadline|applied|by end of Friday, 16/10"] }],
			// a day number after the weekday whose end it is
			["the end of a weekday and its day", { in: "Submit by end of Friday 16th", locale: "any", title: "Submit", d: "2026-10-16", brief: ["deadline|applied|by end of Friday 16th"] }],
			["the end of a weekday and its bare day", { in: "Submit end of Friday 16", locale: "any", title: "Submit", d: "2026-10-16", brief: ["deadline|applied|end of Friday 16"] }],
			["the end of a short weekday and its day", { in: "Submit end of Fri the 16th", locale: "any", title: "Submit", d: "2026-10-16" }],
			["the end of the weekday typed in and a later day", { in: "Submit by the end of Wed 14", locale: "any", title: "Submit", d: "2026-10-14" }],
			["the end of a weekday and its day, with a time", { in: "Submit by end of Friday 16 at 5pm", locale: "any", title: "Submit", d: "2026-10-16T17:00" }],
			["the end of a weekday and its day before other words", { in: "Submit by end of Friday 16th to Anna", locale: "any", title: "Submit to Anna", d: "2026-10-16" }],
			["the end of a weekday and its day in the next year, typed on December 31", { in: "Submit by end of Friday 1st", locale: "any", local: "2026-12-31T10:00", title: "Submit", d: "2027-01-01" }],
			["the end of a weekday and its day, typed on that day", { in: "Submit by end of Friday 1", locale: "any", local: "2027-01-01T10:00", title: "Submit", d: "2027-01-01" }],
			["the end of a weekday with a day that is not its is a choice", { in: "Submit by end of Friday 15th", locale: "any", title: "Submit by end of Friday 15th", blocking: ["deadline"], chips: ["choice|deadline|by end of Friday 15th|a=Thu, Oct 15=2026-10-15/Fri, Oct 16=2026-10-16|n=The 15th is a Thursday"] }],
			["the end of a weekday before an amount", { in: "Submit by end of Friday 20 euros", locale: "any", title: "Submit 20 euros", d: "2026-10-09", brief: ["deadline|applied|by end of Friday"] }],
			["the end of a weekday before its month and day", { in: "Submit by end of Friday 16th October", locale: "any", title: "Submit", d: "2026-10-16" }],
			["the end of a weekday and a number beside a repeat, as before", { in: "Submit every week end of Monday 16", locale: "any", title: "Submit 16", rec: "weekly", d: "2026-10-12" }],
			// the `at` of a time in words goes with it, as that of `at 5pm` does
			["noon with at before EOD and a day", { in: "Lunch at noon EOD Friday", locale: "any", title: "Lunch", d: "2026-10-09T12:00", brief: ["deadline|applied|at noon EOD Friday"] }],
			["midnight with at before EOD and a day", { in: "Lunch at midnight EOD Friday", locale: "any", title: "Lunch", d: "2026-10-09T00:00" }],
			["noon with at before the end of the day and a day", { in: "Lunch at noon end of day tomorrow", locale: "any", title: "Lunch", d: "2026-10-08T12:00" }],
			["noon with at before EOD and a day in the next year, typed on December 31", { in: "Lunch at noon EOD tomorrow", locale: "any", local: "2026-12-31T10:00", title: "Lunch", d: "2027-01-01T12:00" }],
		])("#324: a day next to the end of a day is the deadline on that day: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			["a day that starts a repeat", { in: "Report every day starting Friday EOD", locale: "any", title: "Report starting Friday EOD", rec: "daily", blocking: ["scheduled"], brief: ["recurrence|applied|every day", "scheduled|choice|starting Friday EOD"] }],
			["a day after scheduled for", { in: "Report scheduled for Friday EOD", locale: "any", title: "Report scheduled for Friday EOD", blocking: ["scheduled"], brief: ["scheduled|choice|scheduled for Friday EOD"] }],
			["a range of weekdays", { in: "Report Monday to Friday EOD", locale: "any", title: "Report Monday to Friday EOD", brief: [] }],
			["a range of dates", { in: "Trip Oct 12 to Oct 16 EOD", locale: "en", title: "Trip to Oct 16", s: "2026-10-12", d: "2026-10-07", brief: ["scheduled|applied|Oct 12", "deadline|superseded|to Oct 16", "deadline|applied|EOD"] }],
			["a date with its own time", { in: "Meet Bob tomorrow at 3pm, EOD report", locale: "any", title: "Meet Bob report", s: "2026-10-08T15:00", d: "2026-10-07", brief: ["scheduled|applied|tomorrow at 3pm", "deadline|applied|EOD"] }],
			["a weekday with its own time", { in: "Report Friday 5pm EOD", locale: "any", title: "Report", s: "2026-10-09T17:00", d: "2026-10-07" }],
			["a week", { in: "Report next week EOD", locale: "any", title: "Report", s: "2026-10-14", d: "2026-10-07", brief: ["scheduled|applied|next week", "deadline|applied|EOD"] }],
			["a number of days from today", { in: "Report in 3 days EOD", locale: "any", title: "Report", s: "2026-10-10", d: "2026-10-07" }],
			["title words after an end that comes after a comma and a weekday", { in: "Meet Bob Friday, EOD report to Anna", locale: "any", title: "Meet Bob Friday, EOD report to Anna", blocking: ["deadline"], brief: ["deadline|choice|Friday, EOD"] }],
			["title words after an end that comes after a comma and a date", { in: "Lunch tomorrow, end of day summary", locale: "any", title: "Lunch summary", s: "2026-10-08", d: "2026-10-07", brief: ["scheduled|applied|tomorrow", "deadline|applied|end of day"] }],
			["words between the day and the end", { in: "Call Anna tomorrow, report EOD", locale: "any", title: "Call Anna report", s: "2026-10-08", d: "2026-10-07" }],
			["title words after a day that comes after the end and a comma", { in: "Send report EOD, Friday call Bob", locale: "any", title: "Send report call Bob", s: "2026-10-09", d: "2026-10-07" }],
			["the end of a week before a comma and a date", { in: "Report end of week, tomorrow", locale: "any", title: "Report", s: "2026-10-08", d: "2026-10-11", brief: ["deadline|applied|end of week", "scheduled|applied|tomorrow"] }],
			["the end of a week before a comma, a weekday and title words", { in: "Report end of week, Friday call Bob", locale: "any", title: "Report call Bob", s: "2026-10-09", d: "2026-10-11" }],
			["the end of a week to a weekday is a range", { in: "Report end of week to Friday", locale: "any", title: "Report", s: "2026-10-11", d: "2026-10-16" }],
			["the end of the day and a dash before a weekday is a range", { in: "Report EOD - Friday", locale: "any", title: "Report", s: "2026-10-07", d: "2026-10-09" }],
			["a weekday that is also a word, before title words", { in: "Bob sat EOD report", locale: "any", title: "Bob sat EOD report", blocking: ["deadline"], brief: ["deadline|choice|sat EOD"] }],
			["a word that is also a weekday, before title words", { in: "Report EOD sun cream", locale: "any", title: "Report EOD sun cream", brief: ["deadline|suggestion|EOD sun"] }],
			["a date after a comma that is not the named day's, before other words", { in: "Report end of Friday, October 20 call Anna", locale: "any", title: "Report call Anna", s: "2026-10-20", d: "2026-10-09" }],
			["a bare number after a weekday before the end of a longer period", { in: "Report Fri 16 end of month", locale: "any", title: "Report 16", s: "2026-10-09", d: "2026-10-31" }],
			["a weekday that has passed", { in: "Report last Friday EOD", locale: "any", title: "Report last Friday EOD", blocking: ["deadline"], brief: ["deadline|choice|last Friday EOD"] }],
			["a time beside the end and one with the day", { in: "Report EOD 5pm Friday 3pm", locale: "any", title: "Report", s: "2026-10-09T15:00", d: "2026-10-07T17:00" }],
			["title words after a time, the end, a comma and a day", { in: "Send report 5pm EOD, Friday call Bob", locale: "any", title: "Send report call Bob", s: "2026-10-09", d: "2026-10-07T17:00" }],
			["a time before the end of a month and a day after it", { in: "Report by 5pm end of month, Oct 20", locale: "en", title: "Report", s: "2026-10-20", d: "2026-10-31T17:00" }],
		])("#324: not a day next to the end of a day, read as before: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			["before the end of a month", { in: "Pay invoice 23 end of March", locale: "any", title: "Pay invoice 23", d: "2027-03-31", brief: ["deadline|applied|end of March"] }],
			["before the end of the month", { in: "Pay invoice 23 end of month", locale: "any", title: "Pay invoice 23", d: "2026-10-31", brief: ["deadline|applied|end of month"] }],
			["before at the end of the month", { in: "Give Tom 20 at the end of the month", locale: "any", title: "Give Tom 20", d: "2026-10-31", brief: ["deadline|applied|at the end of the month"] }],
			["the end of a range of numbers", { in: "Read pages 10-20 end of next week", locale: "any", title: "Read pages 10-20", d: "2026-10-18", brief: ["deadline|applied|end of next week"] }],
			["a number that could be noon", { in: "Read chapter 12 end of March", locale: "any", title: "Read chapter 12", d: "2027-03-31", brief: ["deadline|applied|end of March"] }],
			["before a comma and the end of a month", { in: "Pay invoice 23, end of March", locale: "any", title: "Pay invoice 23", d: "2027-03-31", brief: ["deadline|applied|end of March"] }],
			["before a dash and the end of a month", { in: "Pay invoice 23 - end of March", locale: "any", title: "Pay invoice 23", d: "2027-03-31", brief: ["deadline|applied|end of March"] }],
			["before a dash and at EOD", { in: "Pay invoice 23 - at EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-07", brief: ["deadline|applied|at EOD"] }],
			["before a dash, a weekday and EOD", { in: "Pay invoice 23 - Friday EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-09", brief: ["deadline|applied|Friday EOD"] }],
			["the day number of a weekday before a dash and EOD, as with 16th", { in: "Report Fri 16 - EOD", locale: "any", title: "Report Fri 16 - EOD" }],
			["the day number of a weekday before a dash and the end of the week", { in: "Report Fri 16 - end of week", locale: "any", title: "Report Fri 16 - end of week" }],
			["before the end of a month with its year", { in: "Pay invoice 23 end of March 2028", locale: "any", title: "Pay invoice 23", d: "2028-03-31" }],
			["before the end of a month with a time after it", { in: "Pay invoice 23 end of March at 5pm", locale: "any", title: "Pay invoice 23", d: "2027-03-31T17:00", brief: ["deadline|applied|end of March at 5pm"] }],
			["before the last day of a month", { in: "Pay invoice 23 last day of March", locale: "any", title: "Pay invoice 23", s: "2027-03-31", brief: ["scheduled|applied|last day of March"] }],
			["before EOD", { in: "Pay invoice 23 EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-07", brief: ["deadline|applied|EOD"] }],
			["before the end of the month in the middle of a title", { in: "Pay invoice 23 end of month report", locale: "any", title: "Pay invoice 23 end of month report", brief: ["deadline|suggestion|end of month"] }],
			["typed on a Saturday, before the end of the week", { in: "Send box 18 end of week", locale: "any", local: "2026-10-10T10:00", title: "Send box 18", d: "2026-10-11", brief: ["deadline|applied|end of week"] }],
			// before a day that stands before the end of a day
			["before tomorrow and EOD", { in: "Pay invoice 23 tomorrow EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-08", brief: ["deadline|applied|tomorrow EOD"] }],
			["before a weekday and EOD", { in: "Pay invoice 23 Friday EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-09", brief: ["deadline|applied|Friday EOD"] }],
			["before a comma, a weekday and at EOD", { in: "Pay invoice 23, Friday at EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-09" }],
			["before a weekday, a comma and the end of the day", { in: "Pay invoice 23 Friday, end of the day", locale: "any", title: "Pay invoice 23", d: "2026-10-09" }],
			["before a weekday with on and EOD", { in: "Pay invoice 23 on Friday EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-09", brief: ["deadline|applied|on Friday EOD"] }],
			["before a month and day with on and EOD", { in: "Pay invoice 23 on Oct 20 EOD", locale: "en", title: "Pay invoice 23", d: "2026-10-20", brief: ["deadline|applied|on Oct 20 EOD"] }],
			["before a weekday with its day number and EOD", { in: "Pay invoice 23 Fri 16 EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-16" }],
			["before a weekday, by and EOD", { in: "Pay invoice 23 Friday by EOD", locale: "any", title: "Pay invoice 23", d: "2026-10-09" }],
			["before a weekday, EOD and a time", { in: "Pay invoice 23 Friday EOD 5pm", locale: "any", title: "Pay invoice 23", d: "2026-10-09T17:00" }],
			["before a weekday and the end of the week", { in: "Pay invoice 23 Friday end of week", locale: "any", title: "Pay invoice 23", d: "2026-10-09" }],
			["before a day with no end of a day after it, as before", { in: "Pay invoice 23 tomorrow", locale: "any", title: "Pay invoice", s: "2026-10-08T23:00" }],
			// and right after it
			["after the end of the month", { in: "Pay rent end of month 23", locale: "any", title: "Pay rent 23", d: "2026-10-31", brief: ["deadline|applied|end of month"] }],
			["after by and the end of the month, and a word", { in: "Pay by end of month 20 euros", locale: "any", title: "Pay 20 euros", d: "2026-10-31", brief: ["deadline|applied|by end of month"] }],
			["after the end of the month and a dash", { in: "Read end of month - 20 pages", locale: "any", title: "Read - 20 pages", d: "2026-10-31", brief: ["deadline|applied|end of month"] }],
			["after the end of the week and a comma, a number that could be noon", { in: "Read by end of week, 12 chapters", locale: "any", title: "Read 12 chapters", d: "2026-10-11", brief: ["deadline|applied|by end of week"] }],
			["after the last day of the month", { in: "Read last day of month 23", locale: "any", title: "Read 23", s: "2026-10-31", brief: ["scheduled|applied|last day of month"] }],
			["after EOD, and a word", { in: "Read EOD 20 pages", locale: "any", title: "Read 20 pages", d: "2026-10-07", brief: ["deadline|applied|EOD"] }],
			["after a weekday and EOD", { in: "Read Friday EOD 23", locale: "any", title: "Read 23", d: "2026-10-09", brief: ["deadline|applied|Friday EOD"] }],
			["a time with at after EOD", { in: "Read EOD at 23", locale: "any", title: "Read", d: "2026-10-07T23:00" }],
			["a time with a colon after EOD", { in: "Read EOD 17:00", locale: "any", title: "Read", d: "2026-10-07T17:00" }],
			// a time with am or pm, a colon or at goes with it
			["a time with pm", { in: "Call 5 pm end of month", locale: "any", title: "Call", d: "2026-10-31T17:00", brief: ["deadline|applied|5 pm end of month"] }],
			["a time with a colon", { in: "Call 17:00 end of month", locale: "any", title: "Call", d: "2026-10-31T17:00", brief: ["deadline|applied|17:00 end of month"] }],
			["a time after at", { in: "Call at 5 end of month", locale: "any", title: "Call at 5 end of month", brief: ["deadline|choice|at 5 end of month"] }],
			// a number before any other date reads as before
			["a number before a weekday", { in: "Pay invoice 23 Friday", locale: "any", title: "Pay invoice", s: "2026-10-09T23:00", brief: ["scheduled|applied|23 Friday"] }],
		])("#324: a bare number beside the end or the last day of a period is title text, never its hour: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			["until the end of a month", { in: "Report every day until end of March", locale: "any", title: "Report", rec: "daily", end: "2027-03-31" }],
			["until the end of the month", { in: "Report every day until the end of the month", locale: "any", title: "Report", rec: "daily", end: "2026-10-31" }],
			["until the last day of next month", { in: "Report every day until last day of next month", locale: "any", title: "Report", rec: "daily", end: "2026-11-30" }],
			["a day next to the end of a day after a repeat is its start", { in: "Report every day Oct 12 EOD", locale: "en", title: "Report", rec: "daily", s: "2026-10-12", brief: ["recurrence|applied|every day", "scheduled|applied|Oct 12 EOD"] }],
			["a day next to the end of a day before a repeat is its start", { in: "Report tomorrow EOD every day", locale: "any", title: "Report", rec: "daily", s: "2026-10-08", brief: ["scheduled|applied|tomorrow EOD", "recurrence|applied|every day"] }],
			["a day next to the end of a day with a deadline word stays a deadline", { in: "Report every day by Friday EOD", locale: "any", title: "Report", rec: "daily", d: "2026-10-09" }],
			["a day next to the end of a day beside a word that only looks like a repeat", { in: "Weekly report Friday EOD", locale: "any", title: "Weekly report", d: "2026-10-09" }],
			["a day next to the end of a day beside a repeat that is not supported", { in: "Report every 3 hours, tomorrow EOD", locale: "any", title: "Report every 3 hours", d: "2026-10-08" }],
			["beside a repeat it is the deadline", { in: "Report every week end of next month", locale: "any", title: "Report", rec: "weekly", d: "2026-11-30" }],
		])("#324: the end and the last day of a period beside a repeat: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			// a period that is over is never filled in
			text("last month", "end of last month", []),
			text("last week", "last day of last week", []),
			text("a day that is over to the end of the month", "Sep 10 to end of the month", []),
			text("a weekday that is over after the end of the day", "EOD last Friday", []),
			text("a day that is over to the last day of this month", "Sep 10 - last day of this month", []),
			text("a month of a year that is over", "end of March 2026", []),
			text("a month of last year", "last day of December 2025", []),
			// periods that are not read
			text("a quarter", "end of quarter", []),
			text("a quarter by its number", "end of Q1", []),
			text("a year by its number", "end of 2027", []),
			text("the weekend", "end of weekend"),
			text("tonight", "end of tonight"),
			text("next before a month name", "end of next March"),
			text("the next month", "end of the next month"),
			text("the current month", "end of the current month", []),
			text("the middle of a month", "mid March"),
			text("early in a month", "early March"),
			text("month end", "month end", []),
			text("EOM", "EOM", []),
			text("the last day of a day", "last day of tomorrow"),
			// the start of a period
			text("the start of next week", "start of next week"),
			text("the beginning of a month", "beginning of March"),
			text("the first day of next month", "first day of next month"),
			// not a period
			text("the end of something else", "end of the project", []),
			text("the last day of something else", "last day of school"),
			text("last day alone", "last day"),
			// other words for a period, and words after it
			text("a year after a month", "end of October next year", ["deadline|suggestion|end of October", "scheduled|suggestion|next year"]),
			text("the following week", "end of the following week", []),
			text("the coming week", "end of the coming week", []),
			text("the current week", "end of the current week", []),
			text("the previous week", "end of the previous week", []),
			text("the past year", "end of the past year"),
			text("EOY", "EOY", []),
			text("year end", "year end", []),
			text("year-end", "year-end", []),
			text("the last day in a month", "last day in October"),
			text("a month to the end of another", "from July to end of August"),
			text("the start of a month to its end", "start of November to end of November", []),
			text("the first day of next week to its last", "first day of next week to last day of next week", []),
			text("a year's own letters after it", "end of year's best list", ["deadline|suggestion|end of year"]),
			// an apostrophe or a dash that joins a word on, also after a deadline word and for the end of a day
			text("a day's own letters after it", "by end of today's meeting", ["deadline|suggestion|by end of today"]),
			text("a day's own letters after a curly apostrophe", "by end of today’s meeting", ["deadline|suggestion|by end of today"]),
			text("a word joined to the week", "by end of week-long sprint", ["deadline|suggestion|by end of week"]),
			text("a word joined to the day", "end of day-care form", ["deadline|suggestion|end of day"]),
			text("a word joined to EOD", "by EOD-ish", ["deadline|suggestion|by EOD"]),
			text("a word joined to the last day of a month", "by last day of March-ish", ["deadline|suggestion|by last day of March"]),
			text("a bare amount of time after it", "end of month 2h", ["deadline|suggestion|end of month"]),
			// something else after it: a loose number is never a day or a time
			text("a number after a month", "end of March 5", [`deadline|suggestion|end of March`]),
			text("a number after the month typed in", "end of Oct 20", [`deadline|suggestion|end of Oct`]),
			text("a year after month", "end of month 2027", [`deadline|suggestion|end of month`]),
			text("a year in brackets after month", "end of month (2027)", [`deadline|suggestion|end of month`]),
			// in the middle or at the start of a title
			["at the start of a title", { in: "End of month report", locale: "any", title: "End of month report", chips: [`suggestion|deadline|End of month|d=2026-10-31|n=${USE}`] }],
			["in the middle of a title", { in: "Plan the end of month party", locale: "any", title: "Plan the end of month party", chips: [`suggestion|deadline|the end of month|d=2026-10-31|n=${USE}`] }],
			["at the start of a title, with the", { in: "End of the month report", locale: "any", title: "End of the month report", chips: [`suggestion|deadline|End of the month|d=2026-10-31|n=${USE}`] }],
			["a month in the middle of a title", { in: "Plan the end of March party", locale: "any", title: "Plan the end of March party", chips: [`suggestion|deadline|the end of March|d=2027-03-31|n=${USE}`] }],
			["a month at the start of a title", { in: "End of March report", locale: "any", title: "End of March report", chips: [`suggestion|deadline|End of March|d=2027-03-31|n=${USE}`] }],
			["the last day at the start of a title", { in: "Last day of March sale", locale: "any", title: "Last day of March sale", chips: [`suggestion|scheduled|Last day of March|d=2027-03-31|n=${USE}`] }],
			["before other words", { in: "the end of the week is near", locale: "any", title: "the end of the week is near", chips: [`suggestion|deadline|the end of the week|d=2026-10-11|n=${USE}`] }],
		])("#324: stays in the title, whole: %s", (_name, row) => checkRow(row));

		// each row is read with no comma after the day or time, and with one
		it.each<[name: string, day: string, phrase: string, words: string, offer: string, read: Pick<Row, "s" | "brief">]>([
			["a weekday, the month ends on it", "Saturday", "end of October", "report", "deadline|d=2026-10-31", { s: "2026-10-10" }],
			["the weekday typed in, the month ends on it", "Wednesday", "end of March", "numbers", "deadline|d=2027-03-31", {}],
			["a weekday, the month ends on another", "Friday", "end of next month", "planning", "deadline|d=2026-11-30", { s: "2026-10-09" }],
			["a weekday before the month", "Friday", "end of the month", "planning", "deadline|d=2026-10-31", { s: "2026-10-09" }],
			["a weekday before the week", "Friday", "end of week", "report", "deadline|d=2026-10-11", { s: "2026-10-09" }],
			["a weekday before the last day of a month", "Saturday", "last day of October", "sale", "scheduled|d=2026-10-31", { s: "2026-10-10" }],
			["a date", "tomorrow", "end of October", "report", "deadline|d=2026-10-31", { s: "2026-10-08" }],
			["a time", "5pm", "end of October", "report", "deadline|d=2026-10-31", { s: "2026-10-07T17:00" }],
		])("#324: before a phrase that stays in the title, %s is read alone", (_name, day, phrase, words, offer, read) => {
			for (const comma of ["", ","]) {
				const today = day === "Wednesday";
				const own = today ? `choice|scheduled|${day}${comma}|a=Today=2026-10-07/Next week=2026-10-14` : `applied|scheduled|${day}${comma}`;
				const [kind, date] = offer.split("|");
				inZones((zone) => {
					const r = parseAt(`Call Anna ${day}${comma} ${phrase} ${words}`, zone);
					expect([r.title, scheduledOf(r), deadlineOf(r), r.blocking], zone).toEqual([today ? `Call Anna ${day}${comma} ${phrase} ${words}` : `Call Anna ${phrase} ${words}`, read.s, undefined, []]);
					// chrono takes the comma after a weekday into its text
					expect(chipLines(r).map((c) => c.replace(`${day},`, day)), zone).toEqual([own.replace(`${day},`, day), `suggestion|${kind}|${phrase}|${date}|n=${USE}`]);
				});
			}
		});

		it("#324: a phrase offered in the middle of a title is filled in when it is accepted", () => {
			inZones((zone) => {
				const input = "End of month report";
				const r = parseAt(input, zone, { decisions: [{ span: { start: 0, end: 12 }, text: "End of month", kind: "accept" }] });
				expect([r.title, deadlineOf(r), briefChips(r)], zone).toEqual(["report", "2026-10-31", ["deadline|applied|End of month"]]);
			});
		});

		it.each<Named>([
			["EOD at the start", { in: "EOD report", locale: "any", title: "report", d: "2026-10-07", brief: ["deadline|applied|EOD"] }],
			// its `at` goes with it only where the phrase ends after it: else it is the title's
			["EOD in the middle after at", { in: "Look at EOD report", locale: "any", title: "Look at report", d: "2026-10-07", brief: ["deadline|applied|EOD"] }],
			["EOD after at before a comma", { in: "Look at EOD, report", locale: "any", title: "Look report", d: "2026-10-07", brief: ["deadline|applied|at EOD"] }],
			["EOD after at before a time and other words", { in: "Call at EOD 5pm about it", locale: "any", title: "Call about it", d: "2026-10-07T17:00" }],
			["EOD after at before an amount at the end", { in: "Pay at EOD 1200", locale: "any", title: "Pay 1200", d: "2026-10-07" }],
			["EOD after at before a day and other words", { in: "Report at EOD Friday to Anna", locale: "any", title: "Report to Anna", d: "2026-10-09" }],
			["end of day in the middle", { in: "Read end of day report", locale: "any", title: "Read report", d: "2026-10-07", brief: ["deadline|applied|end of day"] }],
			["at the end of day in the middle", { in: "Call at the end of day about it", locale: "any", title: "Call about it", d: "2026-10-07", brief: ["deadline|applied|at the end of day"] }],
		])("#324: EOD and end of day are read anywhere, as before: %s", (_name, row) => checkRow(row));

		it.each<Named>([
			["the weekend after end of", { in: "Report end of weekend", locale: "any", title: "Report end of weekend", chips: [`suggestion|scheduled|weekend|d=2026-10-10|n=${USE}`] }],
			["next week after start of", { in: "Report start of next week", locale: "any", title: "Report start of next week", chips: [`suggestion|scheduled|next week|d=2026-10-14|n=${USE}`] }],
			["a weekday after the end of the", { in: "Report end of the Friday", locale: "any", title: "Report end of the Friday", chips: [`suggestion|scheduled|Friday|d=2026-10-09|n=${USE}`] }],
			["a weekday with a day that is not its, which blocks nothing", { in: "Report end of the Friday 15th", locale: "any", title: "Report end of the Friday 15th", blocking: [], brief: ["scheduled|choice|Friday 15th"] }],
			["the end of a weekday with a day that is not its, in the middle of a title, which blocks nothing", { in: "Send end of Friday 15th report", locale: "any", title: "Send end of Friday 15th report", blocking: [], brief: ["deadline|choice|end of Friday 15th"] }],
			["a date further on is read as before", { in: "Report end of the project tomorrow", locale: "any", title: "Report end of the project", s: "2026-10-08" }],
			["a word that only ends in end", { in: "Trip weekend of Oct 20", locale: "en", title: "Trip weekend of", s: "2026-10-20" }],
		])("#324: a date right after the words in front of a period is only offered: %s", (_name, row) => checkRow(row));

		/**
		 * The approved table: every combination of the words in front, the periods, 16 days and the three week starts, with
		 * its result by plain calendar arithmetic. One line per reading: typed on, week starts on, typed, title, scheduled,
		 * due, repeat, separated by tabs.
		 */
		const DAYS = ["2026-10-05", "2026-10-07", "2026-10-09", "2026-10-10", "2026-10-11", "2026-10-31", "2026-11-01", "2026-12-28", "2026-12-31", "2027-01-01", "2027-01-31", "2027-02-28", "2027-03-31", "2027-04-01", "2028-02-01", "2028-02-29"];
		function approvedTable(): string[] {
			const utc = (date: string): DateTime => DateTime.fromISO(date, { zone: "utc" });
			const iso = (d: DateTime | null): string => d?.toISODate() ?? "";
			const monthEnd = (year: number, month: number): DateTime => DateTime.utc(year, month, 1).endOf("month").startOf("day");
			const lastWeekday = { MO: 7, SU: 6, SA: 5 } as const;
			const weekEnd = (today: DateTime, start: WeekStart, plus = 0): DateTime => today.plus({ days: ((((lastWeekday[start] - today.weekday) % 7) + 7) % 7) + 7 * plus });
			const monthPlus = (today: DateTime, n: number): DateTime => today.startOf("month").plus({ months: n }).endOf("month").startOf("day");
			const named = (today: DateTime, month: number, year?: number): DateTime | null => {
				if (year !== undefined) return monthEnd(year, month) >= today ? monthEnd(year, month) : null;
				return monthEnd(today.year, month) >= today ? monthEnd(today.year, month) : monthEnd(today.year + 1, month);
			};
			const short = ["Jan", "Feb", "Mar", "Apr", "Jun", "Jul", "Aug", "Sep", "Sept", "Oct", "Nov", "Dec"];
			const periods = (today: DateTime, start: WeekStart): [string, DateTime | null][] => [
				...["week", "the week", "this week"].map((w): [string, DateTime] => [w, weekEnd(today, start)]),
				["next week", weekEnd(today, start, 1)],
				...["month", "the month", "this month"].map((w): [string, DateTime] => [w, monthPlus(today, 0)]),
				["next month", monthPlus(today, 1)],
				...["year", "the year", "this year"].map((w): [string, DateTime] => [w, monthEnd(today.year, 12)]),
				["next year", monthEnd(today.year + 1, 12)],
				...MONTH_LONG.map((name, i): [string, DateTime | null] => [name, named(today, i + 1)]),
				...short.map((name): [string, DateTime | null] => [name, named(today, MONTH_LONG.findIndex((m) => m.startsWith(name.slice(0, 3))) + 1)]),
				...[today.year - 1, today.year, today.year + 1, 2028].flatMap((y) => [2, 3, 12].map((m): [string, DateTime | null] => [`${MONTH_LONG[m - 1]} ${y}`, named(today, m, y)])),
			];
			const deadlineWords = ["by ", "due ", "due by ", "due on ", "deadline ", "deadline: ", "before "];
			const led = (phrase: string): string[] => deadlineWords.flatMap((a) => ["", "the "].map((t) => `${a}${t}${phrase}`));
			const end = [...["", "the ", "at ", "at the "].map((a) => `${a}end of`), ...led("end of")].map((head): [string, "due"] => [head, "due"]);
			const repeats = ["", "the ", "on ", "on the "].map((a) => `${a}last day of`);
			const last = [...repeats.map((head): [string, "scheduled"] => [head, "scheduled"]), ...led("last day of").map((head): [string, "due"] => [head, "due"])];
			const lines: string[] = [];
			for (const day of DAYS) {
				const today = utc(day);
				for (const start of ["MO", "SU", "SA"] as const) {
					for (const [period, date] of periods(today, start)) {
						// only a week depends on the setting
						if (start !== "MO" && !period.endsWith("week")) continue;
						for (const [head, kind] of [...end, ...last]) {
							const typed = `Report ${head} ${period}`;
							const result = repeats.includes(head) && period === "the month" ? ["Report", "", "", "monthly, last day"] : date === null ? [typed, "", "", ""] : ["Report", kind === "scheduled" ? iso(date) : "", kind === "due" ? iso(date) : "", ""];
							lines.push([day, start, typed, ...result].join("\t"));
						}
					}
					if (start !== "MO") continue;
					for (const [period, date] of [["day", today], ["the day", today], ["today", today], ["tomorrow", today.plus({ days: 1 })]] as const) {
						for (const [head] of end) lines.push([day, start, `Report ${head} ${period}`, "Report", "", iso(date), ""].join("\t"));
					}
				}
			}
			return lines;
		}

		// Built once, for the tests below.
		let table: string[] | undefined;
		const approved = (): string[] => (table ??= approvedTable());

		it("#324: the table of every combination is the approved one, line for line", () => {
			// Its count and the SHA-256 of its text, with its heading line.
			const header = "typed on\tweek starts on\ttyped\ttitle\tscheduled\tdue\trepeat\n";
			expect(approved().length).toBe(33408);
			expect(createHash("sha256").update(header + approved().map((l) => `${l}\n`).join("")).digest("hex")).toBe("e95f1c05e0efa4b40adb3f9d9de1c5c7522e5958fecb76d9e69c98a32b8abf45");
		});

		it.each(DAYS)("#324: every combination of words in front, period and week start reads as approved, typed on %s", (typedOn) => {
			// Each line is read in one of the zones at one of three hours of its day: neither changes a reading.
			const hours = ["00:05", "10:00", "23:55"];
			const lines = approved().filter((line) => line.startsWith(`${typedOn}\t`));
			const wrong: string[] = [];
			lines.forEach((line, i) => {
				const [day, weekStart, typed, ...result] = line.split("\t") as [string, WeekStart, string, ...string[]];
				const zone = ZONES[i % ZONES.length]!;
				const r = parseAt(typed, zone, { local: `${day}T${hours[Math.floor(i / ZONES.length) % hours.length]}`, weekStart });
				const repeat = recOf(r);
				const read = [r.title, scheduledOf(r) ?? "", deadlineOf(r) ?? "", repeat === "monthly:last" ? "monthly, last day" : (repeat ?? "")];
				if (read.join("\t") !== result.join("\t")) wrong.push(`${line} | read: ${read.join(" | ")} in ${zone}`);
			});
			expect(lines.length).toBeGreaterThan(2000);
			expect(wrong.slice(0, 20), `${wrong.length} of ${lines.length} read differently`).toEqual([]);
		});
	});

	describe("a weekday with a day number", () => {
		it.each<Row>([
			{ in: "Party Friday 16th", locale: "any", title: "Party", s: "2026-10-16", brief: ["scheduled|applied|Friday 16th"] },
			{ in: "Party Friday the 16th", locale: "any", title: "Party", s: "2026-10-16", brief: ["scheduled|applied|Friday the 16th"] },
			{ in: "Party Fri 16th", locale: "any", title: "Party", s: "2026-10-16", brief: ["scheduled|applied|Fri 16th"] },
			// a bare number is the day before nothing, punctuation or a time
			{ in: "Party Fri 16", locale: "any", title: "Party", s: "2026-10-16", brief: ["scheduled|applied|Fri 16"] },
			{ in: "Party Fri 16.", locale: "any", title: "Party", s: "2026-10-16" },
			{ in: "Party Fri 16 at 8pm", locale: "any", title: "Party", s: "2026-10-16T20:00", brief: ["scheduled|applied|Fri 16 at 8pm"] },
			{ in: "Party Fri 16?", locale: "any", title: "Party", s: "2026-10-16", brief: ["scheduled|applied|Fri 16"] },
			{ in: "Party Fri 16 9am", locale: "any", title: "Party", s: "2026-10-16T09:00", brief: ["scheduled|applied|Fri 16 9am"] },
			// with `on`, which goes with it
			{ in: "Party on Fri 16", locale: "any", title: "Party", s: "2026-10-16", brief: ["scheduled|applied|on Fri 16"] },
			{ in: "Party on Mon 12 at 8pm", locale: "any", title: "Party", s: "2026-10-12T20:00" },
			{ in: "Party on Friday 16th", locale: "any", title: "Party", s: "2026-10-16", brief: ["scheduled|applied|on Friday 16th"] },
			{ in: "Party scheduled on Fri 16", locale: "any", title: "Party", s: "2026-10-16", brief: ["scheduled|applied|scheduled on Fri 16"] },
			{ in: "Party due on Fri 16", locale: "any", title: "Party", d: "2026-10-16", brief: ["deadline|applied|due on Fri 16"] },
			{ in: "Party on Fri 2 chapters", locale: "any", title: "Party 2 chapters", s: "2026-10-09" },
			{ in: "Party every day on Fri 16", locale: "any", title: "Party", rec: "daily", s: "2026-10-16" },
			{ in: "Party every day starting on Fri 16", locale: "any", title: "Party", rec: "daily", s: "2026-10-16" },
			{ in: "Party Fri 16 at 9", locale: "any", title: "Party Fri 16 at 9", chips: ["choice|scheduled|Fri 16 at 9|a=09:00=2026-10-16T09:00/21:00=2026-10-16T21:00"] },
			{ in: "Party Thurs 15th", locale: "any", title: "Party", s: "2026-10-15", brief: ["scheduled|applied|Thurs 15th"] },
			{ in: "Party Wed 7", locale: "any", title: "Party", s: "2026-10-07", brief: ["scheduled|applied|Wed 7"] },
			// before other words it is title text
			{ in: "Read Friday 2 chapters", locale: "any", title: "Read 2 chapters", s: "2026-10-09", brief: ["scheduled|applied|Friday"] },
			// a weekday that is not the day's: a choice of the day or that weekday, and saving waits for it
			{ in: "Party Friday 15th", locale: "any", title: "Party Friday 15th", blocking: ["scheduled"], chips: ["choice|scheduled|Friday 15th|a=Thu, Oct 15=2026-10-15/Fri, Oct 16=2026-10-16|n=The 15th is a Thursday"] },
			{ in: "Report due Friday 15th", locale: "any", title: "Report due Friday 15th", blocking: ["deadline"], brief: ["deadline|choice|due Friday 15th"] },
			{ in: "Party Sat 3", locale: "any", title: "Party Sat 3", blocking: ["scheduled"], chips: ["choice|scheduled|Sat 3|a=Tue, Nov 3=2026-11-03/Sat, Oct 31=2026-10-31|n=The 3rd is a Tuesday"] },
			// the nearest such weekday before today is the following one
			{ in: "Party Mon 8th", locale: "any", title: "Party Mon 8th", blocking: ["scheduled"], chips: ["choice|scheduled|Mon 8th|a=Thu, Oct 8=2026-10-08/Mon, Oct 12=2026-10-12|n=The 8th is a Thursday"] },
			{ in: "Party Tue 8th", locale: "any", title: "Party Tue 8th", blocking: ["scheduled"], chips: ["choice|scheduled|Tue 8th|a=Thu, Oct 8=2026-10-08/Tue, Oct 13=2026-10-13|n=The 8th is a Thursday"] },
			// an hour with no am or pm stays a choice beside the day's
			{ in: "Party Fri 15 at 7", locale: "any", title: "Party Fri 15 at 7", blocking: ["scheduled"], chips: ["choice|scheduled|Fri 15 at 7|a=Thu, Oct 15, 07:00=2026-10-15T07:00/Thu, Oct 15, 19:00=2026-10-15T19:00/Fri, Oct 16, 07:00=2026-10-16T07:00/Fri, Oct 16, 19:00=2026-10-16T19:00|n=The 15th is a Thursday"] },
			// a later date of the same kind replaces the choice, which then does not block
			{ in: "Party Friday 15th tomorrow", locale: "any", title: "Party Friday 15th", s: "2026-10-08" },
			{ in: "due Friday 15th by Monday", locale: "any", title: "due Friday 15th", d: "2026-10-12" },
			// a date set by hand wins: the choice offers to replace it and does not block
			{ in: "Party Friday 15th", locale: "any", manual: ["scheduled"], title: "Party Friday 15th", chips: ["choice|scheduled|Friday 15th|a=Thu, Oct 15=2026-10-15/Fri, Oct 16=2026-10-16|n=Replace date?"] },
			// a day number no month has is only offered
			{ in: "Party Monday 32nd", locale: "any", title: "Party Monday 32nd", chips: ["suggestion|scheduled|Monday 32nd|d=2026-10-12|n=Use as date?"] },
		])("#6: $in", (row) => checkRow(row));
	});

	describe("a day of the month after on", () => {
		it.each<Row>([
			{ in: "Party on the 20th", locale: "any", title: "Party", s: "2026-10-20", brief: ["scheduled|applied|on the 20th"] },
			// a day already past this month is next month's
			{ in: "Party on the 5th", locale: "any", title: "Party", s: "2026-11-05", brief: ["scheduled|applied|on the 5th"] },
			{ in: "Party on the 20th at 3pm", locale: "any", title: "Party", s: "2026-10-20T15:00", brief: ["scheduled|applied|on the 20th at 3pm"] },
			{ in: "Party on the 31st", locale: "any", title: "Party", s: "2026-10-31", brief: ["scheduled|applied|on the 31st"] },
			// a typed date never means a day already past: the next such day
			{ in: "Party on the 13th", local: "2026-10-14T10:00", title: "Party", s: "2026-11-13" },
			{ in: "Party Oct 2", locale: "any", title: "Party", s: "2027-10-02" },
			{ in: "Call Tuesday", local: "2026-10-14T10:00", title: "Call", s: "2026-10-20" },
			// without `on` a day alone is text
			{ in: "Call the 20th", locale: "any", title: "Call the 20th", brief: [] },
			{ in: "May the 4th be with you", locale: "any", title: "May the 4th be with you", brief: [] },
			{ in: "Dentist Oct the 15th", locale: "any", title: "Dentist Oct the 15th", brief: [] },
		])("#6: $in", (row) => checkRow(row));
	});

	describe("other date words", () => {
		it.each<Row>([
			{ in: "Call next weekday", locale: "any", title: "Call", s: "2026-10-08", brief: ["scheduled|applied|next weekday"] },
			{ in: "Call next weekday", local: "2026-10-09T10:00", title: "Call", s: "2026-10-12" },
			{ in: "Call this morning", locale: "any", title: "Call", s: "2026-10-07", brief: ["scheduled|applied|this morning"] },
			{ in: "Call this afternoon", locale: "any", title: "Call", s: "2026-10-07", brief: ["scheduled|applied|this afternoon"] },
			{ in: "Plan next weekday's plan", locale: "any", title: "Plan next weekday's plan", brief: ["scheduled|suggestion|next weekday"] },
			// the later date wins
			{ in: "Call this morning tomorrow", locale: "any", title: "Call this morning", s: "2026-10-08", brief: ["scheduled|superseded|this morning", "scheduled|applied|tomorrow"] },
		])("#6: $in", (row) => checkRow(row));

		it.each<Row>([
			{ in: "Report in half a quarter", locale: "any", title: "Report in half a quarter", chips: ["suggestion|scheduled|in half a quarter|d=2026-11-21|n=Use as date?"] },
			{ in: "Report in 1.5 quarters", locale: "any", title: "Report in 1.5 quarters", chips: ["suggestion|scheduled|in 1.5 quarters|d=2027-02-21|n=Use as date?"] },
			{ in: "Report by half a quarter", locale: "any", title: "Report by half a quarter", chips: ["suggestion|deadline|by half a quarter|d=2026-11-21|n=Use as date?"] },
			// as a whole number of quarters is
			{ in: "Report in 2 quarters", locale: "any", title: "Report in 2 quarters", chips: ["suggestion|scheduled|in 2 quarters|d=2027-04-07|n=Use as date?"] },
		])("#324: a fraction of a quarter is only offered: $in", (row) => checkRow(row));

		it.each<Row>([
			{ in: "Report day after tomorrow", locale: "any", title: "Report", s: "2026-10-09", brief: ["scheduled|applied|day after tomorrow"] },
			{ in: "Report the day after tomorrow", locale: "any", title: "Report", s: "2026-10-09", brief: ["scheduled|applied|the day after tomorrow"] },
			{ in: "Report day after tomorrow at 5pm", locale: "any", title: "Report", s: "2026-10-09T17:00", brief: ["scheduled|applied|day after tomorrow at 5pm"] },
			{ in: "Report by day after tomorrow", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|by day after tomorrow"] },
			// with the one day counted, as before
			{ in: "Report a day after tomorrow", locale: "any", title: "Report", s: "2026-10-09", brief: ["scheduled|applied|a day after tomorrow"] },
			{ in: "Report one day after tomorrow", locale: "any", title: "Report", s: "2026-10-09", brief: ["scheduled|applied|one day after tomorrow"] },
			{ in: "Report 1 day after tomorrow", locale: "any", title: "Report", s: "2026-10-09", brief: ["scheduled|applied|1 day after tomorrow"] },
			{ in: "Report by a day after tomorrow", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|by a day after tomorrow"] },
			{ in: "Report 2 days after tomorrow", locale: "any", title: "Report", s: "2026-10-10", brief: ["scheduled|applied|2 days after tomorrow"] },
			// over the end of a month
			{ in: "Report day after tomorrow", local: "2026-10-30T10:00", title: "Report", s: "2026-11-01" },
		])("#324: day after tomorrow is two days on: $in", (row) => checkRow(row));

		it.each<Row>([
			{ in: "Report next week Friday", locale: "any", title: "Report", s: "2026-10-16", brief: ["scheduled|applied|next week Friday"] },
			{ in: "Report next week Monday", locale: "any", title: "Report", s: "2026-10-12", brief: ["scheduled|applied|next week Monday"] },
			{ in: "Report next week Sunday", locale: "any", title: "Report", s: "2026-10-18", brief: ["scheduled|applied|next week Sunday"] },
			{ in: "Report next week fri", locale: "any", title: "Report", s: "2026-10-16", brief: ["scheduled|applied|next week fri"] },
			{ in: "Report next week Friday at 5pm", locale: "any", title: "Report", s: "2026-10-16T17:00", brief: ["scheduled|applied|next week Friday at 5pm"] },
			{ in: "Report by next week Friday", locale: "any", title: "Report", d: "2026-10-16", brief: ["deadline|applied|by next week Friday"] },
			// `next week` alone is seven days from today, as before
			{ in: "Report next week", locale: "any", title: "Report", s: "2026-10-14", brief: ["scheduled|applied|next week"] },
			// and so it is before `sat` and `sun`, which are also everyday words
			{ in: "Buy next week sun cream", locale: "any", title: "Buy sun cream", s: "2026-10-14" },
			// a weekday with its day number is read as before
			{ in: "Report next week Friday 16th", locale: "any", title: "Report next week", s: "2026-10-16", brief: ["scheduled|superseded|next week", "scheduled|applied|Friday 16th"] },
			// its date after it is the date, as after a weekday alone
			{ in: "Report next week Friday Oct 16", locale: "any", title: "Report", s: "2026-10-16", brief: ["scheduled|applied|next week Friday Oct 16"] },
			{ in: "Report next week Friday, October 16th", locale: "any", title: "Report", s: "2026-10-16", brief: ["scheduled|applied|next week Friday, October 16th"] },
			{ in: "Report next week Friday 16 October", locale: "any", title: "Report", s: "2026-10-16", brief: ["scheduled|applied|next week Friday 16 October"] },
			{ in: "Report next week Friday 10/16", locale: "en", title: "Report", s: "2026-10-16", brief: ["scheduled|applied|next week Friday 10/16"] },
			{ in: "Report next week Friday 16/10", locale: "en-GB", title: "Report", s: "2026-10-16", brief: ["scheduled|applied|next week Friday 16/10"] },
		])("#324: next week and a weekday is that day of next week: $in", (row) => checkRow(row));

		it("#324: next week and a weekday reads as that weekday and next week do, on every day of two weeks", () => {
			for (let day = 5; day <= 18; day++) {
				const local = `2026-10-${String(day).padStart(2, "0")}T10:00`;
				for (const weekday of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]) {
					inZones((zone) => {
						const after = parseAt(`Call ${weekday} next week`, zone, { local });
						const before = parseAt(`Call next week ${weekday}`, zone, { local });
						expect([before.title, scheduledOf(before)], `${weekday} on ${local} in ${zone}`).toEqual(["Call", scheduledOf(after)]);
					});
				}
			}
		});
	});

	describe("two dates in one sentence", () => {
		it.each<Row>([
			{ in: "Tax form, deadline Friday 16th, scheduled for Monday 12th", locale: "any", title: "Tax form", s: "2026-10-12", d: "2026-10-16", brief: ["deadline|applied|deadline Friday 16th", "scheduled|applied|scheduled for Monday 12th"] },
			{ in: "Report Monday due Friday", locale: "any", title: "Report", s: "2026-10-12", d: "2026-10-09" },
			// two deadlines: the later one wins, the earlier stays title text
			{ in: "Report due Friday due Monday", locale: "any", title: "Report due Friday", d: "2026-10-12", brief: ["deadline|superseded|due Friday", "deadline|applied|due Monday"] },
		])("#6: $in", (row) => checkRow(row));
	});

	describe("deadline words next to other tokens read as by does", () => {
		it.each<Row>([
			{ in: "Report due Friday at 5pm", locale: "any", title: "Report", d: "2026-10-09T17:00", brief: ["deadline|applied|due Friday at 5pm"] },
			{ in: "Report due Friday @Work !1 #home", locale: "any", title: "Report", d: "2026-10-09", cat: "cat-work-0006", pri: 1, tags: ["home"] },
			{ in: "Report due Friday.", locale: "any", title: "Report", d: "2026-10-09" },
			{ in: "Report (due Friday)", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|due Friday"] },
			{ in: "Report (by Friday)", locale: "any", title: "Report", d: "2026-10-09", brief: ["deadline|applied|by Friday"] },
			// a closing bracket goes only with an opening one before it
			{ in: "Note (see Friday)", locale: "any", title: "Note (see )", s: "2026-10-09", brief: ["scheduled|applied|Friday"] },
			{ in: "Meeting Friday) and stuff", locale: "any", title: "Meeting and stuff", s: "2026-10-09", brief: ["scheduled|applied|Friday)"] },
			{ in: "Call (Bob) Friday)", locale: "any", title: "Call (Bob)", s: "2026-10-09", brief: ["scheduled|applied|Friday)"] },
			{ in: "Friday)", locale: "any", title: "Friday)", s: "2026-10-09", brief: ["scheduled|applied|Friday)"] },
			{ in: "Pay rent every month due Friday", locale: "any", title: "Pay rent", rec: "monthly", d: "2026-10-09" },
			{ in: "Report due Monday due Friday", locale: "any", title: "Report due Monday", d: "2026-10-09" },
			{ in: "Report due due due Friday", locale: "any", title: "Report due due", d: "2026-10-09", brief: ["deadline|applied|due Friday"] },
			{ in: 'Report "due Friday"', locale: "any", title: 'Report "due Friday"', brief: [] },
			{ in: "Report \\due Friday", locale: "any", title: "Report due Friday", brief: [] },
			{ in: "Report end of week every week", locale: "any", title: "Report", rec: "weekly", d: "2026-10-11" },
			{ in: "Party Friday 16th at 8pm", locale: "any", title: "Party", s: "2026-10-16T20:00" },
			{ in: "Party Friday 15th at 8pm", locale: "any", title: "Party Friday 15th at 8pm", blocking: ["scheduled"], chips: ["choice|scheduled|Friday 15th at 8pm|a=Thu, Oct 15=2026-10-15T20:00/Fri, Oct 16=2026-10-16T20:00|n=The 15th is a Thursday"] },
			{ in: "Call next weekday at 9am", locale: "any", title: "Call", s: "2026-10-08T09:00" },
			// the day is certain, so a past hour stays today
			{ in: "Call this morning at 9", locale: "any", title: "Call", s: "2026-10-07T09:00" },
			{ in: "Report due 16 Oct", locale: "en-GB", title: "Report", d: "2026-10-16", brief: ["deadline|applied|due 16 Oct"] },
			{ in: "Report due Oct 16", locale: "en-GB", title: "Report", d: "2026-10-16", brief: ["deadline|applied|due Oct 16"] },
		])("#6: $in", (row) => checkRow(row));
	});

	describe("a range of two dates is the schedule and the deadline", () => {
		it.each<Row>(
			([
				{ in: "Trip Oct 20 to Oct 25", title: "Trip", s: "2026-10-20", d: "2026-10-25", dates: ["scheduled|applied|Oct 20", "deadline|applied|to Oct 25"] },
				{ in: "Trip Oct 20 - Oct 25", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				{ in: "Trip Oct 20–Oct 25", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				{ in: "Trip Oct 20 through Oct 25", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				{ in: "Trip from Oct 20 to Oct 25", title: "Trip", s: "2026-10-20", d: "2026-10-25", dates: ["scheduled|applied|from Oct 20", "deadline|applied|to Oct 25"] },
				{ in: "Trip Oct 20 until Oct 25", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				{ in: "Trip Oct 20 till Oct 25", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				{ in: "Trip Monday until Friday", title: "Trip", s: "2026-10-12", d: "2026-10-16" },
				{ in: "Trip Oct 20-25", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				{ in: "Trip Friday to Monday", title: "Trip", s: "2026-10-09", d: "2026-10-12" },
				{ in: "Trip Dec 28 to Jan 3", title: "Trip", s: "2026-12-28", d: "2027-01-03" },
				{ in: "Trip Dec 28 to Jan 3", local: "2027-01-01T10:00", title: "Trip", s: "2027-12-28", d: "2028-01-03" },
				{ in: "Trip Oct 12 till Dec 1", title: "Trip", s: "2026-10-12", d: "2026-12-01" },
				{ in: "Trip tomorrow till Friday", title: "Trip", s: "2026-10-08", d: "2026-10-09" },
				{ in: "Trip 20 Oct to 25 Oct", locale: "en-GB", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				{ in: "Trip 20/10 to 25/10", locale: "en-GB", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				// an end before the start is never guessed: the suggestion it was
				{ in: "Trip Oct 25 to Oct 20", title: "Trip Oct 25 to Oct 20", dates: ["scheduled|suggestion|Oct 25 to Oct 20"] },
				{ in: "Trip Oct 30 to Oct 2", title: "Trip Oct 30 to Oct 2", dates: ["scheduled|suggestion|Oct 30 to Oct 2"] },
				{ in: "Trip Oct 30-2", title: "Trip Oct 30-2", dates: ["scheduled|suggestion|Oct 30-2"] },
				{ in: "Trip Oct 8-6", title: "Trip Oct 8-6", dates: ["scheduled|suggestion|Oct 8-6"] },
				{ in: "Trip 30/10 to 2/10", locale: "en-GB", title: "Trip 30/10 to 2/10", dates: ["scheduled|suggestion|30/10 to 2/10"] },
				{ in: "Trip 30 Oct to 2 Oct", locale: "en-GB", title: "Trip 30 Oct to 2 Oct", dates: ["scheduled|suggestion|30 Oct to 2 Oct"] },
				// the end in the start's year: Feb 29 2027 is no date
				{ in: "Trip Feb 28-29", local: "2026-10-10T10:00", title: "Trip Feb 28-29", dates: ["scheduled|suggestion|Feb 28-29"] },
				// a start that is a choice: when one of its days is after the end, the range stays a suggestion
				{ in: "Trip Wednesday to Oct 9", title: "Trip Wednesday to Oct 9", dates: ["scheduled|suggestion|Wednesday to Oct 9"] },
				// a start that is a choice blocks saving, and its text leaves the title with the end's
				{ in: "Trip Oct 20 to Oct 25 at 5", title: "Trip", d: "2026-10-25", blocking: ["scheduled"], dates: ["scheduled|choice|Oct 20", "deadline|applied|to Oct 25 at 5"] },
				// other spellings of two dates
				{ in: "Trip Mon 12 to Fri 16", title: "Trip", s: "2026-10-12", d: "2026-10-16" },
				{ in: "Trip today to Friday", title: "Trip", s: "2026-10-07", d: "2026-10-09" },
				{ in: "Trip 2026-10-20 to 2026-10-25", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				// one day: the schedule and the deadline both that day
				{ in: "Trip Oct 7 to Oct 7", title: "Trip", s: "2026-10-07", d: "2026-10-07" },
				// with other tokens
				{ in: "Trip Oct 20 to Oct 25 at 9am", title: "Trip", s: "2026-10-20T09:00", d: "2026-10-25" },
				{ in: "Trip Oct 20 to Oct 25 @Home !2", title: "Trip", s: "2026-10-20", d: "2026-10-25", cat: HOME.id, pri: 2, vault: { categories: [...CATEGORIES, HOME] } },
				{ in: "Trip Oct 20 to Oct 25.", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				{ in: "Trip (Oct 20 to Oct 25)", title: "Trip", s: "2026-10-20", d: "2026-10-25" },
				// a typed repeat takes the range as its start and end, with no deadline
				{ in: "Pills every day from Oct 20 to Oct 25", title: "Pills", rec: "daily", s: "2026-10-20", end: "2026-10-25" },
				// a later deadline wins over the range's end, which stays title text
				{ in: "Trip Oct 20 to Oct 25 due Oct 24", title: "Trip to Oct 25", s: "2026-10-20", d: "2026-10-24" },
				// numbers and time ranges are not dates
				{ in: "Pages 3-4", title: "Pages 3-4", brief: [] },
				{ in: "Ages 3-5", title: "Ages 3-5", brief: [] },
				{ in: "Call 555-1234", title: "Call 555-1234", brief: [] },
				{ in: "Meeting 3-4pm", title: "Meeting 3-4pm", brief: ["scheduled|suggestion|3-4pm"] },
				{ in: "Work 9-5pm", title: "Work 9-5pm", brief: ["scheduled|suggestion|9-5pm"] },
			] satisfies Row[]).map((row): Row => ({ locale: "any", ...row })),
		)("#6: $in", (row) => checkRow(row));
	});
});
