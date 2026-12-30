// @vitest-environment happy-dom
import { render } from "preact";
import type { ComponentProps } from "preact";
import { useState } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EDIT_REPEAT_LABEL } from "../../src/app/RecurrenceService";
import { comingDates, explicitRule, repeatEndProblem, repeatRuleProblem, startRecurrence } from "../../src/domain/recurrence";
import type { LocalDate, RepeatEnd, RepeatRule, Task, WeekStart } from "../../src/domain/types";
import { type Chip, readDateText } from "../../src/parsing";
import { type PickerEnv, RepeatCustom, RepeatField, RepeatPicker, RepeatPresets } from "../../src/ui/RepeatPicker";
import { columnPatch, datePatch } from "../../src/ui/board/BoardView";
import { detailsDateText, fullDate } from "../../src/ui/format";
import { groupPatch } from "../../src/ui/groupDrop";
import { chipLabel } from "../../src/ui/quickadd/chipLabels";
import { type RepeatChoice, choiceOfDraft, draftOf, draftProblem, nextDatesText, presetChoice, presetHint, presetOf, repeatLine, repeatRowText, ruleText, shortRuleText, weekdaysFrom, withTime } from "../../src/ui/repeat";
import { DEADLINE_CLEARED_TEXT, hasRepeatEditRequest, isPaneShown, notifyMoved, onRepeatEditRequest, requestRepeatEdit } from "../../src/ui/repeatActions";
import { click, contextMenu, dateLine, keydown, labelledBy, lastNotice, menuItem, mountNode, openProp, pressFocused, pressKey, pressPlain, propButton, propRow, propValue, q, qa, settle, strayAriaLabels, typeInto } from "./app-helpers";
import { cal, cell, entries, entry, entryName, openCalendar } from "./calendar-helpers";
import { FRIDAY, type M7Mount, mountM7, openDetails, rowFor, rowsFor, showInbox, taskById, weeklyFriday } from "./repeat-helpers";
import { checkedOf, openViewMenu, pickItem } from "./view-menu-helpers";
import { useOldSeries } from "../app/old-series";

const ZONE = "Europe/Berlin";

/** What Quick Add gives the picker for a new series from `anchor`; the clock stands at noon of `today`. */
function envOf(anchor: LocalDate, today: LocalDate, weekStart: WeekStart = "MO"): PickerEnv {
	const ctx = { today, zone: ZONE, weekStart, movesOf: () => new Map() };
	return {
		host: { setIcon: (el, icon) => el.setAttribute("data-icon", icon) },
		anchor,
		today,
		weekStart,
		datesOf: (choice, n) => {
			const { recurrence } = startRecurrence({ kind: "date", date: anchor }, choice.rule, choice.end, today, ZONE, weekStart);
			return repeatEndProblem(recurrence.end, recurrence, weekStart) ?? comingDates({ id: "t", recurrence }, [], n, ctx);
		},
		readDate: (text) => readDateText(text, { now: new Date(`${today}T10:00:00.000Z`), zone: ZONE, locale: "en" }),
	};
}

// The parts of the custom editor.
const seg = (root: ParentNode, id: string) => q<HTMLButtonElement>(root, `.cp-segmented [data-option="${id}"]`);
const interval = (root: ParentNode) => q<HTMLInputElement>(root, 'input[aria-label="Interval"]');
const times = (root: ParentNode) => q<HTMLInputElement>(root, 'input[aria-label="Times"]');
const less = (input: HTMLElement) => q<HTMLButtonElement>(input.closest(".cp-stepper")!, '[aria-label^="Decrease "]');
const more = (input: HTMLElement) => q<HTMLButtonElement>(input.closest(".cp-stepper")!, '[aria-label^="Increase "]');
const done = (root: ParentNode) => q<HTMLButtonElement>(root, ".cp-repeat-done");
const sumText = (root: ParentNode) => q(root, ".cp-repeat-sum > div").textContent;
const nextText = (root: ParentNode) => q(root, ".cp-repeat-sum > small").textContent;
const day = (root: ParentNode, d: string) => q<HTMLButtonElement>(root, `.cp-repeat-day[data-day="${d}"]`);
const pressed = (root: ParentNode) => qa(root, '.cp-repeat-day[aria-pressed="true"]').map((b) => b.dataset.day);
const afterSwitch = (root: ParentNode) => q<HTMLButtonElement>(root, '[role="switch"]');
const radio = (root: ParentNode, kind: string) => q<HTMLButtonElement>(root, `[role="radio"][data-kind="${kind}"]`);
const chosen = (root: ParentNode) => qa(root, '[role="radio"][aria-checked="true"]').map((r) => r.dataset.kind);
const select = (root: ParentNode, name: string) => q<HTMLSelectElement>(root, `select[aria-label="${name}"]`);
const endButton = (root: ParentNode) => q<HTMLButtonElement>(root, ".cp-repeat-end");
const endLine = (root: ParentNode) => q<HTMLInputElement>(root, '[aria-label="Type a date"]');

describe("the repeat picker", () => {
	// The repeat picker. Friday 2026-10-09 is the picked date.

	const ANCHOR = "2026-10-09";
	const TODAY = "2026-10-05";
	const env = envOf(ANCHOR, TODAY);

	const rule = (patch: Partial<RepeatRule> = {}): RepeatRule => ({
		freq: "weekly",
		interval: 1,
		weekdays: null,
		monthly: null,
		afterCompletion: false,
		time: null,
		tz: null,
		...patch,
	});
	const never = { kind: "never" } as const;

	afterEach(() => {
		vi.useRealTimers();
	});

	const opt = (root: ParentNode, id: string) => q<HTMLButtonElement>(root, `[data-option="${id}"]`);

	describe("preset helpers", () => {
		it("tells the preset of a value, ignoring time and the end", () => {
			expect(presetOf(null, ANCHOR)).toBe("never");
			expect(presetOf({ rule: rule({ freq: "daily" }), end: never }, ANCHOR)).toBe("daily");
			expect(presetOf({ rule: rule({ weekdays: ["MO", "TU", "WE", "TH", "FR"] }), end: never }, ANCHOR)).toBe("weekday");
			expect(presetOf({ rule: rule(), end: never }, ANCHOR)).toBe("weekly");
			expect(presetOf({ rule: rule({ weekdays: ["FR"] }), end: { kind: "count", count: 3 } }, ANCHOR)).toBe("weekly");
			expect(presetOf({ rule: rule({ weekdays: ["MO"] }), end: never }, ANCHOR)).toBe("custom");
			expect(presetOf({ rule: rule({ freq: "monthly" }), end: never }, ANCHOR)).toBe("monthly");
			expect(presetOf({ rule: rule({ freq: "monthly", monthly: { kind: "day", day: 9 } }), end: never }, ANCHOR)).toBe("monthly");
			expect(presetOf({ rule: rule({ freq: "monthly", monthly: { kind: "day", day: 15 } }), end: never }, ANCHOR)).toBe("custom");
			expect(presetOf({ rule: rule({ interval: 2 }), end: never }, ANCHOR)).toBe("custom");
			expect(presetOf({ rule: rule({ freq: "daily", afterCompletion: true }), end: never }, ANCHOR)).toBe("custom");
			expect(presetOf({ rule: rule({ freq: "yearly" }), end: never }, ANCHOR)).toBe("yearly");
			expect(presetOf({ rule: rule({ freq: "yearly", interval: 2 }), end: never }, ANCHOR)).toBe("custom");
			expect(presetOf({ rule: rule({ freq: "yearly", afterCompletion: true }), end: never }, ANCHOR)).toBe("custom");
		});

		it("builds every preset as a valid rule and keeps the time, the zone and the end of the value it replaces", () => {
			for (const id of ["daily", "weekday", "weekly", "monthly", "yearly"] as const) {
				const c = presetChoice(id, null)!;
				expect(repeatRuleProblem(c.rule), id).toBeNull();
				expect(presetOf(c, ANCHOR), id).toBe(id);
			}
			expect(presetChoice("never", { rule: rule(), end: never })).toBeNull();
			expect(presetChoice("yearly", null, ANCHOR)!.rule).toEqual(rule({ freq: "yearly" }));
			const timed: RepeatChoice = { rule: rule({ time: "09:30", tz: "Europe/Berlin" }), end: { kind: "date", date: "2026-12-31" } };
			const daily = presetChoice("daily", timed)!;
			expect(daily.rule.time).toBe("09:30");
			expect(daily.rule.tz).toBe("Europe/Berlin");
			expect(daily.end).toEqual({ kind: "date", date: "2026-12-31" });
		});

		it("words the Repeat line: Never, or the rule and its end", () => {
			expect(repeatLine(null, ANCHOR, TODAY)).toBe("Never");
			expect(repeatLine({ rule: rule(), end: never }, ANCHOR, TODAY)).toBe("every Fri");
			expect(repeatLine({ rule: rule(), end: { kind: "count", count: 10 } }, ANCHOR, TODAY)).toBe("every Fri · ends after 10 times");
		});

		it("orders the weekdays from the week start", () => {
			expect(weekdaysFrom("MO")[0]).toBe("MO");
			expect(weekdaysFrom("SU")).toEqual(["SU", "MO", "TU", "WE", "TH", "FR", "SA"]);
			expect(weekdaysFrom("SA")[0]).toBe("SA");
		});
	});

	describe("rule wording", () => {
		const timed = (patch: Partial<RepeatRule> = {}): RepeatChoice => ({ rule: rule({ time: "17:00", tz: "Europe/Berlin", weekdays: ["MO"], ...patch }), end: never });

		it("says the time of a timed rule in Quick Add's line, chips and notices", () => {
			expect(repeatLine(timed(), ANCHOR, TODAY)).toBe("every Mon at 17:00");
			expect(ruleText(timed(), ANCHOR)).toBe("every Mon at 17:00");
			expect(ruleText({ rule: rule() }, ANCHOR)).toBe("every Fri");
		});

		// The rule's time is in its own zone. Where the app shows that time as another one, the zone is named after it.
		it.each<[string, string, string | undefined, LocalDate, string, string, string]>([
			["a time the app shows as another one", "America/New_York", "Europe/Berlin", "2026-10-05", "every Mon at 23:00 New York time", "Every Monday, 23:00 New York time", "Repeats every Mon at 23:00 New York time"],
			["a zone named by several words", "America/Argentina/Buenos_Aires", "Europe/Berlin", "2026-10-05", "every Mon at 23:00 Buenos Aires time", "Every Monday, 23:00 Buenos Aires time", "Repeats every Mon at 23:00 Buenos Aires time"],
			["a time in the zone of the app", "Europe/Berlin", "Europe/Berlin", "2026-10-05", "every Mon at 23:00", "Every Monday", "Repeats every Mon at 23:00"],
			["another zone with the same clock", "Europe/Paris", "Europe/Berlin", "2026-10-05", "every Mon at 23:00", "Every Monday", "Repeats every Mon at 23:00"],
			["a zone with the same clock in winter only, in winter", "Africa/Lagos", "Europe/Berlin", "2026-01-05", "every Mon at 23:00", "Every Monday", "Repeats every Mon at 23:00"],
			["a zone with the same clock in winter only, in summer", "Africa/Lagos", "Europe/Berlin", "2026-07-06", "every Mon at 23:00 Lagos time", "Every Monday, 23:00 Lagos time", "Repeats every Mon at 23:00 Lagos time"],
			["no zone to read it in (Quick Add)", "America/New_York", undefined, "2026-10-05", "every Mon at 23:00", "Every Monday", "Repeats every Mon at 23:00"],
		])("#349: %s", (_name, tz, zone, on, sentence, line, label) => {
			const choice = timed({ time: "23:00", tz });
			expect(ruleText(choice, on, zone)).toBe(sentence);
			expect(repeatRowText(choice, on, on, "MO", zone)).toBe(line);
			expect(`Repeats ${withTime("every Mon", choice.rule, zone, on)}`).toBe(label);
		});

		it("#349: the end follows the zone in the Repeat row", () => {
			expect(repeatRowText({ ...timed({ time: "23:00", tz: "America/New_York" }), end: { kind: "count", count: 10 } }, "2026-10-05", "2026-10-05", "MO", "Europe/Berlin")).toBe("Every Monday, 23:00 New York time · ends after 10 times");
		});

		it.each<[string, Partial<RepeatRule>, string, WeekStart?, LocalDate?]>([
			["every day", { freq: "daily" }, "Every day"],
			["every few days", { freq: "daily", interval: 3 }, "Every 3 days"],
			["a week with no picked weekday, which follows the date", {}, "Every Friday"],
			["one weekday", { weekdays: ["WE"] }, "Every Wednesday"],
			["Monday to Friday", { weekdays: ["MO", "TU", "WE", "TH", "FR"] }, "Every weekday"],
			["two weekdays", { weekdays: ["MO", "TH"] }, "Weekly · Mon, Thu"],
			["two weekdays in a row, which are no range", { weekdays: ["MO", "TU"] }, "Weekly · Mon, Tue"],
			["three weekdays in a row", { weekdays: ["TU", "WE", "TH"] }, "Weekly · Tue–Thu"],
			["a range and a day apart", { weekdays: ["MO", "TU", "WE", "SA"] }, "Weekly · Mon–Wed, Sat"],
			["a range over the end of the week", { weekdays: ["MO", "SA", "SU"] }, "Weekly · Mon, Sat, Sun"],
			["the same days in a week that starts on Saturday", { weekdays: ["MO", "SA", "SU"] }, "Weekly · Sat–Mon", "SA"],
			["weekdays in the order of a week that starts on Sunday", { weekdays: ["MO", "SU"] }, "Weekly · Sun, Mon", "SU"],
			["all weekdays", { weekdays: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] }, "Every day"],
			["one weekday every second week", { interval: 2, weekdays: ["MO"] }, "Every 2 weeks · Mon"],
			["six weekdays every second week", { interval: 2, weekdays: ["MO", "TU", "WE", "TH", "FR", "SA"] }, "Every 2 weeks · Mon–Sat"],
			["all weekdays every second week", { interval: 2, weekdays: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] }, "Every 2 weeks · Mon–Sun"],
			["a month with no picked day, which follows the date", { freq: "monthly" }, "Monthly · 9th"],
			["a day of the month", { freq: "monthly", monthly: { kind: "day", day: 23 } }, "Monthly · 23rd"],
			["the last day", { freq: "monthly", monthly: { kind: "lastDay" } }, "Monthly · last day"],
			["a weekday of the month", { freq: "monthly", interval: 2, monthly: { kind: "nth", n: 4, weekday: "WE" } }, "Every 2 months · 4th Wed"],
			["the last weekday of the month", { freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }, "Monthly · last Fri"],
			["a year", { freq: "yearly" }, "Yearly · Oct 9"],
			["every second year", { freq: "yearly", interval: 2 }, "Every 2 years · Oct 9"],
			["a year from Feb 29", { freq: "yearly" }, "Yearly · Feb 29 (or Feb 28)", "MO", "2028-02-29"],
			["from completion", { interval: 2, afterCompletion: true }, "2 weeks after done"],
			["a time, which it leaves out", { weekdays: ["MO"], time: "17:00", tz: ZONE }, "Every Monday"],
		])("#247: the short text says %s", (_name, patch, text, weekStart = "MO", anchor = ANCHOR) => {
			expect(shortRuleText({ rule: rule(patch) }, anchor, weekStart)).toBe(text);
		});

		it("#247: a rule that names no day has the short text of the series' first date, which it follows", () => {
			const text = (freq: RepeatRule["freq"]) => shortRuleText({ rule: rule({ freq }) }, "2026-01-15", "MO");
			expect([text("weekly"), text("monthly"), text("yearly")]).toEqual(["Every Thursday", "Monthly · 15th", "Yearly · Jan 15"]);
		});

		it.each<[RepeatEnd, string]>([
			[never, "Every Friday"],
			[{ kind: "date", date: "2026-12-31" }, "Every Friday · ends Dec 31"],
			[{ kind: "date", date: "2028-03-31" }, "Every Friday · ends Mar 31, 2028"],
			[{ kind: "count", count: 1 }, "Every Friday · ends after 1 time"],
			[{ kind: "count", count: 10 }, "Every Friday · ends after 10 times"],
		])("#247: the Repeat row says the rule and the end %j", (end, text) => {
			expect(repeatRowText({ rule: rule(), end }, ANCHOR, TODAY, "MO")).toBe(text);
			expect(repeatRowText(null, ANCHOR, TODAY, "MO")).toBe("Never");
		});

		it.each<[string, LocalDate[], LocalDate | null, string]>([
			["dates of one month and more to come", ["2026-12-23", "2026-12-24", "2026-12-25"], null, "Next Dec 23, 24, 25 …"],
			["the month again when it changes", ["2026-12-23", "2026-12-30", "2027-01-06"], null, "Next Dec 23, 30, Jan 6 …"],
			["the last date", ["2026-12-23", "2026-12-24", "2026-12-25"], "2027-03-31", "Next Dec 23, 24, 25 … Mar 31"],
			["the month of a last date in the month shown", ["2026-12-01", "2026-12-02", "2026-12-03"], "2026-12-23", "Next Dec 1, 2, 3 … Dec 23"],
			["a last date that is shown, without dots", ["2026-12-23", "2026-12-24", "2026-12-25"], "2026-12-25", "Next Dec 23, 24, 25"],
			["one date", ["2026-12-23"], "2026-12-23", "Next Dec 23"],
			["no date", [], null, "No dates left"],
			["one day of several years", ["2026-12-23", "2027-12-23", "2028-12-23"], null, "Next Dec 23 in 2026, 2027, 2028"],
			["one day of several years and the last of them", ["2026-12-23", "2027-12-23", "2028-12-23"], "2035-12-23", "Next Dec 23 in 2026, 2027, 2028 … 2035"],
			["Feb 29 every fourth year", ["2028-02-29", "2032-02-29", "2036-02-29"], null, "Next Feb 29 in 2028, 2032, 2036"],
			["Feb 29 and the Feb 28 of other years", ["2028-02-29", "2029-02-28", "2030-02-28"], null, "Next Feb 29, 2028, Feb 28, 2029, Feb 28, 2030 …"],
			["the year of a date a year or more ahead", ["2028-01-03", "2028-01-10", "2028-01-17"], null, "Next Jan 3, 2028, Jan 10, 17 …"],
			["the year of a last date a year or more ahead", ["2026-12-23", "2026-12-24", "2026-12-25"], "2028-03-31", "Next Dec 23, 24, 25 … Mar 31, 2028"],
		])("#247: the line of the next dates names %s", (_name, dates, last, text) => {
			expect(nextDatesText({ dates, last }, "2026-12-23", false)).toBe(text);
		});

		it("#247: a repeat that counts from completion names the date after today's completion, with its year when it is another one", () => {
			expect(nextDatesText({ dates: ["2026-12-30"], last: null }, "2026-12-23", true)).toBe("If done today, next Dec 30");
			expect(nextDatesText({ dates: ["2027-01-06"], last: null }, "2026-12-23", true)).toBe("If done today, next Jan 6, 2027");
			expect(nextDatesText({ dates: [], last: null }, "2026-12-23", true)).toBe("If done today, it ends");
		});

		it("the Weekly and Monthly presets name the date's weekday and day when asked to, and agree with their own hint", () => {
			const weekly = presetChoice("weekly", null, "2026-10-09")!;
			expect(weekly.rule.weekdays).toEqual(["FR"]);
			expect(presetOf(weekly, "2026-10-09")).toBe("weekly");
			const monthly = presetChoice("monthly", null, "2026-10-09")!;
			expect(monthly.rule.monthly).toEqual({ kind: "day", day: 9 });
			expect(presetOf(monthly, "2026-10-09")).toBe("monthly");
			expect(presetChoice("weekly", null)!.rule.weekdays).toBeNull();
			expect(presetChoice("monthly", null)!.rule.monthly).toBeNull();
		});
	});

	describe("presets face", () => {
		function presets(value: RepeatChoice | null = null) {
			const onPick = vi.fn();
			const onCustom = vi.fn();
			const root = mountNode(
				<div>
					<span id="lbl">Repeat</span>
					<RepeatPresets {...env} value={value} labelledBy="lbl" cameBack={false} onPick={onPick} onCustom={onCustom} />
				</div>,
			);
			return { root, onPick, onCustom };
		}

		it("is a listbox of the seven presets with the date's own day beside each", () => {
			const { root } = presets();
			const list = q(root, '[role="listbox"]');
			expect(list.getAttribute("aria-labelledby")).toBe("lbl");
			expect(list.hasAttribute("aria-label")).toBe(false);
			const options = [...list.querySelectorAll('[role="option"]')];
			expect(options.map((o) => o.querySelector(".cp-opt-label")?.textContent)).toEqual([
				"Never",
				"Daily",
				"Every weekday",
				"Weekly",
				"Monthly",
				"Yearly",
				"Custom…",
			]);
			expect(opt(root, "weekday").querySelector("small")?.textContent).toBe("Mon–Fri");
			expect(opt(root, "weekly").querySelector("small")?.textContent).toBe("on Friday");
			expect(opt(root, "monthly").querySelector("small")?.textContent).toBe("on the 9th");
			expect(opt(root, "yearly").querySelector("small")?.textContent).toBe("on Oct 9");
			expect(presetHint("yearly", "2028-02-29")).toBe("on Feb 29");
			expect(opt(root, "never").querySelector("small")).toBeNull();
		});

		it("#247: checks the current preset, and an arrow says that Custom… opens more", () => {
			const { root } = presets({ rule: rule({ freq: "daily" }), end: never });
			expect(qa(root, '[data-icon="check"]').map((i) => i.closest<HTMLElement>("[role=option]")!.dataset.option)).toEqual(["daily"]);
			expect(qa(root, '[data-icon="chevron-right"]').map((i) => i.closest<HTMLElement>("[role=option]")!.dataset.option)).toEqual(["custom"]);
		});

		it("marks the current preset: Never without a value, Custom for a rule no preset is", () => {
			expect(opt(presets().root, "never").getAttribute("aria-selected")).toBe("true");
			expect(opt(presets({ rule: rule({ freq: "daily" }), end: never }).root, "daily").getAttribute("aria-selected")).toBe("true");
			expect(opt(presets({ rule: rule({ interval: 3 }), end: never }).root, "custom").getAttribute("aria-selected")).toBe("true");
		});

		it("picks each preset with the right rule", async () => {
			const expected: Record<string, Partial<RepeatRule> | null> = {
				never: null,
				daily: { freq: "daily", interval: 1, weekdays: null },
				weekday: { freq: "weekly", interval: 1, weekdays: ["MO", "TU", "WE", "TH", "FR"] },
				weekly: { freq: "weekly", interval: 1, weekdays: null },
				monthly: { freq: "monthly", interval: 1, monthly: null },
				yearly: { freq: "yearly", interval: 1, weekdays: null, monthly: null, time: null, tz: null },
			};
			for (const [id, want] of Object.entries(expected)) {
				const { root, onPick } = presets({ rule: rule({ freq: "daily" }), end: { kind: "count", count: 4 } });
				await click(opt(root, id));
				expect(onPick, id).toHaveBeenCalledTimes(1);
				const got = onPick.mock.calls[0]![0] as RepeatChoice | null;
				if (want === null) expect(got, id).toBeNull();
				else {
					expect(got!.rule, id).toMatchObject({ ...want, afterCompletion: false });
					expect(got!.end, id).toEqual({ kind: "count", count: 4 });
				}
				render(null, root);
				root.remove();
			}
		});

		it("picking the preset a value already is hands the value back unchanged (nothing to rewrite)", async () => {
			const value: RepeatChoice = { rule: rule({ time: "09:00", tz: "Europe/Berlin" }), end: { kind: "count", count: 3 } };
			const { root, onPick } = presets(value);
			await click(opt(root, "weekly"));
			expect(onPick).toHaveBeenCalledWith(value);
		});

		it("Custom… opens the editor instead of picking", async () => {
			const { root, onPick, onCustom } = presets();
			await click(opt(root, "custom"));
			expect(onCustom).toHaveBeenCalledTimes(1);
			expect(onPick).not.toHaveBeenCalled();
		});

		it("has one tab stop (the selected option) and arrow keys, Home and End move focus", async () => {
			const { root } = presets({ rule: rule({ freq: "daily" }), end: never });
			const options = [...root.querySelectorAll<HTMLElement>('[role="option"]')];
			expect(options.filter((o) => o.tabIndex === 0)).toHaveLength(1);
			expect(opt(root, "daily").tabIndex).toBe(0);
			opt(root, "daily").focus();
			keydown(opt(root, "daily"), "ArrowDown");
			expect(document.activeElement).toBe(opt(root, "weekday"));
			keydown(opt(root, "weekday"), "ArrowUp");
			expect(document.activeElement).toBe(opt(root, "daily"));
			keydown(opt(root, "daily"), "End");
			expect(document.activeElement).toBe(opt(root, "custom"));
			keydown(opt(root, "custom"), "ArrowDown");
			expect(document.activeElement).toBe(opt(root, "custom"));
			keydown(opt(root, "custom"), "Home");
			expect(document.activeElement).toBe(opt(root, "never"));
		});
	});

	describe("custom face", () => {
		function custom(value: RepeatChoice | null = null, extra: Partial<PickerEnv> = {}) {
			const onBack = vi.fn();
			const onDone = vi.fn<(choice: RepeatChoice) => void>();
			const root = mountNode(<RepeatCustom {...env} {...extra} titleId="title" value={value} onBack={onBack} onDone={onDone} />);
			return { root, onBack, onDone, chosenBy: async () => (await click(done(root)), onDone.mock.lastCall![0]) };
		}
		const monthly = (patch: Partial<RepeatRule> = {}): RepeatChoice => ({ rule: rule({ freq: "monthly", ...patch }), end: never });

		it("#247: starts from the picked date: every 1 week, its weekday with a ring, Done on", () => {
			const { root } = custom();
			expect(q(root, "#title").textContent).toBe("Custom repeat");
			expect(qa(root, ".cp-segmented").map((g) => qa(g, "button").map((b) => b.textContent))).toEqual([
				["Day", "Week", "Month", "Year"],
				["Never ends", "Ends on", "Ends after"],
			]);
			expect(seg(root, "weekly").getAttribute("aria-pressed")).toBe("true");
			expect(q(root, ".cp-stepper").textContent).toBe("week");
			expect(interval(root).value).toBe("1");
			expect(pressed(root)).toEqual([]);
			expect(qa(root, ".cp-repeat-day.is-implied").map((b) => b.dataset.day)).toEqual(["FR"]);
			expect([sumText(root), nextText(root)]).toEqual(["Every Friday", "Next Oct 9, 16, 23 …"]);
			expect(done(root).disabled).toBe(false);
		});

		it("#247: with no picked weekday the ring is on the weekday of the series, and the rule names none", async () => {
			const { root, chosenBy } = custom({ rule: rule({ weekdays: ["FR"] }), end: never }, { seriesAnchor: "2026-01-15" });
			expect(root.querySelector(".is-implied")).toBeNull();
			await click(day(root, "FR"));
			expect(q(root, ".is-implied").dataset.day).toBe("TH");
			expect(sumText(root)).toBe("Every Thursday");
			expect((await chosenBy()).rule.weekdays).toBeNull();
		});

		it("builds a weekly rule with picked weekdays, an interval and an end count", async () => {
			const { root, chosenBy } = custom();
			await typeInto(interval(root), "2");
			for (const d of ["WE", "MO", "FR"]) await click(day(root, d));
			expect(pressed(root)).toEqual(["MO", "WE", "FR"]);
			expect(day(root, "MO").getAttribute("aria-label")).toBe("Monday");
			await click(seg(root, "count"));
			await typeInto(times(root), "10");
			expect(sumText(root)).toBe("Every 2 weeks · Mon, Wed, Fri");
			expect(await chosenBy()).toEqual({ rule: rule({ interval: 2, weekdays: ["MO", "WE", "FR"] }), end: { kind: "count", count: 10 } });
		});

		it("shows the weekday buttons from the week start", () => {
			const { root } = custom(null, { weekStart: "SU" });
			expect(qa(root, ".cp-repeat-day").map((b) => b.dataset.day)).toEqual(["SU", "MO", "TU", "WE", "TH", "FR", "SA"]);
		});

		describe("the number", () => {
			it.each([
				["daily", "day", "days"],
				["weekly", "week", "weeks"],
				["monthly", "month", "months"],
				["yearly", "year", "years"],
			])("#247: %s counts in one %s or several %s", async (freq, one, many) => {
				const { root } = custom();
				await click(seg(root, freq));
				const word = () => q(root, ".cp-stepper label span").textContent;
				expect(word()).toBe(one);
				await click(more(interval(root)));
				expect([interval(root).value, word()]).toEqual(["2", many]);
			});

			it.each([
				{ from: "2", key: "ArrowUp", to: "3" },
				{ from: "2", key: "ArrowDown", to: "1" },
				{ from: "1", key: "ArrowDown", to: "1" },
				{ from: "999", key: "ArrowUp", to: "999" },
				{ from: "", key: "ArrowUp", to: "1" },
				{ from: "1500", key: "ArrowDown", to: "999" },
			])("#247: $key on “$from” gives $to, as the button does", async ({ from, key, to }) => {
				const { root } = custom();
				await typeInto(interval(root), from);
				expect(keydown(interval(root), key).defaultPrevented).toBe(true);
				await settle();
				expect(interval(root).value).toBe(to);
				await typeInto(interval(root), from);
				await click((key === "ArrowUp" ? more : less)(interval(root)));
				expect(interval(root).value).toBe(to);
			});

			it("#247: the buttons are off at the ends of the range and keep the focus there", async () => {
				const { root } = custom();
				const off = () => [less, more].map((b) => b(interval(root)).getAttribute("aria-disabled"));
				expect(off()).toEqual(["true", "false"]);
				await typeInto(interval(root), "998");
				expect(off()).toEqual(["false", "false"]);
				more(interval(root)).focus();
				await click(more(interval(root)));
				expect(off()).toEqual(["false", "true"]);
				expect(document.activeElement).toBe(more(interval(root)));
			});

			it.each(["", "0", "1000", "1.5", "1e2", "-3", "two"])("#247: “%s” stays as typed and is a problem", async (text) => {
				const { root, onDone } = custom();
				await typeInto(interval(root), text);
				expect(interval(root).value).toBe(text);
				expect(sumText(root)).toBe("Repeat every 1 to 999.");
				expect(q(root, ".cp-repeat-sum").classList.contains("is-problem")).toBe(true);
				expect(done(root).disabled).toBe(true);
				await click(done(root));
				expect(onDone).not.toHaveBeenCalled();
			});
		});

		it("#247: a problem takes the place of the rule and leaves the second line its height", async () => {
			const { root } = custom();
			expect(q(root, ".cp-repeat-sum").getAttribute("aria-live")).toBe("polite");
			await typeInto(interval(root), "");
			expect(nextText(root)).toBe("\u00a0");
		});

		describe("counting from completion", () => {
			it("#247: fades the weekdays, and turning it off brings the picked ones back", async () => {
				const { root, onDone, chosenBy } = custom({ rule: rule({ interval: 2, weekdays: ["MO", "WE"] }), end: never });
				await click(afterSwitch(root));
				expect(afterSwitch(root).getAttribute("aria-checked")).toBe("true");
				expect(q(root, ".cp-repeat-days").classList.contains("is-faded")).toBe(true);
				expect(pressed(root)).toEqual([]);
				expect(root.querySelector(".is-implied")).toBeNull();
				expect([sumText(root), nextText(root)]).toEqual(["2 weeks after done", "If done today, next Oct 19"]);
				expect((await chosenBy()).rule).toEqual(rule({ interval: 2, afterCompletion: true }));
				await click(afterSwitch(root));
				expect(pressed(root)).toEqual(["MO", "WE"]);
				await click(done(root));
				expect(onDone.mock.lastCall![0].rule).toEqual(rule({ interval: 2, weekdays: ["MO", "WE"] }));
			});

			it.each([
				{ pick: "FR", days: ["MO", "FR"] },
				{ pick: "MO", days: ["MO"] },
			])("#247: picking $pick turns it off, and the day is picked with those from before", async ({ pick, days }) => {
				const { root } = custom({ rule: rule({ weekdays: ["MO"] }), end: never });
				await click(afterSwitch(root));
				await click(day(root, pick));
				expect(afterSwitch(root).getAttribute("aria-checked")).toBe("false");
				expect(pressed(root)).toEqual(days);
			});

			it("#247: fades the choices of a month, and picking one turns it off", async () => {
				const { root, chosenBy } = custom(monthly({ monthly: { kind: "nth", n: -1, weekday: "FR" } }));
				await click(afterSwitch(root));
				expect(q(root, '[role="radiogroup"]').classList.contains("is-faded")).toBe(true);
				expect(chosen(root)).toEqual([]);
				expect((await chosenBy()).rule).toEqual(rule({ freq: "monthly", afterCompletion: true }));
				await click(afterSwitch(root));
				expect(chosen(root)).toEqual(["nth"]);
				await click(afterSwitch(root));
				await typeInto(select(root, "Which one"), "2", "change");
				expect(chosen(root)).toEqual(["nth"]);
				expect(afterSwitch(root).getAttribute("aria-checked")).toBe("false");
				expect((await chosenBy()).rule.monthly).toEqual({ kind: "nth", n: 2, weekday: "FR" });
			});

			it("builds a daily rule: every 3 days", async () => {
				const { root, chosenBy } = custom();
				await typeInto(interval(root), "3");
				await click(seg(root, "daily"));
				expect(root.querySelector(".cp-repeat-days")).toBeNull();
				await click(afterSwitch(root));
				expect(sumText(root)).toBe("3 days after done");
				expect((await chosenBy()).rule).toEqual(rule({ freq: "daily", interval: 3, afterCompletion: true }));
			});
		});

		describe("a month", () => {
			it("#247: offers the date's number, its weekday of the month and the last day", async () => {
				const { root, chosenBy } = custom(monthly(), envOf("2026-10-31", TODAY));
				const group = q(root, '[role="radiogroup"]');
				expect(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent).toBe("Day of the month");
				expect(qa(group, '[role="radio"]').map((r) => r.textContent)).toEqual(["On the 31st or the last day", "On the", "On the last day"]);
				expect(qa(select(root, "Which one"), "option").map((o) => o.textContent)).toEqual(["1st", "2nd", "3rd", "4th", "last"]);
				expect(sumText(root)).toBe("Monthly · 31st");
				expect((await chosenBy()).rule.monthly).toBeNull();

				await click(radio(root, "nth"));
				await typeInto(select(root, "Which one"), "-1", "change");
				await typeInto(select(root, "Weekday"), "FR", "change");
				expect(sumText(root)).toBe("Monthly · last Fri");
				expect((await chosenBy()).rule.monthly).toEqual({ kind: "nth", n: -1, weekday: "FR" });

				await click(radio(root, "lastDay"));
				expect(sumText(root)).toBe("Monthly · last day");
				expect((await chosenBy()).rule.monthly).toEqual({ kind: "lastDay" });

				await click(radio(root, "day"));
				await click(seg(root, "count"));
				expect((await chosenBy()).rule.monthly).toEqual({ kind: "day", day: 31 });
			});

			it.each([
				["2026-10-28", "On the 28th"],
				["2026-10-29", "On the 29th or the last day"],
			])("#247: %s reads “%s”", (anchor, text) => {
				expect(radio(custom(monthly(), envOf(anchor, TODAY)).root, "day").textContent).toBe(text);
			});

			it("changing the weekday or the position of the Nth form selects that form", async () => {
				for (const [name, value] of [["Which one", "2"], ["Weekday", "MO"]] as const) {
					const { root } = custom(monthly());
					expect(chosen(root)).toEqual(["day"]);
					await typeInto(select(root, name), value, "change");
					expect(chosen(root), name).toEqual(["nth"]);
				}
			});

			it("starts the Nth form on the picked date's own position (the 9th of October 2026 is the second Friday)", async () => {
				const { root, chosenBy } = custom(monthly());
				await click(radio(root, "nth"));
				expect((await chosenBy()).rule.monthly).toEqual({ kind: "nth", n: 2, weekday: "FR" });
			});

			it("moves the choice with the arrow keys, round at both ends, with one Tab stop", async () => {
				const { root } = custom(monthly());
				await settle();
				radio(root, "day").focus();
				for (const [key, to] of [["ArrowDown", "nth"], ["ArrowRight", "lastDay"], ["ArrowDown", "day"], ["ArrowUp", "lastDay"], ["ArrowLeft", "nth"]] as const) {
					expect(keydown(document.activeElement as HTMLElement, key).defaultPrevented).toBe(true);
					await settle();
					expect(chosen(root), key).toEqual([to]);
					expect(document.activeElement).toBe(radio(root, to));
					expect(qa(root, '[role="radio"]').filter((r) => r.tabIndex === 0)).toEqual([radio(root, to)]);
				}
			});
		});

		it("#12: a year has no days to pick, and builds every 2 years", async () => {
			const { root, chosenBy } = custom();
			await typeInto(interval(root), "2");
			await click(seg(root, "yearly"));
			expect(root.querySelector('.cp-repeat-days, [role="radiogroup"]')).toBeNull();
			expect([sumText(root), nextText(root)]).toEqual(["Every 2 years · Oct 9", "Next Oct 9 in 2026, 2028, 2030"]);
			expect((await chosenBy()).rule).toEqual(rule({ freq: "yearly", interval: 2 }));
		});

		describe("the end", () => {
			const pickedDay = (root: ParentNode, date: string) => q<HTMLButtonElement>(root, `.cp-cal-day[data-date="${date}"]`);

			it("#247: Ends on without a date opens the month, and a picked day comes back with it on the button", async () => {
				const { root, chosenBy } = custom();
				await click(seg(root, "date"));
				expect(q(root, "#title").textContent).toBe("End date");
				expect(endLine(root).placeholder).toBe("Type a date, such as Mar 31");
				expect(document.activeElement).toBe(pickedDay(root, ANCHOR));
				await click(pickedDay(root, "2026-10-30"));
				expect(q(root, "#title").textContent).toBe("Custom repeat");
				expect(endButton(root).textContent).toBe("Fri, Oct 30, 2026");
				expect(document.activeElement).toBe(endButton(root));
				expect([sumText(root), nextText(root)]).toEqual(["Every Friday", "Next Oct 9, 16, 23 … Oct 30"]);
				expect((await chosenBy()).end).toEqual({ kind: "date", date: "2026-10-30" });
			});

			it("#247: Back leaves the month without a change; a date is then missing", async () => {
				const { root, onBack } = custom();
				await click(seg(root, "date"));
				await typeInto(endLine(root), "Dec 31");
				await click(q(root, ".cp-repeat-back"));
				expect(onBack).not.toHaveBeenCalled();
				expect(document.activeElement).toBe(endButton(root));
				expect(endButton(root).textContent).toBe("Pick a date");
				expect(sumText(root)).toBe("Pick an end date.");
				expect(done(root).disabled).toBe(true);
			});

			it("#247: the date button opens the month on its date; Enter on a typed date takes it", async () => {
				const { root, chosenBy } = custom({ rule: rule(), end: { kind: "date", date: "2027-03-31" } });
				expect(endButton(root).textContent).toBe("Wed, Mar 31, 2027");
				await click(endButton(root));
				expect(endLine(root).value).toBe("Wed, Mar 31, 2027");
				expect(pickedDay(root, "2027-03-31").getAttribute("aria-pressed")).toBe("true");
				await typeInto(endLine(root), "Dec 31");
				expect(q(root, ".cp-cal-title").textContent).toBe("December 2026");
				expect(pickedDay(root, "2026-12-31").getAttribute("aria-pressed")).toBe("true");
				keydown(endLine(root), "Enter");
				await settle();
				expect((await chosenBy()).end).toEqual({ kind: "date", date: "2026-12-31" });
			});

			it.each([
				["foo", "This is not a date."],
				["6pm", "This date has no time."],
				["Dec 31 6pm", "This date has no time."],
			])("#247: “%s” is no end date: %s", async (text, problem) => {
				const { root } = custom();
				await click(seg(root, "date"));
				await typeInto(endLine(root), text);
				expect(endLine(root).closest(".cp-details-field")!.classList.contains("is-bad")).toBe(true);
				expect(endLine(root).title).toBe(problem);
				expect(document.getElementById(endLine(root).getAttribute("aria-describedby")!)?.textContent).toBe(problem);
				keydown(endLine(root), "Enter");
				await settle();
				expect(q(root, "#title").textContent).toBe("End date");
			});

			it("#247: a letter typed on a day goes to the date line", async () => {
				const { root } = custom();
				await click(seg(root, "date"));
				keydown(pickedDay(root, ANCHOR), "d");
				expect(document.activeElement).toBe(endLine(root));
			});

			it("refuses an end before the first date and 0 times", async () => {
				const { root } = custom({ rule: rule(), end: { kind: "date", date: "2026-10-01" } });
				expect(sumText(root)).toBe("Ends before its first date.");
				await click(seg(root, "count"));
				expect([times(root).value, q(times(root).closest(".cp-stepper")!, "label span").textContent]).toEqual(["10", "times"]);
				await typeInto(times(root), "1");
				expect(q(times(root).closest(".cp-stepper")!, "label span").textContent).toBe("time");
				expect(nextText(root)).toBe("Next Oct 9");
				await typeInto(times(root), "0");
				expect(sumText(root)).toBe("End after 1 to 999 times.");
				expect(done(root).disabled).toBe(true);
			});
		});

		it("#247: a repeat its owner refuses says why and cannot be saved", () => {
			const { root } = custom(null, { datesOf: () => "Not here." });
			expect(sumText(root)).toBe("Not here.");
			expect(done(root).disabled).toBe(true);
		});

		it("opens on the value being edited, keeping its time and zone", async () => {
			const value: RepeatChoice = { rule: rule({ interval: 2, weekdays: ["TU", "TH"], time: "09:30", tz: ZONE }), end: { kind: "count", count: 5 } };
			const { root, chosenBy } = custom(value);
			expect(interval(root).value).toBe("2");
			expect(pressed(root)).toEqual(["TU", "TH"]);
			expect(times(root).value).toBe("5");
			expect(await chosenBy()).toEqual(value);
		});

		it("#247: Done without a change hands back the value as it is stored, also when something was changed and changed back", async () => {
			// A day number has no meaning while the repeat counts from completion; a file may still hold one.
			const stored: RepeatChoice = { rule: rule({ freq: "monthly", monthly: { kind: "day", day: 15 }, afterCompletion: true }), end: never };
			const { chosenBy, root } = custom(stored);
			expect(await chosenBy()).toBe(stored);
			await click(more(interval(root)));
			expect((await chosenBy()).rule).toMatchObject({ interval: 2, monthly: null });
			await click(less(interval(root)));
			expect(await chosenBy()).toBe(stored);
		});

		it("Back leaves without a value; the interval has the focus and is selected at the start", async () => {
			const { root, onBack, onDone } = custom({ rule: rule({ interval: 12 }), end: never });
			await settle();
			expect(document.activeElement).toBe(interval(root));
			expect([interval(root).selectionStart, interval(root).selectionEnd]).toEqual([0, 2]);
			await click(q(root, '.cp-repeat-back[aria-label="Back"]'));
			expect(onBack).toHaveBeenCalledTimes(1);
			expect(onDone).not.toHaveBeenCalled();
		});

		it("draft helpers: a draft always describes a rule the domain accepts or names the problem", () => {
			const d = draftOf(null, ANCHOR);
			for (const freq of ["daily", "weekly", "monthly", "yearly"] as const)
				for (const monthKind of ["day", "nth", "lastDay"] as const)
					for (const after of [false, true]) {
						const draft = { ...d, freq, monthKind, after, days: ["MO" as const] };
						expect(draftProblem(draft)).toBeNull();
						expect(repeatRuleProblem(choiceOfDraft(draft).rule)).toBeNull();
						expect(choiceOfDraft(draft).rule.afterCompletion).toBe(after);
					}
		});
	});

	describe("the picker on its own", () => {
		function picker(value: RepeatChoice | null = null) {
			const onDone = vi.fn();
			const onClose = vi.fn();
			const outer = vi.fn();
			const root = mountNode(
				<div onKeyDown={outer}>
					<RepeatPicker {...env} value={value} onDone={onDone} onClose={onClose} />
				</div>,
			);
			return { root, onDone, onClose, outer };
		}
		const nameOf = (root: HTMLElement) => labelledBy(q(root, '[role="dialog"]'));

		it("#247: is a dialog named by what it shows: the presets, the editor or the end date", async () => {
			const { root } = picker({ rule: rule(), end: never });
			expect(q(root, '[role="dialog"]').hasAttribute("aria-label")).toBe(false);
			expect(nameOf(root)).toBe("Repeat");
			expect(q(root, ".cp-pop-body").textContent).toMatch(/^RepeatNever/);
			expect(opt(root, "weekly").getAttribute("aria-selected")).toBe("true");
			await click(opt(root, "custom"));
			expect(nameOf(root)).toBe("Custom repeat");
			await click(seg(root, "date"));
			expect(nameOf(root)).toBe("End date");
		});

		it("picks a preset at once, and Custom… then Done returns the custom value", async () => {
			const { root, onDone } = picker();
			await click(opt(root, "daily"));
			expect((onDone.mock.calls[0]![0] as RepeatChoice).rule.freq).toBe("daily");
			await click(opt(root, "custom"));
			await click(done(root));
			expect(onDone).toHaveBeenCalledTimes(2);
			expect((onDone.mock.calls[1]![0] as RepeatChoice).rule).toMatchObject({ freq: "weekly", interval: 1 });
		});

		it("Back from Custom returns to the presets with focus on Custom…", async () => {
			const { root } = picker();
			await click(opt(root, "custom"));
			await click(q(root, ".cp-repeat-back"));
			expect(root.querySelector(".cp-repeat-custom")).toBeNull();
			expect(document.activeElement).toBe(opt(root, "custom"));
		});

		it("Escape closes only the picker, from each face: the key stops there", async () => {
			const { root, onClose, outer } = picker();
			expect(keydown(opt(root, "never"), "Escape").defaultPrevented).toBe(true);
			expect(onClose).toHaveBeenCalledTimes(1);
			await click(opt(root, "custom"));
			keydown(interval(root), "Escape");
			expect(onClose).toHaveBeenCalledTimes(2);
			await click(seg(root, "date"));
			keydown(endLine(root), "Escape");
			expect(onClose).toHaveBeenCalledTimes(3);
			expect(outer).not.toHaveBeenCalled();
		});

		it("keeps Tab inside the picker", async () => {
			const { root } = picker();
			await click(opt(root, "custom"));
			done(root).focus();
			expect(keydown(done(root), "Tab").defaultPrevented).toBe(true);
			expect(document.activeElement).toBe(q(root, ".cp-repeat-back"));
		});

		it("puts aria-label only on controls (Obsidian shows a tooltip for any element that has one)", async () => {
			const { root } = picker();
			await click(opt(root, "custom"));
			for (const unit of ["weekly", "monthly"]) {
				await click(seg(root, unit));
				await click(seg(root, "count"));
				expect(strayAriaLabels(root, ["button", "input", "select"])).toEqual([]);
				for (const group of qa(root, '[role="group"], [role="radiogroup"]')) expect(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent).not.toBe("");
			}
		});
	});

	describe("the Repeat field", () => {
		type FieldProps = Pick<ComponentProps<typeof RepeatField>, "value" | "onChange" | "disabled" | "title">;
		/** The field with an owner that opens and closes it, as the Quick Add window does. */
		function Field(props: FieldProps) {
			const [open, setOpen] = useState(false);
			return <RepeatField host={env.host} text={repeatLine(props.value, ANCHOR, TODAY)} env={() => env} open={open} onOpenChange={setOpen} {...props} />;
		}

		it("shows the rule on its button, opens the picker in place and applies a pick", async () => {
			const onChange = vi.fn();
			const root = mountNode(<Field value={null} onChange={onChange} />);
			const button = q<HTMLButtonElement>(root, ".cp-repeat-button");
			expect(button.textContent).toBe("Never");
			expect(button.getAttribute("aria-expanded")).toBe("false");
			expect(button.getAttribute("aria-haspopup")).toBe("dialog");
			await click(button);
			expect(button.getAttribute("aria-expanded")).toBe("true");
			expect(root.querySelector(".cp-repeat-pop")).not.toBeNull();
			await click(opt(root, "weekday"));
			expect(onChange).toHaveBeenCalledTimes(1);
			expect((onChange.mock.calls[0]![0] as RepeatChoice).rule.weekdays).toEqual(["MO", "TU", "WE", "TH", "FR"]);
			expect(root.querySelector(".cp-repeat-pop")).toBeNull();
		});

		it("shows an existing rule with its end and returns focus to the button on Escape", async () => {
			const root = mountNode(<Field value={{ rule: rule(), end: { kind: "count", count: 3 } }} onChange={() => undefined} />);
			const button = q<HTMLButtonElement>(root, ".cp-repeat-button");
			expect(button.textContent).toBe("every Fri · ends after 3 times");
			await click(button);
			keydown(opt(root, "weekly"), "Escape");
			await settle();
			expect(root.querySelector(".cp-repeat-pop")).toBeNull();
			expect(document.activeElement).toBe(button);
		});

		it("#4: a press on a part of the picker that takes no focus leaves Escape working", async () => {
			const root = mountNode(<Field value={null} onChange={() => undefined} />);
			await click(q(root, ".cp-repeat-button"));
			await pressPlain(q(root, ".cp-pop-body"));
			await pressFocused("Escape");
			expect([root.querySelector(".cp-repeat-pop"), document.activeElement]).toEqual([null, q(root, ".cp-repeat-button")]);
		});

		it("can be disabled with a title (a subtask does not repeat)", () => {
			const root = mountNode(<Field value={null} onChange={() => undefined} disabled title="A subtask cannot repeat" />);
			const button = q<HTMLButtonElement>(root, ".cp-repeat-button");
			expect(button.disabled).toBe(true);
			expect(button.title).toBe("A subtask cannot repeat");
		});
	});
});

describe("the picker with series, panes and the calendar", () => {
	useOldSeries();

	// Repeating tasks: timed series moves, re-anchor notices, selection of history rows, the
	// "Edit repeat…" request, the calendar's missed occurrences and the details picker's anchor.


	const timedWeekly = { kind: "datetime", local: `${FRIDAY}T07:00`, tz: "Europe/Berlin" } as const;
	const create = async (m: M7Mount, title: string, extra: Record<string, unknown> = {}) =>
		(await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: FRIDAY }, repeat: weeklyFriday, ...extra } as never)).task;

	describe("a timed series keeps its time when its date moves", () => {
		it("the board's patches move the current occurrence, keeping time and zone; a plain task is unchanged", async () => {
			const m = await mountM7();
			const t = await create(m, "Gym", { scheduled: timedWeekly });
			const spec = m.h.app.effectiveSchedule(taskById(m, t.id));
			expect(spec).toEqual(timedWeekly);
			expect(datePatch(t, "2026-10-12", ZONE, spec)).toEqual({ scheduled: { kind: "datetime", local: "2026-10-12T07:00", tz: ZONE } });
			// Its own current date is no change.
			expect(datePatch(t, FRIDAY, ZONE, spec)).toEqual({});
			const ctx = m.h.app.queryContext();
			const column = { id: "2026-10-12", title: "", date: "2026-10-12", acceptsDrop: true, cards: [], completed: [] };
			expect(columnPatch(t, column, ctx, spec)).toEqual({ scheduled: { kind: "datetime", local: "2026-10-12T07:00", tz: ZONE } });
			expect(groupPatch(t, { kind: "date", date: "2026-10-12" }, ctx, spec)).toEqual({ scheduled: { kind: "datetime", local: "2026-10-12T07:00", tz: ZONE } });
			// Without the schedule the series (scheduled null) would have become all-day: the bug.
			expect(datePatch(t, "2026-10-12", ZONE)).toEqual({ scheduled: { kind: "date", date: "2026-10-12" } });
			const plain = (await m.h.app.tasks.create({ title: "Plain", scheduled: { kind: "datetime", local: `${FRIDAY}T19:00`, tz: ZONE } })).task;
			expect(datePatch(plain, "2026-10-12", ZONE)).toEqual({ scheduled: { kind: "datetime", local: "2026-10-12T19:00", tz: ZONE } });
		});

		it("'Schedule for tomorrow' on a timed series re-anchors it at the same time", async () => {
			const m = await mountM7();
			m.answer.value = "later";
			const t = await create(m, "Gym", { scheduled: timedWeekly });
			const section = await showInbox(m);
			menuItem(await contextMenu(m, rowFor(section, "Gym")), "Schedule for tomorrow").run();
			await settle();
			const rec = taskById(m, t.id).recurrence!;
			expect(rec.anchor).toBe("2026-10-02");
			expect(rec.versions.at(-1)!.rule).toMatchObject({ time: "07:00", tz: ZONE });
			expect(m.h.app.effectiveSchedule(taskById(m, t.id))).toEqual({ kind: "datetime", local: "2026-10-02T07:00", tz: ZONE });
		});
	});

	describe("re-anchor notices", () => {
		/** The service answers `reanchored` the way the real service does; the real write still runs. */
		function reanchoring(m: M7Mount, reanchored: { date: string; endCleared: boolean }) {
			const orig = m.h.app.tasks.update.bind(m.h.app.tasks);
			vi.spyOn(m.h.app.tasks, "update").mockImplementation(async (...args) => ({ ...(await orig(...args)), reanchored }));
		}

		it("a Schedule for… item on a series says the series now repeats from the new date, and whether its end was removed", async () => {
			const m = await mountM7();
			m.answer.value = "later";
			await create(m, "Weekly review");
			reanchoring(m, { date: "2026-10-02", endCleared: true });
			const section = await showInbox(m);
			menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Schedule for tomorrow").run();
			await settle();
			expect(lastNotice(m)).toEqual({ message: '"Weekly review" now repeats from Tomorrow. Its end was removed.', label: "Edit task" });
			expect(lastNotice(m)?.label).toBe(m.h.app.store.undoLabel);
		});

		it("without endCleared the notice has no end sentence; a plain task's date change has no notice", async () => {
			const m = await mountM7();
			m.answer.value = "later";
			await create(m, "Weekly review");
			await m.h.app.tasks.create({ title: "Plain" });
			const section = await showInbox(m);
			reanchoring(m, { date: "2026-10-02", endCleared: false });
			menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Schedule for tomorrow").run();
			await settle();
			expect(lastNotice(m)?.message).toBe('"Weekly review" now repeats from Tomorrow.');
			vi.restoreAllMocks();
			const before = m.notices.length;
			menuItem(await contextMenu(m, rowFor(section, "Plain")), "Schedule for tomorrow").run();
			await settle();
			expect(m.notices.length).toBe(before);
		});

		it("no notice when the write changed nothing", async () => {
			const m = await mountM7();
			m.answer.value = "later";
			await create(m, "Weekly review");
			const orig = m.h.app.tasks.update.bind(m.h.app.tasks);
			vi.spyOn(m.h.app.tasks, "update").mockImplementation(async (...args) => ({ ...(await orig(...args)), changed: false, reanchored: { date: FRIDAY, endCleared: false } }));
			const section = await showInbox(m);
			menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Schedule for tomorrow").run();
			await settle();
			expect(m.notices).toEqual([]);
		});

		it("the notice of a repeat that moved as a whole words its new date relative to today", async () => {
			const m = await mountM7();
			const result = { task: { title: "X" } as Task, warnings: [], reanchored: { date: FRIDAY, endCleared: false } };
			notifyMoved(m.host, {}, result, "Move task", m.h.app.store.undoMark());
			expect(lastNotice(m)).toEqual({ message: '"X" now repeats from Fri, Oct 9.', label: "Move task" });
		});
	});

	describe("selection and the Edit repeat… request", () => {
		it("selecting a series marks its open row, not its Completed history rows", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			await m.h.app.recurrence.complete(t.id);
			const section = await showInbox(m);
			await click(section.querySelector(".cp-completed-toggle"));
			await click(rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === undefined));
			const rows = rowsFor(section, "Weekly review");
			expect(rows).toHaveLength(2);
			expect(rows.filter((r) => r.classList.contains("is-selected")).map((r) => r.dataset.occurrence)).toEqual([undefined]);
			expect(rows.find((r) => r.dataset.occurrence !== undefined)!.getAttribute("aria-selected")).toBe("false");
		});

		it("the first visible pane takes the request and it is spent; a later mount does not open the picker", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const seen: string[] = [];
			const off = onRepeatEditRequest((id) => {
				seen.push(id);
				return false; // a hidden copy: declines
			});
			requestRepeatEdit(t.id);
			expect(seen).toEqual([t.id]);
			// Nobody took it: a pane mounting now (visible) still finds it, once.
			expect(hasRepeatEditRequest(t.id, false)).toBe(false);
			expect(hasRepeatEditRequest(t.id)).toBe(true);
			expect(hasRepeatEditRequest(t.id)).toBe(false);
			off();
			// A listener that takes it spends it.
			const take = onRepeatEditRequest(() => true);
			requestRepeatEdit(t.id);
			expect(hasRepeatEditRequest(t.id)).toBe(false);
			take();
		});

		it("re-selecting the task after the picker closed does not open it again", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const section = await showInbox(m);
			menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Edit repeat…").run();
			await settle();
			expect(section.querySelector(".cp-details .cp-repeat-pop")).not.toBeNull();
			await click(q(section, ".cp-details-close"));
			await click(rowFor(section, "Weekly review"));
			expect(section.querySelector(".cp-details .cp-repeat-pop")).toBeNull();
			expect(hasRepeatEditRequest(t.id)).toBe(false);
		});

		it("#106: selecting another task closes the Custom repeat editor, so its draft is never written to that task", async () => {
			const m = await mountM7();
			await create(m, "Alpha", { repeat: { rule: { ...weeklyFriday.rule, interval: 3 } } });
			const b = await create(m, "Bravo", { repeat: { rule: { ...weeklyFriday.rule, freq: "daily", weekdays: null } } });
			const section = await showInbox(m);
			await click(rowFor(section, "Alpha"));
			await openProp(q(section, ".cp-details"), "repeat");
			await click(q(section, '.cp-details [data-option="custom"]'));
			expect(section.querySelector(".cp-details .cp-repeat-custom")).not.toBeNull();
			const rule = taskById(m, b.id).recurrence;
			await click(rowFor(section, "Bravo"));
			expect(q<HTMLInputElement>(section, ".cp-details .cp-details-title").value).toBe("Bravo");
			expect(section.querySelector(".cp-details .cp-repeat-pop")).toBeNull();
			expect(propValue(q(section, ".cp-details"), "repeat")).toBe("Every day");
			expect(taskById(m, b.id).recurrence).toBe(rule);
		});

		it("#106: a picker opened by Edit repeat… does not open again for another task, nor when coming back", async () => {
			const m = await mountM7();
			await create(m, "Alpha");
			await create(m, "Bravo");
			const section = await showInbox(m);
			menuItem(await contextMenu(m, rowFor(section, "Alpha")), "Edit repeat…").run();
			await settle();
			expect(section.querySelector(".cp-details .cp-repeat-pop")).not.toBeNull();
			await click(rowFor(section, "Bravo"));
			expect(section.querySelector(".cp-details .cp-repeat-pop")).toBeNull();
			await click(rowFor(section, "Alpha"));
			expect(section.querySelector(".cp-details .cp-repeat-pop")).toBeNull();
			menuItem(await contextMenu(m, rowFor(section, "Bravo")), "Edit repeat…").run();
			await settle();
			expect(q<HTMLInputElement>(section, ".cp-details .cp-details-title").value).toBe("Bravo");
			expect(section.querySelector(".cp-details .cp-repeat-pop")).not.toBeNull();
		});
	});

	describe("the details picker names the current occurrence", () => {
		it("a series anchored on a Monday and due on a Friday hints from the Friday, and Weekly and Monthly store that weekday and day", async () => {
			const m = await mountM7();
			// Every Monday and Friday from Monday Oct 5; completing the Monday leaves Friday Oct 9 as the current occurrence.
			const t = (
				await m.h.app.tasks.create({
					title: "Review",
					scheduled: { kind: "date", date: "2026-10-05" },
					repeat: { rule: { ...weeklyFriday.rule, weekdays: ["MO", "FR"] } },
				} as never)
			).task;
			await m.h.app.recurrence.complete(t.id);
			expect(m.h.app.effectiveSchedule(taskById(m, t.id))).toEqual({ kind: "date", date: FRIDAY });
			const section = await showInbox(m);
			await click(rowFor(section, "Review"));
			await openProp(q(section, ".cp-details"), "repeat");
			const opt = (id: string) => q(section, `.cp-details [data-option="${id}"]`);
			// The series' own anchor (Monday the 5th) must not be what the hints say.
			expect(opt("weekly").querySelector("small")?.textContent).toBe("on Friday");
			expect(opt("monthly").querySelector("small")?.textContent).toBe("on the 9th");
			await click(opt("weekly"));
			expect(taskById(m, t.id).recurrence?.versions.at(-1)?.rule.weekdays).toEqual(["FR"]);
			await openProp(q(section, ".cp-details"), "repeat");
			await click(opt("monthly"));
			expect(taskById(m, t.id).recurrence?.versions.at(-1)?.rule).toMatchObject({ freq: "monthly", monthly: { kind: "day", day: 9 } });
		});

		it("a month-end series due on the 30th still reads, and keeps, the 31st (Quick Add 'every month' on the 31st)", async () => {
			const m = await mountM7();
			const monthly = { ...weeklyFriday.rule, freq: "monthly" } as const;
			const t = (await m.h.app.tasks.create({ title: "Rent", scheduled: { kind: "date", date: "2026-10-31" }, repeat: { rule: monthly } } as never)).task;
			await m.h.app.recurrence.complete(t.id);
			expect(m.h.app.effectiveSchedule(taskById(m, t.id))).toEqual({ kind: "date", date: "2026-11-30" });
			const section = await showInbox(m);
			await click(rowFor(section, "Rent"));
			await click(q(section, ".cp-details .cp-due-chip"));
			expect(propValue(q(section, ".cp-details"), "repeat")).toBe("Monthly · 31st");
			expect(rowFor(section, "Rent").querySelector(".cp-meta-repeat")?.getAttribute("aria-label")).toContain("31st");
			// Custom → Done with nothing changed is no edit; in particular it never stores the 30th (Dec 30, Jan 30, Mar 30).
			await openProp(q(section, ".cp-details"), "repeat");
			await click(q(section, '.cp-details [data-option="custom"]'));
			expect(radio(section, "day").textContent).toBe("On the 31st or the last day");
			expect(chosen(section)).toEqual(["day"]);
			const before = JSON.stringify(taskById(m, t.id).recurrence);
			await click(q(section, ".cp-details .cp-repeat-done"));
			expect(JSON.stringify(taskById(m, t.id).recurrence)).toBe(before);
			expect(m.notices).toEqual([]);
			// Changing something else in Custom keeps the 31st.
			await openProp(q(section, ".cp-details"), "repeat");
			await click(q(section, '.cp-details [data-option="custom"]'));
			await click(seg(section, "count"));
			await click(q(section, ".cp-details .cp-repeat-done"));
			const rec = taskById(m, t.id).recurrence!;
			expect(rec.end).toEqual({ kind: "count", count: 10 });
			// The rule still means the 31st (stored as "the anchor's day" or spelled out), never the 30th.
			expect(explicitRule(rec.versions.at(-1)!.rule, rec.anchor).monthly).toEqual({ kind: "day", day: 31 });
			expect(m.h.app.effectiveSchedule(taskById(m, t.id))).toEqual({ kind: "date", date: "2026-11-30" });
		});

		it("a weekly series with no picked weekday shows its own anchor's weekday pressed in Custom, and nothing is written until Done", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const section = await showInbox(m);
			await click(rowFor(section, "Weekly review"));
			await openProp(q(section, ".cp-details"), "repeat");
			await click(q(section, '.cp-details [data-option="custom"]'));
			expect(q(section, ".cp-details .cp-repeat-day[data-day='FR']").getAttribute("aria-pressed")).toBe("true");
			expect(taskById(m, t.id).recurrence?.versions.at(-1)?.rule.weekdays).toBeNull();
		});

		// The app shows Europe/Berlin. A weekday and a day of the month belong to the zone the time is in: named from the
		// day on screen, each pick would move the task a day.
		const ownDays = [
			["shown a day later than in its own zone", "2026-10-05T23:00", "America/New_York", "MO", "on Monday", 5, "on the 5th"],
			["shown a day earlier than in its own zone", "2026-10-06T01:00", "Asia/Tokyo", "TU", "on Tuesday", 6, "on the 6th"],
			["in the zone of the app", "2026-10-05T23:00", "Europe/Berlin", "MO", "on Monday", 5, "on the 5th"],
		] as const;
		it.each(ownDays.flatMap(([shown, ...row]) => [[`a plain task with a time ${shown}`, false, ...row] as const, [`a daily task with a time ${shown}`, true, ...row] as const]))(
			"#349: %s gets the weekday and the day of that zone, and stays where it is",
			async (_name, repeats, local, tz, weekday, weekdayHint, day, dayHint) => {
				const m = await mountM7();
				const scheduled = { kind: "datetime", local, tz } as const;
				const t = (await m.h.app.tasks.create({ title: "Call", scheduled, ...(repeats ? { repeat: { rule: { ...weeklyFriday.rule, freq: "daily" } } } : {}) } as never)).task;
				const section = await showInbox(m);
				await click(rowFor(section, "Call"));
				const opt = (id: string) => q(section, `.cp-details [data-option="${id}"]`);
				await openProp(q(section, ".cp-details"), "repeat");
				expect([opt("weekly").querySelector("small")?.textContent, opt("monthly").querySelector("small")?.textContent]).toEqual([weekdayHint, dayHint]);
				await click(opt("weekly"));
				expect(taskById(m, t.id).recurrence?.versions.at(-1)?.rule).toMatchObject({ freq: "weekly", weekdays: [weekday] });
				expect(m.h.app.effectiveSchedule(taskById(m, t.id))).toEqual(scheduled);
				await openProp(q(section, ".cp-details"), "repeat");
				expect([opt("weekly").querySelector("small")?.textContent, opt("monthly").querySelector("small")?.textContent]).toEqual([weekdayHint, dayHint]);
				await click(opt("monthly"));
				expect(taskById(m, t.id).recurrence?.versions.at(-1)?.rule).toMatchObject({ freq: "monthly", monthly: { kind: "day", day } });
				expect(m.h.app.effectiveSchedule(taskById(m, t.id))).toEqual(scheduled);
			},
		);
	});

	describe("which pane takes the Edit repeat… request", () => {
		it("isPaneShown: not inside a hidden section; Obsidian's isShown when the element has it, else a layout box", () => {
			const el = document.createElement("div");
			document.body.appendChild(el);
			expect(isPaneShown(null)).toBe(false);
			expect(isPaneShown(el)).toBe(true);
			// The fallback: no isShown, no layout box (a background tab's pane).
			el.getClientRects = () => [] as unknown as DOMRectList;
			expect(isPaneShown(el)).toBe(false);
			// With isShown the box is not asked.
			(el as HTMLElement & { isShown: () => boolean }).isShown = () => true;
			expect(isPaneShown(el)).toBe(true);
			(el as HTMLElement & { isShown: () => boolean }).isShown = () => false;
			el.getClientRects = () => [{}] as unknown as DOMRectList;
			expect(isPaneShown(el)).toBe(false);
			const hidden = document.createElement("section");
			hidden.hidden = true;
			const inner = document.createElement("div");
			hidden.appendChild(inner);
			document.body.appendChild(hidden);
			expect(isPaneShown(inner)).toBe(false);
			el.remove();
			hidden.remove();
		});

		it("a pane without a layout box (a background Logwell tab) leaves the request unspent and its picker closed", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const section = await showInbox(m);
			await click(rowFor(section, "Weekly review"));
			const pane = q(section, ".cp-details");
			pane.getClientRects = () => [] as unknown as DOMRectList;
			requestRepeatEdit(t.id);
			await settle();
			expect(pane.querySelector(".cp-repeat-pop")).toBeNull();
			expect(hasRepeatEditRequest(t.id)).toBe(true);
		});
	});

	describe("calendar selection of a series", () => {
		it("only the current occurrence's entry is selected, not every date of the series", async () => {
			const m = await mountM7();
			await m.h.app.tasks.create({ title: "Chore", scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: { ...weeklyFriday.rule, freq: "daily" } } } as never);
			await openCalendar(m);
			const week = cal(m.root);
			const chores = () => entries(week, "Chore");
			expect(chores().length).toBeGreaterThan(2);
			await click(entry(week, "Chore", `.cp-cal-allday-cell[data-date="2026-10-01"]`));
			const selected = chores().filter((e) => e.classList.contains("is-selected"));
			expect(selected).toHaveLength(1);
			expect(selected[0]!.closest("[data-date]")!.getAttribute("data-date")).toBe("2026-10-01");
		});
	});

	describe("the row repeat mark describes the rule in force today", () => {
		it("a version that starts in the future is not the mark's label", async () => {
			const m = await mountM7();
			const t = await create(m, "Gym");
			await m.h.app.recurrence.setRepeat(t.id, { ...weeklyFriday.rule, freq: "daily" } as never, "2026-10-20");
			const section = await showInbox(m);
			expect(rowFor(section, "Gym").querySelector(".cp-meta-repeat")!.getAttribute("aria-label")).toBe("Repeats every Fri");
		});

		it("a timed rule's time is in the mark's label", async () => {
			const m = await mountM7();
			await create(m, "Gym", { scheduled: timedWeekly });
			const section = await showInbox(m);
			expect(rowFor(section, "Gym").querySelector(".cp-meta-repeat")!.getAttribute("aria-label")).toBe("Repeats every Fri at 07:00");
		});
	});

	describe("a repeat timed in another zone names that zone", () => {
		// The app shows Europe/Berlin: Monday 23:00 in New York is Tuesday 05:00 here.
		it.each<[string, string, string, string, string]>([
			["a time the app shows as another one", "America/New_York", "Every Monday, 23:00 New York time", "Repeats every Mon at 23:00 New York time", '"Call" repeats monthly on the 5th at 23:00 New York time.'],
			["a time in the zone of the app", "Europe/Berlin", "Every Monday", "Repeats every Mon at 23:00", '"Call" repeats monthly on the 5th at 23:00.'],
		])("#349: the Repeat row, the mark of the row and the notice, for %s", async (_name, tz, line, label, notice) => {
			const m = await mountM7();
			await create(m, "Call", { scheduled: { kind: "datetime", local: "2026-10-05T23:00", tz }, repeat: { rule: { ...weeklyFriday.rule, weekdays: ["MO"] } } });
			const section = await showInbox(m);
			const pane = await openDetails(m, "Call");
			expect(propValue(pane, "repeat")).toBe(line);
			// The whole text is in the tooltip of the value, which a narrow pane cuts with an ellipsis.
			expect(q(pane, '[data-prop="repeat"] .cp-prop-value').getAttribute("title")).toBe(line);
			expect(rowFor(section, "Call").querySelector(".cp-meta-repeat")!.getAttribute("aria-label")).toBe(label);
			// The header and the hints of the presets say the rule as before.
			expect(q(pane, ".cp-due-chip").getAttribute("aria-label")).toMatch(/· every Mon$/u);
			await openProp(pane, "repeat");
			expect(q(pane, '[data-option="weekly"]').querySelector("small")?.textContent).toBe("on Monday");
			await click(q(pane, '[data-option="monthly"]'));
			expect(lastNotice(m)?.message).toBe(notice);
		});
	});

	describe("the repeat in force today, for a time the app shows on another day", () => {
		// The app shows Europe/Berlin on Thursday Oct 1. 01:00 in Tokyo is 18:00 of the day before here, so the date shown
		// today is Friday Oct 2 in the zone of the repeat, and a change made today starts on that date.
		it("#349: a repeat changed today shows the new rule at once, and a new end alone keeps it", async () => {
			const m = await mountM7();
			const t = await create(m, "Call", { scheduled: { kind: "datetime", local: "2026-09-25T01:00", tz: "Asia/Tokyo" }, repeat: weeklyFriday });
			const versions = () => taskById(m, t.id).recurrence!.versions.map((v) => [v.effectiveFrom, v.rule.freq]);
			const section = await showInbox(m);
			const pane = await openDetails(m, "Call");
			await openProp(pane, "repeat");
			await click(q(pane, '[data-option="daily"]'));
			expect(versions()).toEqual([["2026-09-25", "weekly"], ["2026-10-02", "daily"]]);
			expect(propValue(pane, "repeat")).toBe("Every day, 01:00 Tokyo time");
			expect(rowFor(section, "Call").querySelector(".cp-meta-repeat")!.getAttribute("aria-label")).toBe("Repeats every day at 01:00 Tokyo time");
			expect(q(pane, ".cp-due-chip").getAttribute("aria-label")).toMatch(/· every day$/u);
			// The picker opens on the rule in force, so an end is all that "Done" changes.
			await openProp(pane, "repeat");
			await click(q(pane, '[data-option="custom"]'));
			await click(seg(pane, "count"));
			await click(done(pane));
			expect(taskById(m, t.id).recurrence!.end.kind).toBe("count");
			expect(versions()).toEqual([["2026-09-25", "weekly"], ["2026-10-02", "daily"]]);
			expect(propValue(pane, "repeat")).toMatch(/^Every day, 01:00 Tokyo time/u);
		});
	});

	describe("a typed timed repeat shows its time", () => {
		it("the chip label says 'every Mon at 17:00'", () => {
			const chip = {
				id: "c",
				kind: "recurrence",
				status: "applied",
				text: "every monday at 5pm",
				span: { start: 0, end: 19 },
				rule: { freq: "weekly", interval: 1, weekdays: ["MO"], monthly: null, afterCompletion: false, time: "17:00", tz: "Europe/Berlin" },
			} as unknown as Chip;
			expect(chipLabel(chip, { zone: "Europe/Berlin", today: "2026-10-01", categories: [], tags: new Map() })).toBe("Repeat: every Mon at 17:00");
		});
	});

	describe("calendar occurrences of an overdue series", () => {
		it("#264: the past dates before the current one are missed: faded and dashed with the overdue tint, named as missed", async () => {
			const m = await mountM7();
			// Daily from Monday Sep 28; today is Thursday Oct 1, the current one: Sep 28 to 30 are missed.
			await m.h.app.tasks.create({ title: "Chore", scheduled: { kind: "date", date: "2026-09-28" }, repeat: { rule: { ...weeklyFriday.rule, freq: "daily" } } } as never);
			await openCalendar(m);
			const week = cal(m.root);
			const on = (date: string) => entries(cell(week, "allday-cell", date), "Chore")[0]!;
			for (const date of ["2026-09-28", "2026-09-29", "2026-09-30"]) {
				const e = on(date);
				expect([...e.classList]).toEqual(expect.arrayContaining(["is-future", "is-past", "is-repeat"]));
				expect(entryName(e)).toContain("missed occurrence");
				expect(entryName(e)).not.toContain("overdue");
			}
			// Today's is the current one; later ones are plain future occurrences.
			expect([...on("2026-10-01").classList]).not.toContain("is-future");
			expect([...on("2026-10-01").classList]).not.toContain("is-past");
			expect([...on("2026-10-02").classList]).toContain("is-future");
			expect([...on("2026-10-02").classList]).not.toContain("is-past");
			expect(entryName(on("2026-10-02"))).toContain("future occurrence");
		});

		it("a filtered calendar follows the series after an occurrence is skipped (the memo depends on the records)", async () => {
			const m = await mountM7();
			const work = await m.h.app.categories.create("Work");
			const t = (await m.h.app.tasks.create({ title: "Review", categoryId: work.id, scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: { ...weeklyFriday.rule, freq: "daily" } } } as never)).task;
			await openCalendar(m);
			const lists = (await pickItem(m, await openViewMenu(m, cal(m.root)), "Lists…"))!;
			expect(checkedOf(lists, "Work")).toBeFalsy();
			await pickItem(m, lists, "Work");
			expect(entry(cal(m.root), "Review", `.cp-cal-allday-cell[data-date="2026-10-01"]`)).toBeDefined();
			await m.h.app.recurrence.skip(t.id);
			await settle();
			expect(entries(cell(cal(m.root), "allday-cell", "2026-10-01"), "Review")[0]?.classList.contains("is-skipped") ?? false).toBe(false);
			expect([...entry(cal(m.root), "Review", `.cp-cal-allday-cell[data-date="2026-10-02"]`).classList]).not.toContain("is-future");
		});
	});
});

describe("the Yearly preset and the years unit", () => {
	// The Yearly preset and the "years" unit of the repeat picker (#12).
	// Friday 2026-10-09 is the picked date.

	const ANCHOR = "2026-10-09";
	const TODAY = "2026-10-05";
	const never = { kind: "never" } as const;
	const rule = (patch: Partial<RepeatRule> = {}): RepeatRule => ({
		freq: "yearly",
		interval: 1,
		weekdays: null,
		monthly: null,
		afterCompletion: false,
		time: null,
		tz: null,
		...patch,
	});

	describe("the Yearly preset (#12)", () => {
		it("#12: names the series' first date for yearly only, when one is given", () => {
			expect(presetHint("yearly", ANCHOR, "2026-01-15")).toBe("on Jan 15");
			expect(presetHint("monthly", ANCHOR, "2026-01-15")).toBe("on the 9th");
			expect(presetHint("weekly", ANCHOR, "2026-01-15")).toBe("on Friday");
		});

		it("#12: words the Repeat line, and the custom editor notes the Feb 28 fallback of Feb 29", () => {
			expect(repeatLine({ rule: rule(), end: never }, ANCHOR, TODAY)).toBe("yearly on Oct 9");
			expect(repeatLine({ rule: rule(), end: never }, "2028-02-29", TODAY)).toBe("yearly on Feb 29");
			expect(shortRuleText({ rule: rule() }, "2028-02-29", "MO")).toBe("Yearly · Feb 29 (or Feb 28)");
			expect(shortRuleText({ rule: rule({ interval: 4 }) }, "2028-02-29", "MO")).toBe("Every 4 years · Feb 29 (or Feb 28)");
			expect(shortRuleText({ rule: rule({ afterCompletion: true }) }, "2028-02-29", "MO")).toBe("1 year after done");
		});

		it("#12: opens a stored yearly rule on the years unit", () => {
			expect(draftOf({ rule: rule({ interval: 3 }), end: never }, ANCHOR)).toMatchObject({ freq: "yearly", interval: "3" });
		});
	});
});

describe("Yearly in the details pane", () => {
	useOldSeries();

	// The details pane names a yearly rule from the series' first date (#12): a rule change
	// keeps the anchor. A monthly series anchored Jan 15 whose current occurrence is Oct 15 (today is Oct 1) becomes
	// yearly on Jan 15, exactly as the engine schedules it, not "on Oct 15".

	const ANCHOR = "2026-01-15";
	const monthly: RepeatRule = { freq: "monthly", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null };


	async function monthlySeries(): Promise<{ m: M7Mount; id: string; pane: HTMLElement }> {
		const m = await mountM7();
		const { task } = await m.h.app.tasks.create({ title: "Pay rent", scheduled: { kind: "date", date: ANCHOR }, repeat: { rule: monthly } } as never);
		// Overdue since Jan 15: completing marks Jan 15 done and skips Feb to Sep, so the current occurrence is Oct 15.
		await m.h.app.recurrence.complete(task.id);
		await settle();
		const pane = await openDetails(m, "Pay rent");
		expect(propValue(pane, "scheduled")).toBe("Thu, Oct 15");
		return { m, id: task.id, pane };
	}

	const field = (pane: HTMLElement) => propRow(pane, "repeat");
	const button = (pane: HTMLElement) => propButton(pane, "repeat");

	describe("Yearly on an existing series in the details pane (#12)", () => {
		it("#12: the preset hint, the field and the notice name the series' Jan 15; the anchor stays", async () => {
			const { m, id, pane } = await monthlySeries();
			await click(button(pane));
			expect(q(field(pane), '[data-option="yearly"] small').textContent).toBe("on Jan 15");
			// Other presets keep naming the current occurrence.
			expect(q(field(pane), '[data-option="monthly"] small').textContent).toBe("on the 15th");
			expect(q(field(pane), '[data-option="weekly"] small').textContent).toBe("on Thursday");
			await click(q(field(pane), '[data-option="yearly"]'));
			const rec = taskById(m, id).recurrence!;
			expect(rec.anchor).toBe(ANCHOR);
			expect(rec.versions.at(-1)?.rule).toMatchObject({ freq: "yearly", interval: 1, weekdays: null, monthly: null });
			expect(lastNotice(m)?.message).toBe('"Pay rent" repeats yearly on Jan 15.');
			expect(propValue(pane, "repeat")).toBe("Yearly · Jan 15");
		});

		it("#12: Custom with the years unit: the summary and the notice name Jan 15", async () => {
			const { m, id, pane } = await monthlySeries();
			await click(button(pane));
			await click(q(field(pane), '[data-option="custom"]'));
			await typeInto(interval(pane), "2");
			await click(seg(pane, "yearly"));
			expect([sumText(pane), nextText(pane)]).toEqual(["Every 2 years · Jan 15", "Next Jan 15 in 2028, 2030, 2032"]);
			await click(q(field(pane), ".cp-repeat-done"));
			const rec = taskById(m, id).recurrence!;
			expect(rec.anchor).toBe(ANCHOR);
			expect(rec.versions.at(-1)?.rule).toMatchObject({ freq: "yearly", interval: 2 });
			expect(lastNotice(m)?.message).toBe('"Pay rent" repeats every 2 years on Jan 15.');
			expect(propValue(pane, "repeat")).toBe("Every 2 years · Jan 15");
		});
	});
});

describe("the details date chip and the Repeat field", () => {
	useOldSeries();

	// The details pane's Repeat field and its date chip.


	const create = async (m: M7Mount, title: string, extra: Record<string, unknown> = {}) =>
		(await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: FRIDAY }, repeat: weeklyFriday, ...extra } as never)).task;
	const field = (pane: HTMLElement) => propRow(pane, "repeat");
	const button = (pane: HTMLElement) => propButton(pane, "repeat");
	const opt = (pane: HTMLElement, id: string) => q<HTMLButtonElement>(field(pane), `[data-option="${id}"]`);

	describe("the details date chip", () => {
		it("shows the current occurrence and the rule: Fri, Oct 9 · every Fri", async () => {
			const m = await mountM7();
			await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review", false);
			expect(q(pane, ".cp-due-chip").textContent).toContain("Fri, Oct 9 · every Fri");
			expect(q(pane, ".cp-due-chip").getAttribute("aria-label")).toBe("Date and details: Fri, Oct 9 · every Fri");
		});

		it("keeps the plain text for a task that does not repeat", () => {
			expect(detailsDateText({ scheduled: { kind: "date", date: FRIDAY }, deadline: null, plannedDurationMin: null }, "Europe/Berlin", "2026-10-01")).toBe("Fri, Oct 9");
			expect(
				detailsDateText({ scheduled: null, deadline: null, plannedDurationMin: 30 }, "Europe/Berlin", "2026-10-01", {
					schedule: { kind: "date", date: FRIDAY },
					repeat: "every Fri",
				}),
			).toBe("Fri, Oct 9 · every Fri · 30m");
		});
	});

	describe("the Repeat field", () => {
		it("sits next to the Scheduled field with the rule on its button, and the Deadline field is gone", async () => {
			const m = await mountM7();
			await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review");
			const labels = qa(pane, ".cp-details-fields .cp-prop-label").map((l) => l.textContent);
			expect(labels.slice(0, 2)).toEqual(["Scheduled", "Repeat"]);
			expect(labels).not.toContain("Deadline");
			expect(propValue(pane, "repeat")).toBe("Every Friday");
			// The Scheduled field shows the current occurrence and cannot be cleared.
			await openProp(pane, "scheduled");
			expect(dateLine(pane).value).toBe(fullDate(FRIDAY));
			expect(pane.querySelector('[aria-label="Clear scheduled"]')).toBeNull();
			expect(qa(pane, ".cp-pop-foot button").map((b) => b.textContent)).toEqual(["OK"]);
		});

		it("shows Never on a task that repeats nothing, with its Deadline field", async () => {
			const m = await mountM7();
			await m.h.app.tasks.create({ title: "Plain" });
			const pane = await openDetails(m, "Plain");
			expect(propValue(pane, "repeat")).toBe("Never");
			expect(propValue(pane, "deadline")).toBe("None");
		});

		it("a subtask has no Repeat field", async () => {
			const m = await mountM7();
			const parent = await create(m, "Weekly review");
			await m.h.app.tasks.create({ title: "Inbox zero", parentId: parent.id });
			const pane = await openDetails(m, "Weekly review");
			await click(q(pane, ".cp-subtasks .cp-link-button"));
			const sub = q(m.root, ".cp-tasks .cp-details");
			expect(sub.querySelector(".cp-details-fields")).not.toBeNull();
			expect(sub.querySelector('[data-prop="repeat"]')).toBeNull();
		});

		it("round trip: a preset changes the rule, the Undo notice carries the label and the store undoes it", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review");
			await click(button(pane));
			await click(opt(pane, "daily"));
			expect(field(pane).querySelector(".cp-repeat-pop")).toBeNull();
			expect(taskById(m, t.id).recurrence?.versions.at(-1)?.rule).toMatchObject({ freq: "daily", interval: 1 });
			expect(propValue(pane, "repeat")).toBe("Every day");
			expect(lastNotice(m)).toEqual({ message: '"Weekly review" repeats every day.', label: EDIT_REPEAT_LABEL });
			expect(lastNotice(m)?.label).toBe(m.h.app.store.undoLabel);
			await m.h.app.store.undo();
			await settle();
			expect(taskById(m, t.id).recurrence?.versions.at(-1)?.rule.freq).toBe("weekly");
		});

		it("Custom: weekly on Monday, Wednesday and Friday through the editor, with an end", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review");
			// Done with nothing changed is no edit: no new version (the stored rule carries a weekStart the editor does not build), no notice.
			const stored = JSON.stringify(taskById(m, t.id).recurrence);
			expect(taskById(m, t.id).recurrence?.versions.at(-1)?.rule.weekStart).toBeDefined();
			const setRepeat = vi.spyOn(m.h.app.recurrence, "setRepeat");
			await click(button(pane));
			await click(opt(pane, "custom"));
			await click(q(field(pane), ".cp-repeat-done"));
			expect(setRepeat).not.toHaveBeenCalled();
			expect(JSON.stringify(taskById(m, t.id).recurrence)).toBe(stored);
			expect(m.notices).toEqual([]);
			await click(button(pane));
			await click(opt(pane, "custom"));
			// Friday is already pressed: the series' own weekday is spelled out in the editor.
			for (const d of ["MO", "WE"]) await click(day(pane, d));
			await click(seg(pane, "count"));
			await typeInto(times(pane), "8");
			await click(q(field(pane), ".cp-repeat-done"));
			const rec = taskById(m, t.id).recurrence!;
			expect(rec.versions.at(-1)?.rule.weekdays).toEqual(["MO", "WE", "FR"]);
			expect(rec.end).toEqual({ kind: "count", count: 8 });
			expect(lastNotice(m)?.message).toBe('"Weekly review" repeats every Mon, Wed, Fri.');
			expect(propValue(pane, "repeat")).toBe("Weekly · Mon, Wed, Fri · ends after 8 times");
		});

		it("#247: Custom names the dates the series will have, writes nothing before Done, and one Undo takes it back", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review");
			const { state } = m.h.app.store;
			const stored = taskById(m, t.id).recurrence;
			await click(button(pane));
			await click(opt(pane, "custom"));
			await click(more(interval(pane)));
			await click(day(pane, "MO"));
			await click(day(pane, "FR"));
			const text = ["Every 2 weeks · Mon", nextText(pane)];
			expect([sumText(pane), nextText(pane)]).toEqual(text);
			expect(m.h.app.store.state).toBe(state);
			await click(done(pane));
			expect(propValue(pane, "repeat")).toBe(text[0]);
			expect(document.activeElement).toBe(button(pane));
			await click(button(pane));
			await click(opt(pane, "custom"));
			expect([sumText(pane), nextText(pane)]).toEqual(text);
			await m.h.app.store.undo();
			expect(taskById(m, t.id).recurrence).toEqual(stored);
		});

		it.each(["custom", "month"])("#247: Escape on the %s face closes the popover without a change, and the row has the focus", async (face) => {
			const m = await mountM7();
			await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review");
			const { state } = m.h.app.store;
			await click(button(pane));
			await click(opt(pane, "custom"));
			await click(more(interval(pane)));
			if (face === "month") await click(seg(pane, "date"));
			await pressKey(document.activeElement!, "Escape");
			expect(field(pane).querySelector(".cp-repeat-pop")).toBeNull();
			expect(document.activeElement).toBe(button(pane));
			expect(m.h.app.store.state).toBe(state);
		});

		it("#247: an end before the current date is fine when the edited repeat still has a date before it", async () => {
			const m = await mountM7();
			// Every Monday from Sep 28; on Thursday Oct 1 the next one after it is Oct 5.
			const t = await create(m, "Weekly review", { scheduled: { kind: "date", date: "2026-09-28" }, repeat: { rule: { ...weeklyFriday.rule, weekdays: ["MO"] } } });
			await m.h.app.recurrence.complete(t.id);
			const pane = await openDetails(m, "Weekly review");
			expect(propValue(pane, "scheduled")).toBe("Mon, Oct 5");
			await click(button(pane));
			await click(opt(pane, "custom"));
			await click(seg(pane, "daily"));
			await click(seg(pane, "date"));
			await typeInto(endLine(pane), "Oct 3");
			await pressKey(endLine(pane), "Enter");
			expect([sumText(pane), nextText(pane), done(pane).disabled]).toEqual(["Every day", "Next Oct 1, 2, 3", false]);
			await click(done(pane));
			expect(taskById(m, t.id).recurrence?.end).toEqual({ kind: "date", date: "2026-10-03" });
		});

		it("#247: a repeat timed in another zone opens without a problem on its last date", async () => {
			const m = await mountM7();
			// 23:00 in New York is 05:00 of the next day here, after the day the repeat ends on.
			await create(m, "Call", { scheduled: { kind: "datetime", local: "2026-10-01T23:00", tz: "America/New_York" }, repeat: { rule: { ...weeklyFriday.rule, freq: "daily", weekdays: null }, end: { kind: "date", date: "2026-10-01" } } });
			const pane = await openDetails(m, "Call");
			await click(button(pane));
			await click(opt(pane, "custom"));
			expect([sumText(pane), nextText(pane), done(pane).disabled]).toEqual(["Every day", "Next Oct 2", false]);
		});

		it("#247: with no weekday left the notice names the weekday the series follows, as the row does", async () => {
			const m = await mountM7();
			// Monday and Friday from Monday Oct 5; the current one is Friday Oct 9.
			const t = await create(m, "Review", { scheduled: { kind: "date", date: "2026-10-05" }, repeat: { rule: { ...weeklyFriday.rule, weekdays: ["MO", "FR"] } } });
			await m.h.app.recurrence.complete(t.id);
			const pane = await openDetails(m, "Review");
			await click(button(pane));
			await click(opt(pane, "custom"));
			for (const d of ["MO", "FR"]) await click(day(pane, d));
			await click(done(pane));
			expect(propValue(pane, "repeat")).toBe("Every Monday");
			expect(lastNotice(m)?.message).toBe('"Review" repeats every Mon.');
		});

		it("Never stops it repeating: a plain task on its current date", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review");
			await click(button(pane));
			await click(opt(pane, "never"));
			const after = taskById(m, t.id);
			expect(after.recurrence).toBeNull();
			expect(after.scheduled).toEqual({ kind: "date", date: FRIDAY });
			expect(lastNotice(m)).toEqual({ message: '"Weekly review" no longer repeats.', label: EDIT_REPEAT_LABEL });
		});

		it("makes a plain task repeat; its deadline is cleared and the notice says so", async () => {
			const m = await mountM7();
			const t = (await m.h.app.tasks.create({ title: "Report", scheduled: { kind: "date", date: FRIDAY }, deadline: { kind: "date", date: "2026-10-12" } })).task;
			const pane = await openDetails(m, "Report");
			await click(button(pane));
			await click(opt(pane, "weekly"));
			const after = taskById(m, t.id);
			expect(after.deadline).toBeNull();
			expect(after.scheduled).toBeNull();
			expect(after.recurrence?.anchor).toBe(FRIDAY);
			expect(lastNotice(m)?.message).toBe(`"Report" repeats every Fri. ${DEADLINE_CLEARED_TEXT}`);
			expect(DEADLINE_CLEARED_TEXT).toBe("The deadline was cleared: a repeating task has no deadline.");
			expect(pane.querySelector('[data-prop="deadline"]')).toBeNull();
		});

		it("shows no notice when the write changed nothing", async () => {
			const m = await mountM7();
			await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review");
			await click(button(pane));
			await click(opt(pane, "weekly"));
			expect(m.notices).toEqual([]);
		});

		it("opens its picker when a row menu asks for it (Edit repeat…)", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review", false);
			expect(pane.querySelector(".cp-details-fields")).toBeNull();
			requestRepeatEdit(t.id);
			await settle();
			expect(pane.querySelector(".cp-details-fields")).not.toBeNull();
			expect(field(pane).querySelector(".cp-repeat-pop")).not.toBeNull();
		});

		it("#247: the date of a repeating task cannot be cleared: an emptied line has no OK, and leaving keeps the stored date", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			const pane = await openDetails(m, "Weekly review");
			await openProp(pane, "scheduled");
			await typeInto(dateLine(pane), "");
			expect(q<HTMLButtonElement>(pane, ".cp-pop-foot .cp-pop-ok").disabled).toBe(true);
			await pressKey(dateLine(pane), "Enter");
			expect(propButton(pane, "scheduled").getAttribute("aria-expanded")).toBe("true");
			q(pane, ".cp-details-title").focus();
			await settle();
			expect(propButton(pane, "scheduled").getAttribute("aria-expanded")).toBe("false");
			expect([taskById(m, t.id).recurrence === null, m.host.messages, m.asked]).toEqual([false, [], []]);
		});

		it("#124: a stopped series refuses a new date, says to reopen it and shows its date field as before", async () => {
			const m = await mountM7();
			const t = await create(m, "Weekly review");
			await m.h.app.recurrence.stop(t.id);
			const section = await showInbox(m);
			await click(rowFor(section, "Weekly review"));
			const pane = q(section, ".cp-details");
			await openProp(pane, "scheduled");
			const shown = propValue(pane, "scheduled");
			await typeInto(dateLine(pane), "Oct 20");
			await pressKey(dateLine(pane), "Enter");
			expect(m.host.messages).toEqual(["This repeat has ended. Reopen the task to change its date."]);
			expect(m.notices).toEqual([]);
			expect(taskById(m, t.id)).toMatchObject({ status: "completed", recurrence: { anchor: FRIDAY } });
			expect([propValue(pane, "scheduled"), propButton(pane, "scheduled").getAttribute("aria-expanded")]).toEqual([shown, "false"]);
			expect(document.activeElement).toBe(propButton(pane, "scheduled"));
		});
	});
});

// The custom editor's draft and a repeat's end (#12). Europe/Berlin, Wednesday 2026-10-07.

const friday = { freq: "weekly" as const, interval: 1, weekdays: ["FR" as const], monthly: null, afterCompletion: false, time: null, tz: null };

describe("the repeat picker and a repeat's end (#12)", () => {
	it("#12: keeps a stored count above 999 while it is unchanged, as the services do", () => {
		const stored = { rule: friday, end: { kind: "count" as const, count: 1500 } };
		const d = draftOf(stored, "2026-10-07");
		expect(draftProblem(d, stored.end)).toBeNull();
		expect(draftProblem({ ...d, endCount: "1501" }, stored.end)).toBe("End after 1 to 999 times.");
		expect(draftProblem(d)).toBe("End after 1 to 999 times.");
	});
});
