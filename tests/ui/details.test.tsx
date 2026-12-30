// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/app/settings";
import type { TaskInput } from "../../src/app/TaskService";
import { DURATION_RANGE_MESSAGE } from "../../src/domain/tasks";
import { addDays } from "../../src/domain/time";
import type { DateSpec } from "../../src/domain/types";
import { type AppMount, U1Host, at, click, dateLine, dayButtons, dayText, drawn, fakePopoverLayout, fakeResizeObserver, flushEffects, holdQueue, keydown, labelledBy, menuItem, mountApp, mountNode, notePicker, openProp, pickerField, pickerRow, pickerTexts, popDay, pressFocused, pressKey, pressPlain, propButton, propRow, propValue, q, qa, quickPick, recordNotices, settle, sidebarItem, timeLine, typeInto, undoDepth } from "./app-helpers";
import { cal, entries, entryName, openCalendar } from "./calendar-helpers";
import { updateTask } from "../../src/ui/actions";
import { requestRepeatEdit, setRepeat } from "../../src/ui/repeatActions";
import { detailsDateText, fullDate } from "../../src/ui/format";
import { movedDate, rule } from "../domain/recurrence-fixtures";
import { storeOverride } from "../app/harness";
import { recordChoices } from "./repeat-helpers";
import { useOldSeries } from "../app/old-series";

describe("details pane", () => {
	useOldSeries();

	// The details pane, sidebar list icon and color editing.

	async function openTask(root: HTMLElement, title: string) {
		sidebarItem(root, "Inbox").click();
		await settle();
		[...root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")].find((e) => e.textContent?.includes(title))!.click();
		await settle();
		return root.querySelector<HTMLElement>(".cp-tasks .cp-details")!;
	}
	const icon = (el: Element | null) => el?.querySelector("[data-icon]")?.getAttribute("data-icon");

	describe("#247: the property rows", () => {
		const rows = (d: HTMLElement) => qa(d, ".cp-prop").map((r) => [q(r, ".cp-prop-label").textContent, q(r, ".cp-prop-value").textContent, q(r, ".cp-prop-value").className.replace(/cp-prop-value ?/, "")]);
		const pop = (d: HTMLElement) => d.querySelector<HTMLElement>(".cp-line-pop");
		/** A press as the browser does it: the focus moves after the mousedown. */
		const press = async (el: HTMLElement) => {
			el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
			el.focus();
			await settle();
		};
		const openDialog = () => mountNode(null, document.body).classList.add("modal-container");
		const optionsOf = (d: HTMLElement) => qa(pop(d)!, '[role="option"]').map((o) => q(o, ".cp-opt-label").textContent);
		const option = (d: HTMLElement, name: string) => qa(pop(d)!, '[role="option"]').find((o) => o.textContent.startsWith(name))!;

		async function open(title: string, input: Partial<TaskInput> = {}, setUp?: (h: AppMount["h"], id: string) => Promise<unknown>) {
			const m = await mountApp();
			const notices = recordNotices(m.host);
			const { task } = await m.h.app.tasks.create({ title, ...input });
			await setUp?.(m.h, task.id);
			const d = await openTask(m.root, title);
			await click(q(d, ".cp-due-chip"));
			return { m, d, id: task.id, notices, stored: () => m.h.app.store.state.tasks.get(task.id)! };
		}
		const daily: Partial<TaskInput> = { scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: rule() } };
		const typeDate = (d: HTMLElement, date: string) => typeInto(dateLine(d), date);
		const everything: Partial<TaskInput> = {
			scheduled: { kind: "date", date: "2026-09-30" },
			deadline: { kind: "datetime", local: "2026-10-03T17:30", tz: "Europe/Berlin" },
			plannedDurationMin: 90,
			important: true,
		};

		it.each<{ name: string; input: Partial<TaskInput>; rows: [string, string, string][] }>([
			{ name: "nothing set", input: {}, rows: [["Scheduled", "None", "is-none"], ["Repeat", "Never", "is-none"], ["Deadline", "None", "is-none"], ["Duration", "None", "is-none"], ["List", "Inbox", ""], ["Matrix", "Neither", "is-none"]] },
			{ name: "everything set, the date passed", input: everything, rows: [["Scheduled", "Yesterday", "is-late"], ["Repeat", "Never", "is-none"], ["Deadline", "Sat, Oct 3, 17:30", ""], ["Duration", "1h 30m", ""], ["List", "Inbox", ""], ["Matrix", "Important, not urgent", ""]] },
			{ name: "a repeating task, which has no deadline", input: { scheduled: at("2026-10-02", "18:00"), repeat: { rule: rule({ freq: "weekly" }) } }, rows: [["Scheduled", "Tomorrow, 18:00", ""], ["Repeat", "Every Friday", ""], ["Duration", "None", "is-none"], ["List", "Inbox", ""], ["Matrix", "Neither", "is-none"]] },
		])("read in one order as label and value: $name", async (c) => {
			const { d } = await open("Plan", c.input);
			expect(rows(d)).toEqual(c.rows);
			expect(pop(d)).toBeNull();
		});

		it("a finished task's passed date is not marked late", async () => {
			const { d } = await open("Plan", { scheduled: { kind: "date", date: "2026-09-30" } });
			expect(propRow(d, "scheduled").querySelector(".is-late")).not.toBeNull();
			await click(q(d, ".cp-details-top .cp-task-checkbox"));
			expect(propRow(d, "scheduled").querySelector(".is-late")).toBeNull();
		});

		it("a subtask has no Repeat, and its List row says why it is off", async () => {
			const { m, d } = await open("Parent", {}, (h, id) => h.app.tasks.create({ title: "Child", parentId: id }));
			await click(q(d, ".cp-subtasks .cp-link-button"));
			const child = q(m.root, ".cp-tasks .cp-details");
			expect(rows(child).map((r) => r[0])).toEqual(["Scheduled", "Deadline", "Duration", "List", "Matrix"]);
			const list = propButton(child, "list");
			expect([list.disabled, list.title]).toEqual([true, "A subtask stays in its parent's list"]);
		});

		it("the clear button is there only with a value that can be cleared, writes one step to undo and gives its focus to the row", async () => {
			const { m, d, stored } = await open("Plan", everything);
			expect(qa(d, ".cp-prop-clear").map((b) => b.getAttribute("aria-label"))).toEqual(["Clear scheduled", "Clear deadline", "Clear duration"]);
			for (const [id, field] of [["scheduled", "scheduled"], ["deadline", "deadline"], ["duration", "plannedDurationMin"]] as const) {
				const before = stored()[field];
				const button = q(propRow(d, id), ".cp-prop-clear");
				button.focus();
				await click(button);
				expect([stored()[field], propValue(d, id)], id).toEqual([null, "None"]);
				expect(document.activeElement, id).toBe(propButton(d, id));
				expect(m.h.app.store.undoLabel, id).toBe("Edit task");
				await m.h.app.store.undo();
				await settle();
				expect(stored()[field], id).toEqual(before);
			}
		});

		it("a repeating task's date cannot be cleared", async () => {
			const { d } = await open("Gym", { scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: rule() } });
			expect(qa(d, ".cp-prop-clear")).toEqual([]);
		});

		it("a click opens the editor over the pane, one at a time; the same row, Escape and a press outside close it", async () => {
			const { d } = await open("Plan");
			const button = propButton(d, "matrix");
			expect([button.getAttribute("aria-haspopup"), button.getAttribute("aria-expanded")]).toEqual(["dialog", "false"]);
			await click(button);
			expect(button.getAttribute("aria-expanded")).toBe("true");
			expect(labelledBy(pop(d)!)).toBe("Matrix");
			expect(pop(d)!.contains(document.activeElement)).toBe(true);
			await click(propButton(d, "list"));
			expect(qa(d, ".cp-line-pop").map((p) => labelledBy(p))).toEqual(["List"]);
			await click(propButton(d, "list"));
			expect(pop(d)).toBeNull();

			await click(button);
			expect((await pressKey(document.activeElement!, "Escape")).defaultPrevented).toBe(true);
			expect(pop(d)).toBeNull();
			expect(document.activeElement).toBe(button);

			await click(button);
			q(d, ".cp-section-heading").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			await settle();
			await settle();
			expect(pop(d)).toBeNull();
			expect(document.activeElement).toBe(button);
		});

		it("#4: a press on a part of the row that takes no focus closes the editor, saves its entry and gives the focus back", async () => {
			const { d, stored } = await open("Plan", { scheduled: at("2026-10-02", "18:00") });
			await openProp(d, "scheduled");
			await typeDate(d, "Oct 14");
			await pressPlain(propRow(d, "scheduled"));
			expect([pop(d), document.activeElement, stored().scheduled]).toEqual([null, propButton(d, "scheduled"), at("2026-10-14", "18:00")]);
		});

		it("folding the rows or selecting another task closes the editor, and it stays closed on the way back", async () => {
			const { m, d } = await open("Plan");
			await m.h.app.tasks.create({ title: "Other" });
			await settle();
			await click(propButton(d, "matrix"));
			await click(q(d, ".cp-due-chip"));
			await click(q(d, ".cp-due-chip"));
			expect(pop(d)).toBeNull();
			await click(propButton(d, "matrix"));
			for (const title of ["Other", "Plan"]) {
				const shown = await openTask(m.root, title);
				expect(shown.querySelector(".cp-line-pop"), title).toBeNull();
			}
		});

		it("List shows every list with its icon and checks the task's own; a pick moves the task and closes", async () => {
			const { d, m, stored } = await open("Plan", {}, (h) => h.app.categories.create("Home", "home"));
			await openProp(d, "list");
			expect(optionsOf(d)).toEqual(["Inbox", "Home"]);
			const icons = qa(pop(d)!, '[role="option"]').map((o) => qa(o, "[data-icon]").map((i) => i.getAttribute("data-icon")));
			expect(icons).toEqual([["check", "inbox"], ["home"]]);
			expect(document.activeElement).toBe(option(d, "Inbox"));
			await click(option(d, "Home"));
			expect([m.h.app.store.state.categories.get(stored().categoryId)?.name, propValue(d, "list"), pop(d)]).toEqual(["Home", "Home", null]);
			expect(document.activeElement).toBe(propButton(d, "list"));
		});

		it("Matrix sets both flags; picking the current one writes nothing", async () => {
			const { d, m, stored } = await open("Plan", { urgent: true });
			await openProp(d, "matrix");
			expect(optionsOf(d)).toEqual(["Urgent and important", "Important, not urgent", "Urgent, not important", "Neither"]);
			await click(option(d, "Important, not urgent"));
			expect([stored().urgent, stored().important, propValue(d, "matrix")]).toEqual([false, true, "Important, not urgent"]);
			const { state } = m.h.app.store;
			await openProp(d, "matrix");
			await click(option(d, "Important, not urgent"));
			expect(m.h.app.store.state).toBe(state);
		});

		it("Repeat checks the current preset and opens the custom editor and comes back to it", async () => {
			const { d } = await open("Gym", { scheduled: { kind: "date", date: "2026-10-02" }, repeat: { rule: rule({ freq: "weekly" }) } });
			await openProp(d, "repeat");
			expect(labelledBy(pop(d)!)).toBe("Repeat");
			expect(q(pop(d)!, ".cp-opt-check .cp-icon").closest<HTMLElement>("[role=option]")?.dataset.option).toBe("weekly");
			expect(document.activeElement).toBe(option(d, "Weekly"));
			await click(option(d, "Custom…"));
			expect(labelledBy(pop(d)!)).toBe("Custom repeat");
			await click(q(d, ".cp-repeat-back"));
			expect(document.activeElement).toBe(option(d, "Custom…"));
		});

		describe("the date popover", () => {
			const picked = (d: HTMLElement) => qa(pop(d)!, ".cp-cal-day.is-picked").map((b) => b.dataset.date);
			const foot = (d: HTMLElement) => qa<HTMLButtonElement>(pop(d)!, ".cp-pop-foot button");
			const ok = (d: HTMLElement) => foot(d).at(-1)!;
			const monthName = (d: HTMLElement) => q(pop(d)!, ".cp-cal-title").textContent;
			let hiding: ReturnType<typeof fakeResizeObserver>;
			beforeEach(() => void (hiding = fakeResizeObserver()));
			/** Plan on Friday Oct 2 at 18:00 unless told otherwise, one of its dates open, and how often the store wrote since. */
			async function dates(input: Partial<TaskInput> = { scheduled: at("2026-10-02", "18:00") }, id: "scheduled" | "deadline" = "scheduled") {
				const o = await open("Plan", input);
				o.m.host.settings = () => ({ ...DEFAULT_SETTINGS, eveningTime: "19:30" });
				await openProp(o.d, id);
				let writes = 0;
				o.m.h.app.store.bus.on("changed", () => void writes++);
				return { ...o, writes: () => writes };
			}

			it("shows the date in words, the quick picks, the month on the chosen day, the time, and Clear and OK", async () => {
				const { d } = await dates();
				expect([dateLine(d).value, dateLine(d).placeholder, timeLine(d).value, timeLine(d).type]).toEqual(["Fri, Oct 2, 2026", "Type a date, such as Friday 6pm", "18:00", "text"]);
				expect(qa(pop(d)!, ".cp-quick-btn").map((b) => b.textContent)).toEqual(["Today", "Tomorrow", "Next week", "Tonight"]);
				expect([monthName(d), picked(d), foot(d).map((b) => b.textContent)]).toEqual(["October 2026", ["2026-10-02"], ["Clear", "OK"]]);
				expect(document.activeElement).toBe(popDay(pop(d)!, "2026-10-02"));
			});

			it("without a date it starts on today, with nothing chosen, and OK is off", async () => {
				const { d } = await dates({});
				expect([dateLine(d).value, timeLine(d).value, timeLine(d).placeholder, picked(d), ok(d).disabled]).toEqual(["", "", "None", [], true]);
				expect(document.activeElement).toBe(popDay(pop(d)!, "2026-10-01"));
				expect(pop(d)!.querySelector('[aria-label="Clear time"]')).toBeNull();
			});

			it("has six weeks in every month, so that it never changes its height", async () => {
				const { d } = await dates({ scheduled: { kind: "date", date: "2027-02-03" } });
				for (const name of ["February 2027", "March 2027", "April 2027", "May 2027"]) {
					expect([monthName(d), qa(pop(d)!, ".cp-cal-day").length]).toEqual([name, 42]);
					await click(q(pop(d)!, '[aria-label="Next month"]'));
				}
			});

			it.each<{ name: string; id?: "deadline"; stored: DateSpec | null }>([
				{ name: "Today", stored: at("2026-10-01", "18:00") },
				{ name: "Tomorrow", stored: at("2026-10-02", "18:00") },
				{ name: "Next week", stored: at("2026-10-08", "18:00") },
				{ name: "Tonight", stored: at("2026-10-01", "19:30") },
				{ name: "Next week", id: "deadline", stored: at("2026-10-08", "17:00") },
				{ name: "Clear", stored: null },
				{ name: "Clear", id: "deadline", stored: null },
			])("$name saves at once and closes, in one write ($id)", async (c) => {
				const { d, stored, writes } = await dates({ scheduled: at("2026-10-05", "18:00"), deadline: at("2026-10-09", "17:00") }, c.id);
				await click(quickPick(d, c.name) ?? foot(d)[0]);
				expect([stored()[c.id ?? "scheduled"], writes(), pop(d)]).toEqual([c.stored, 1, null]);
				expect(document.activeElement).toBe(propButton(d, c.id ?? "scheduled"));
			});

			it("Clear on a row with no date writes nothing", async () => {
				const { d, writes } = await dates({});
				await typeInto(dateLine(d), "Friday");
				await click(foot(d)[0]);
				expect([writes(), pop(d), propValue(d, "scheduled")]).toEqual([0, null, "None"]);
			});

			const enter: Record<string, (d: HTMLElement) => Promise<unknown>> = {
				"a day of the month": (d) => click(popDay(pop(d)!, "2026-10-14")),
				"a typed date": (d) => typeInto(dateLine(d), "Oct 14"),
				"a typed date and time": (d) => typeInto(dateLine(d), "Oct 14 7pm"),
				"a typed time": (d) => typeInto(timeLine(d), "7pm"),
			};
			const saved: Record<string, DateSpec> = {
				"a day of the month": at("2026-10-14", "18:00"),
				"a typed date": at("2026-10-14", "18:00"),
				"a typed date and time": at("2026-10-14", "19:00"),
				"a typed time": at("2026-10-02", "19:00"),
			};
			const ends: Record<string, { end: (d: HTMLElement) => Promise<unknown>; isSaved: boolean }> = {
				OK: { end: (d) => click(ok(d)), isSaved: true },
				"Enter in the date": { end: (d) => pressKey(dateLine(d), "Enter"), isSaved: true },
				"Enter in the time": { end: (d) => pressKey(timeLine(d), "Enter"), isSaved: true },
				"a press outside": { end: (d) => press(q(d, ".cp-details-title")), isSaved: true },
				"the focus elsewhere": { end: async (d) => (q(d, ".cp-due-chip").focus(), settle()), isSaved: true },
				"#4: the section is hidden": {
					end: async (d) => {
						fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
						d.closest<HTMLElement>(".cp-section")!.hidden = true;
						hiding.resize(pop(d)!);
						await settle();
					},
					isSaved: true,
				},
				"a dialog over it": { end: async () => (openDialog(), settle()), isSaved: true },
				"the row's button": { end: (d) => click(propButton(d, "scheduled")), isSaved: true },
				Escape: { end: () => pressKey(document.activeElement!, "Escape"), isSaved: false },
			};
			it.each(Object.keys(enter).flatMap((entry) => Object.keys(ends).map((end) => ({ entry, end }))))("$entry changes only the popover until $end", async ({ entry, end }) => {
				const { d, stored, writes } = await dates();
				await enter[entry]!(d);
				expect([writes(), pop(d) === null, ok(d).disabled]).toEqual([0, false, false]);
				await ends[end]!.end(d);
				const { isSaved } = ends[end]!;
				expect([stored().scheduled, writes(), pop(d)]).toEqual([isSaved ? saved[entry] : at("2026-10-02", "18:00"), isSaved ? 1 : 0, null]);
			});

			it("shows a typed date and time in the month and the time line, and a picked day in words", async () => {
				const { d } = await dates();
				await typeInto(dateLine(d), "Nov 20 9am");
				expect([monthName(d), picked(d), timeLine(d).value]).toEqual(["November 2026", ["2026-11-20"], "09:00"]);
				// A time in the date line counts while it stands there.
				await typeInto(dateLine(d), "Nov 20");
				expect(timeLine(d).value).toBe("18:00");
				await typeInto(dateLine(d), "Nov 20 9am");
				await click(popDay(pop(d)!, "2026-12-01"));
				expect([dateLine(d).value, monthName(d), timeLine(d).value]).toEqual(["Tue, Dec 1, 2026", "December 2026", "09:00"]);
				expect(document.activeElement).toBe(popDay(pop(d)!, "2026-12-01"));
			});

			it("#324: the date line reads the last day of the week by the week start setting", async () => {
				const { d, m } = await dates();
				m.host.settings = () => ({ ...DEFAULT_SETTINGS, weekStart: "SU" });
				await typeInto(dateLine(d), "last day of week");
				expect(picked(d)).toEqual(["2026-10-03"]);
			});

			it.each<{ name: string; line: (d: HTMLElement) => HTMLInputElement; typed: string; says: string }>([
				{ name: "more than a date", line: dateLine, typed: "Friday buy milk", says: "This is not a date." },
				{ name: "a day that does not exist", line: dateLine, typed: "Feb 30", says: "This is not a date." },
				{ name: "no time", line: timeLine, typed: "25:00", says: "This is not a time." },
			])("$name is marked as wrong and turns OK off, Enter keeps the popover open, and leaving drops it", async (c) => {
				const { d, stored, writes } = await dates();
				await click(popDay(pop(d)!, "2026-10-14"));
				await typeInto(c.line(d), c.typed);
				const line = c.line(d);
				expect([line.getAttribute("aria-invalid"), document.getElementById(line.getAttribute("aria-describedby")!)?.textContent, line.parentElement!.classList.contains("is-bad")]).toEqual(["true", c.says, true]);
				expect(ok(d).disabled).toBe(true);
				await pressKey(line, "Enter");
				expect([pop(d) === null, c.line(d).value]).toEqual([false, c.typed]);
				await press(q(d, ".cp-details-title"));
				expect([pop(d), stored().scheduled, writes()]).toEqual([null, at("2026-10-02", "18:00"), 0]);
			});

			it("an entry that is what is stored, or an emptied date line, writes nothing", async () => {
				const { d, writes, stored } = await dates();
				await typeInto(dateLine(d), "Oct 9");
				await typeInto(dateLine(d), "tomorrow 6pm");
				await click(ok(d));
				await openProp(d, "scheduled");
				await typeInto(dateLine(d), "");
				expect(ok(d).disabled).toBe(true);
				await press(q(d, ".cp-details-title"));
				expect([pop(d), writes(), stored().scheduled]).toEqual([null, 0, at("2026-10-02", "18:00")]);
			});

			it("the × of the time leaves the date without one, and the focus in the time line", async () => {
				const { d, stored } = await dates();
				await click(q(pop(d)!, '[aria-label="Clear time"]'));
				expect([document.activeElement === timeLine(d), timeLine(d).value]).toEqual([true, ""]);
				await click(ok(d));
				expect(stored().scheduled).toEqual({ kind: "date", date: "2026-10-02" });
			});

			it.each<{ name: string; line: (d: HTMLElement) => HTMLInputElement; erase: (d: HTMLElement) => Promise<unknown> }>([
				{ name: "typed in the time line and erased", line: timeLine, erase: (d) => typeInto(timeLine(d), "") },
				{ name: "typed in the time line and cleared with ×", line: timeLine, erase: (d) => click(q(pop(d)!, '[aria-label="Clear time"]')) },
				{ name: "typed in the date line and erased in the time line", line: dateLine, erase: (d) => typeInto(timeLine(d), "") },
			])("#247: without a date a time is one of today, which goes again with a time $name", async (c) => {
				const { d } = await dates({});
				await typeInto(c.line(d), "6pm");
				expect([picked(d), timeLine(d).value, ok(d).disabled]).toEqual([["2026-10-01"], c.line === timeLine ? "6pm" : "18:00", false]);
				// Another time on the way is one of today too.
				await typeInto(timeLine(d), "7pm");
				expect([dateLine(d).value, picked(d)]).toEqual(["Thu, Oct 1, 2026", ["2026-10-01"]]);
				await c.erase(d);
				expect([dateLine(d).value, picked(d), ok(d).disabled]).toEqual(["", [], true]);
			});

			it("#247: a day the user chose stays when its time is erased, also when it was today for a time alone before", async () => {
				const { d } = await dates({});
				await typeInto(timeLine(d), "6pm");
				await click(popDay(pop(d)!, "2026-10-01"));
				await typeInto(timeLine(d), "");
				expect([dateLine(d).value, picked(d), ok(d).disabled]).toEqual(["Thu, Oct 1, 2026", ["2026-10-01"], false]);
			});

			it.each<{ name: string; steps: string[]; time: string }>([
				{ name: "6pm", steps: ["6pm"], time: "18:00" },
				{ name: "18:00, key by key", steps: ["1", "18", "18:", "18:0", "18:00"], time: "18:00" },
				{ name: "at 6pm, key by key", steps: ["a", "at", "at ", "at 6", "at 6p", "at 6pm"], time: "18:00" },
				{ name: "noon", steps: ["n", "no", "noo", "noon"], time: "12:00" },
				{ name: "midnight", steps: ["midnight"], time: "00:00" },
				{ name: "a time that is over today", steps: ["9:15am"], time: "09:15" },
				{ name: "a time after the line was emptied", steps: ["", "6", "6p", "6pm"], time: "18:00" },
			])("#247: a time alone in the date line keeps the chosen day: $name", async (c) => {
				const { d, stored } = await dates({ scheduled: at("2026-10-14", "08:00") });
				for (const step of c.steps) await typeInto(dateLine(d), step);
				expect([picked(d), timeLine(d).value]).toEqual([["2026-10-14"], c.time]);
				await pressKey(dateLine(d), "Enter");
				expect(stored().scheduled).toEqual(at("2026-10-14", c.time));
			});

			it("#247: a time alone keeps the day just picked or typed; other words for a time name their own day", async () => {
				const { d } = await dates();
				await click(popDay(pop(d)!, "2026-10-14"));
				expect((await pressKey(document.activeElement!, "6")).defaultPrevented).toBe(false);
				for (const step of ["6", "6p", "6pm"]) await typeInto(dateLine(d), step);
				expect([picked(d), timeLine(d).value]).toEqual([["2026-10-14"], "18:00"]);
				await typeInto(dateLine(d), "Oct 20");
				await typeInto(dateLine(d), "7pm");
				expect([picked(d), timeLine(d).value]).toEqual([["2026-10-20"], "19:00"]);
				for (const [text, time] of [["tonight", "19:30"], ["today 6pm", "18:00"], ["in 2 hours", "14:00"]] as const) {
					await click(popDay(pop(d)!, "2026-10-14"));
					await typeInto(dateLine(d), text);
					expect([picked(d), timeLine(d).value], text).toEqual([["2026-10-01"], time]);
				}
			});

			it("#247: Escape with the focus on the popover itself, as after a click on the month's name, drops the date and gives the focus back", async () => {
				const { d, stored, writes } = await dates();
				await click(popDay(pop(d)!, "2026-10-14"));
				pop(d)!.focus();
				expect(document.activeElement).toBe(pop(d));
				await pressKey(pop(d)!, "Escape");
				expect([pop(d), writes(), stored().scheduled]).toEqual([null, 0, at("2026-10-02", "18:00")]);
				expect(document.activeElement).toBe(propButton(d, "scheduled"));
			});

			it("Tab goes into the popover when the focus is on the popover itself", async () => {
				const { d } = await dates();
				pop(d)!.focus();
				expect(keydown(pop(d)!, "Tab").defaultPrevented).toBe(true);
				expect(document.activeElement).toBe(dateLine(d));
				pop(d)!.focus();
				keydown(pop(d)!, "Tab", { shiftKey: true });
				expect(document.activeElement).toBe(ok(d));
			});

			it("the arrow keys, PageUp and PageDown move over the days, Enter picks one without saving, a letter starts a date", async () => {
				const { d, writes } = await dates();
				for (const [key, to] of [["ArrowRight", "2026-10-03"], ["ArrowDown", "2026-10-10"], ["PageDown", "2026-11-10"], ["PageUp", "2026-10-10"], ["ArrowLeft", "2026-10-09"], ["ArrowUp", "2026-10-02"], ["ArrowDown", "2026-10-09"]] as const) {
					await pressKey(document.activeElement!, key);
					expect(document.activeElement, key).toBe(popDay(pop(d)!, to));
				}
				expect(picked(d)).toEqual(["2026-10-02"]);
				await pressKey(document.activeElement!, "Enter");
				expect([picked(d), dateLine(d).value, writes()]).toEqual([["2026-10-09"], "Fri, Oct 9, 2026", 0]);
				expect((await pressKey(document.activeElement!, "f")).defaultPrevented).toBe(false);
				expect(document.activeElement).toBe(dateLine(d));
			});

			it("Tab stays inside", async () => {
				const { d } = await dates();
				ok(d).focus();
				expect(keydown(ok(d), "Tab").defaultPrevented).toBe(true);
				expect(document.activeElement).toBe(dateLine(d));
				expect(keydown(dateLine(d), "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
				expect(document.activeElement).toBe(ok(d));
			});

			it("a phone enters the time with its own picker", async () => {
				const isPhone = vi.spyOn(U1Host.prototype, "isPhone").mockReturnValue(true);
				const { d, stored } = await dates();
				expect([timeLine(d).type, timeLine(d).value]).toEqual(["time", "18:00"]);
				await typeInto(timeLine(d), "07:45");
				await click(ok(d));
				expect(stored().scheduled).toEqual(at("2026-10-02", "07:45"));
				isPhone.mockRestore();
			});

			it("Scheduled and Deadline keep their entries apart", async () => {
				const { d, stored } = await dates({ scheduled: { kind: "date", date: "2026-10-05" }, deadline: { kind: "date", date: "2026-10-09" } }, "deadline");
				await typeInto(dateLine(d), "Oct 20");
				await click(propButton(d, "scheduled"));
				expect([dateLine(d).value, stored().deadline]).toEqual(["Mon, Oct 5, 2026", { kind: "date", date: "2026-10-20" }]);
				await click(propButton(d, "scheduled"));
				expect(stored().scheduled).toEqual({ kind: "date", date: "2026-10-05" });
			});
		});

		describe("Duration", () => {
			const minutes = (d: HTMLElement) => q<HTMLInputElement>(pop(d)!, ".cp-duration input");
			const preset = (d: HTMLElement, name: string) => qa(pop(d)!, ".cp-dur-btn").find((b) => b.textContent === name)!;
			/** Plan with 45 minutes, its Duration open, and how often the store wrote since. */
			async function duration() {
				const o = await open("Plan", { plannedDurationMin: 45 });
				await openProp(o.d, "duration");
				let writes = 0;
				o.m.h.app.store.bus.on("changed", () => void writes++);
				return { ...o, writes: () => writes };
			}

			it("starts in the minutes, selected so that typing replaces them, with the preset that fits pressed", async () => {
				const select = vi.spyOn(HTMLInputElement.prototype, "select");
				const { d } = await duration();
				expect(select.mock.contexts).toEqual([minutes(d)]);
				select.mockRestore();
				expect([document.activeElement === minutes(d), minutes(d).value]).toEqual([true, "45"]);
				expect(qa(pop(d)!, '[aria-pressed="true"]').map((b) => b.textContent)).toEqual(["45m"]);
			});

			it.each<{ name: string; end: (d: HTMLElement) => Promise<unknown>; stored: number | null; writes: number }>([
				{ name: "Enter saves it", end: (d) => pressKey(minutes(d), "Enter"), stored: 20, writes: 1 },
				{ name: "leaving the popover saves it", end: async (d) => (q(d, ".cp-due-chip").focus(), settle()), stored: 20, writes: 1 },
				{ name: "the × drops it and clears the stored one", end: async (d) => (q(d, ".cp-prop-clear").focus(), click(q(d, ".cp-prop-clear"))), stored: null, writes: 1 },
				{ name: "a dialog opening over it saves it", end: async () => (openDialog(), settle()), stored: 20, writes: 1 },
				{ name: "closing with the row saves it", end: (d) => click(propButton(d, "duration")), stored: 20, writes: 1 },
				{ name: "Escape drops it", end: (d) => pressKey(minutes(d), "Escape"), stored: 45, writes: 0 },
				{ name: "#247: Escape with the focus on the popover itself drops it", end: (d) => (pop(d)!.focus(), pressKey(pop(d)!, "Escape")), stored: 45, writes: 0 },
				{ name: "a preset replaces it", end: (d) => (preset(d, "1h").focus(), click(preset(d, "1h"))), stored: 60, writes: 1 },
				{ name: "the pressed preset clears it", end: async (d) => (await typeInto(minutes(d), "45"), click(preset(d, "45m"))), stored: null, writes: 1 },
			])("20 is typed: $name, in one write", async (c) => {
				const { d, stored, writes } = await duration();
				await typeInto(minutes(d), "20");
				await c.end(d);
				await settle();
				expect([stored().plannedDurationMin, writes()]).toEqual([c.stored, c.writes]);
			});

			it("#247: a duration stored from elsewhere takes the place of what is typed, and closing keeps it", async () => {
				const { d, m, id, stored } = await duration();
				await typeInto(minutes(d), "20");
				await m.h.app.tasks.update(id, { plannedDurationMin: 60 });
				await settle();
				expect(minutes(d).value).toBe("60");
				await click(propButton(d, "duration"));
				expect([pop(d), stored().plannedDurationMin]).toEqual([null, 60]);
			});

			it("the focus stays where the user clicked with 20 typed, and the × leaves one step to undo", async () => {
				const { d, m, stored } = await duration();
				await typeInto(minutes(d), "20");
				await press(q(d, ".cp-details-title"));
				expect([document.activeElement === q(d, ".cp-details-title"), pop(d), stored().plannedDurationMin]).toEqual([true, null, 20]);
				await openProp(d, "duration");
				await typeInto(minutes(d), "30");
				await press(q(d, ".cp-prop-clear"));
				await click(q(d, ".cp-prop-clear"));
				expect([stored().plannedDurationMin, pop(d)]).toEqual([null, null]);
				await m.h.app.store.undo();
				expect(stored().plannedDurationMin).toBe(20);
			});

			it.each(["0", "1441", "2.5", "x"])("%s is out of range: the popover says so and Enter keeps it open; leaving drops it", async (typed) => {
				const { d, m, stored, writes } = await duration();
				await typeInto(minutes(d), typed);
				expect([q(pop(d)!, '.cp-hint[role="alert"]').textContent, minutes(d).getAttribute("aria-invalid")]).toEqual([DURATION_RANGE_MESSAGE, "true"]);
				await pressKey(minutes(d), "Enter");
				expect(minutes(d).value).toBe(typed);
				await press(q(d, ".cp-details-title"));
				expect([pop(d), stored().plannedDurationMin, writes(), m.host.messages]).toEqual([null, 45, 0, []]);
				await openProp(d, "duration");
				expect([minutes(d).value, pop(d)!.querySelector('[role="alert"]')]).toEqual(["45", null]);
			});
		});

		it("#247: a date stored from elsewhere takes the place of what is typed, the focus stays, and closing keeps it", async () => {
			const { d, m, id, stored } = await open("Plan", { scheduled: { kind: "date", date: "2026-10-02" } });
			await openProp(d, "scheduled");
			const date = dateLine(d);
			date.focus();
			await typeInto(date, "Oct 20");
			await m.h.app.tasks.update(id, { scheduled: { kind: "date", date: "2026-11-09" } });
			await settle();
			expect([dateLine(d) === date, date.value, document.activeElement === date]).toEqual([true, "Mon, Nov 9, 2026", true]);
			// A focused day that goes away with its month gives the focus to the new one.
			popDay(pop(d)!, "2026-11-09").focus();
			await m.h.app.tasks.update(id, { scheduled: { kind: "date", date: "2027-01-20" } });
			await settle();
			expect((document.activeElement as HTMLElement).dataset.date).toBe("2027-01-20");
			await click(propButton(d, "scheduled"));
			expect(stored().scheduled).toEqual({ kind: "date", date: "2027-01-20" });
		});

		it.each<{ name: string; id: "duration" | "scheduled"; type: (d: HTMLElement) => Promise<void> }>([
			{ name: "a duration", id: "duration", type: (d) => typeInto(q<HTMLInputElement>(pop(d)!, "input"), "20") },
			{ name: "a date", id: "scheduled", type: (d) => typeDate(d, "2026-10-06") },
		])("#247: a task deleted from elsewhere with $name typed closes without an error", async (c) => {
			const { d, m, id } = await open("Gym", daily);
			await openProp(d, c.id);
			await c.type(d);
			await m.h.app.tasks.delete(id);
			await settle();
			expect([m.root.querySelector(".cp-line-pop"), m.host.messages]).toEqual([null, []]);
		});

		it("#247: a mouse click on the row saves the date typed and closes it, and the next one opens it", async () => {
			const { d, stored } = await open("Plan");
			const button = propButton(d, "scheduled");
			const mouseClick = async () => {
				await press(button);
				await click(button);
			};
			await openProp(d, "scheduled");
			await typeDate(d, "2026-10-06");
			await mouseClick();
			expect([pop(d), button.getAttribute("aria-expanded"), stored().scheduled]).toEqual([null, "false", { kind: "date", date: "2026-10-06" }]);
			await mouseClick();
			expect(pop(d)).not.toBeNull();
		});

		it("one press closes the popover and leaves the focus where it went; a dialog or a focus elsewhere closes it too", async () => {
			const { d, m } = await open("Plan");
			for (const [name, leave] of [
				["a press on the title", () => press(q(d, ".cp-details-title"))],
				["a dialog that takes no focus", async () => (openDialog(), settle())],
				["the focus in a prompt", async () => (mountNode(<input class="prompt" />, m.root.ownerDocument.body).querySelector("input")!.focus(), settle())],
			] as const) {
				await openProp(d, "matrix");
				await leave();
				expect(pop(d), name).toBeNull();
			}
			expect(document.activeElement?.className).toBe("prompt");
		});

		it("Tab goes round in a popover", async () => {
			const { d } = await open("Plan");
			await openProp(d, "duration");
			const last = q(pop(d)!, "input");
			expect(keydown(last, "Tab").defaultPrevented).toBe(true);
			expect(document.activeElement?.textContent).toBe("15m");
			expect(keydown(document.activeElement!, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
			expect(document.activeElement).toBe(last);
		});

		it("#247: the row comes into view before its popover is placed, then the focused choice inside it; another task starts at the top", async () => {
			const { d, m, id } = await open("Gym", { scheduled: { kind: "date", date: "2026-10-02" }, repeat: { rule: rule({ freq: "weekly" }) } });
			await m.h.app.tasks.create({ title: "Other" });
			const layout = fakePopoverLayout({ barTop: -200, popHeight: 100, windowHeight: 900 });
			const maxHeights: string[] = [];
			const shown = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {
				layout.barTop = 300;
				maxHeights.push(pop(d)!.style.getPropertyValue("--cp-pop-max"));
			});
			requestRepeatEdit(id);
			await settle();
			expect(shown.mock.contexts).toEqual([propRow(d, "repeat"), option(d, "Weekly")]);
			expect(shown.mock.calls).toEqual([[{ block: "nearest" }], [{ block: "nearest" }]]);
			expect(maxHeights).toEqual(["", `${900 - 352 - 4 - 12}px`]);
			shown.mockRestore();
			q(d, ".cp-details-scroll").scrollTop = 120;
			expect(q(await openTask(m.root, "Other"), ".cp-details-scroll").scrollTop).toBe(0);
		});

		it("the popover is placed 4 px under its row and knows the row's width; a new window size places it again, a row out of sight closes it", async () => {
			const { d } = await open("Plan");
			const layout = fakePopoverLayout({ barTop: 100, popHeight: 200, windowHeight: 900 });
			await openProp(d, "list");
			const style = (name: string) => pop(d)!.style.getPropertyValue(name);
			expect([style("--cp-pop-anchor-w"), style("--cp-pop-gap"), style("--cp-pop-max")]).toEqual(["400px", "4px", `${900 - 152 - 4 - 12}px`]);
			Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
			window.dispatchEvent(new Event("resize"));
			expect(style("--cp-pop-max")).toBe(`${600 - 152 - 4 - 12}px`);
			layout.barTop = -100;
			q(d, ".cp-details-scroll").dispatchEvent(new Event("scroll"));
			await settle();
			expect(pop(d)).toBeNull();
			expect(document.activeElement).toBe(propButton(d, "list"));
		});

		it.each<{ name: string; id: "scheduled" | "duration"; type: (d: HTMLElement) => Promise<void>; value: string }>([
			{ name: "a duration", id: "duration", type: (d) => typeInto(q<HTMLInputElement>(pop(d)!, "input"), "20"), value: "20m" },
			{ name: "a date", id: "scheduled", type: (d) => typeDate(d, "2026-10-05"), value: "Mon, Oct 5" },
		])("$name being typed is saved for its own task when another task is shown", async (c) => {
			const { d, m, id } = await open("Plan");
			const other = await m.h.app.tasks.create({ title: "Other" });
			await openProp(d, c.id);
			await c.type(d);
			m.handle.current!.showTasks({ kind: "inbox" }, other.task.id);
			await settle();
			const shown = q(m.root, ".cp-tasks .cp-details");
			expect([q<HTMLInputElement>(shown, ".cp-details-title").value, pop(shown)]).toEqual(["Other", null]);
			expect(m.h.app.store.state.tasks.get(other.task.id)).toMatchObject({ scheduled: null, plannedDurationMin: null });
			m.handle.current!.showTasks({ kind: "inbox" }, id);
			await settle();
			expect(propValue(q(m.root, ".cp-tasks .cp-details"), c.id)).toBe(c.value);
		});

		it("an open date editor goes on when the day turns", async () => {
			const { d, m } = await open("Gym", { scheduled: { kind: "date", date: "2026-10-02" }, repeat: { rule: rule({ freq: "weekly" }) } });
			await openProp(d, "scheduled");
			const time = timeLine(d);
			time.focus();
			await typeInto(time, "18");
			m.h.clock.set("2026-10-02T00:30:00.000Z");
			await m.rerender();
			expect(propValue(d, "scheduled")).toBe("Today");
			expect(document.activeElement).toBe(time);
			expect([timeLine(d) === time, time.value]).toEqual([true, "18"]);
		});

		it("a repeat asked for from a row menu does not start an open Repeat editor again", async () => {
			const { d, id } = await open("Gym", { scheduled: { kind: "date", date: "2026-10-02" }, repeat: { rule: rule({ freq: "weekly" }) } });
			await openProp(d, "repeat");
			await click(option(d, "Custom…"));
			requestRepeatEdit(id);
			await settle();
			expect(d.querySelector(".cp-repeat-custom")).not.toBeNull();
		});
	});

	describe("#336: the focus after a frame", () => {
		// A picker in a popover moved the focus one frame late, over what the user did in that frame.
		const active = () => document.activeElement as HTMLElement;
		async function open(id: "scheduled" | "repeat"): Promise<HTMLElement> {
			const m = await mountApp();
			await m.h.app.tasks.create({ title: "Call the bank" });
			await settle();
			const d = await openTask(m.root, "Call the bank");
			await click(q(d, ".cp-due-chip"));
			propButton(d, id).click();
			await drawn();
			return d;
		}

		it("typing a date right after the Scheduled popover opens keeps the focus in the line", async () => {
			const d = await open("scheduled");
			expect(active()).toBe(popDay(d, "2026-10-01"));
			dateLine(d).focus();
			await settle();
			expect(active()).toBe(dateLine(d));
		});

		it("a click in the line right after an arrow key in the month keeps the focus there", async () => {
			const d = await open("scheduled");
			await settle();
			keydown(active(), "ArrowDown");
			await drawn();
			expect(active()).toBe(popDay(d, "2026-10-08"));
			dateLine(d).focus();
			await settle();
			expect(active()).toBe(dateLine(d));
		});

		it("an arrow key right after the Repeat popover opens keeps the option it went to", async () => {
			const d = await open("repeat");
			expect(active()).toBe(q(d, '[data-option="never"]'));
			keydown(active(), "ArrowDown");
			const next = active();
			expect(next.dataset.option).toBe("daily");
			await settle();
			expect(active()).toBe(next);
		});

		it("Escape right after a popover opens gives the focus back to its row, where it stays", async () => {
			for (const id of ["scheduled", "repeat"] as const) {
				const d = await open(id);
				keydown(active(), "Escape");
				await settle();
				expect(d.querySelector(".cp-line-pop")).toBeNull();
				expect(active()).toBe(propButton(d, id));
			}
		});

		it("arrow keys in one frame end on the day of the next month", async () => {
			const d = await open("scheduled");
			await settle();
			for (let i = 0; i < 5; i++) keydown(active(), "ArrowDown");
			await drawn();
			expect(active()).toBe(popDay(d, "2026-11-05"));
			await settle();
			expect(active()).toBe(popDay(d, "2026-11-05"));
		});
	});

	describe("#247: the tag popover", () => {
		const picker = (d: HTMLElement) => d.querySelector<HTMLElement>(".cp-tag-picker");
		const field = (d: HTMLElement) => q<HTMLInputElement>(picker(d)!, "input");
		const names = (d: HTMLElement) => qa(picker(d)!, '[role="option"]').map((o) => o.textContent);

		/** Plan, tagged #garden, with its tag popover open; #home, #home/calls and #work exist too. */
		async function adding() {
			const { h, host, root } = await mountApp();
			for (const name of ["garden", "Home/Calls", "work"]) await h.app.tags.create(name);
			const { task } = await h.app.tasks.create({ title: "Plan", tagKeys: ["garden"] });
			const d = await openTask(root, "Plan");
			const add = q<HTMLButtonElement>(d, ".cp-add-tag");
			await click(add);
			return { h, host, d, add, tags: () => h.app.store.state.tasks.get(task.id)!.tagKeys };
		}

		it("opens under the tags with the focus in its field and offers the tags the task does not have", async () => {
			const { d, add } = await adding();
			expect([add.getAttribute("aria-haspopup"), add.getAttribute("aria-expanded")]).toEqual(["dialog", "true"]);
			expect(labelledBy(q(d, ".cp-tag-pills .cp-line-pop"))).toBe("Add tag");
			expect(document.activeElement).toBe(field(d));
			expect(names(d)).toEqual(["#Calls", "#Home", "#work"]);
			await pressKey(field(d), "Escape");
			expect([picker(d), document.activeElement === add]).toEqual([null, true]);
		});

		it("#4: after a press on the hint under the field, Down goes back to the field", async () => {
			const { d } = await adding();
			await typeInto(field(d), "garden");
			await pressPlain(q(d, ".cp-tag-pop .cp-hint"));
			await pressFocused("ArrowDown");
			expect(document.activeElement).toBe(field(d));
		});

		it("#4: a press on the name of a tag closes it and gives the focus back to the button", async () => {
			const { d, add } = await adding();
			await pressPlain(q(d, ".cp-tag-pill-name"));
			expect([picker(d), document.activeElement]).toEqual([null, add]);
		});

		it.each([true, false])("#4: a tag removed gives its focus to the button and leaves nothing open (popover open: %s)", async (isOpen) => {
			const { d, add, tags } = await adding();
			if (!isOpen) await pressKey(field(d), "Escape");
			q(d, ".cp-tag-remove").focus();
			await click(q(d, ".cp-tag-remove"));
			expect([tags(), picker(d), document.activeElement]).toEqual([[], null, add]);
		});

		it.each<{ typed: string; names: string[]; says?: string }>([
			{ typed: "Home", names: ["#Calls", "#Home"] },
			{ typed: "#cal", names: ["#Calls", "New tag: cal"] },
			{ typed: "garden", names: [], says: "Already on this task" },
			{ typed: "a/b/c", names: [], says: "Tags can be nested one level deep, like work/calls." },
			{ typed: "work/calls", names: [], says: 'The name "Calls" is already used by another tag.' },
		])("$typed finds $names", async (c) => {
			const { d } = await adding();
			await typeInto(field(d), c.typed);
			expect(names(d)).toEqual(c.names);
			expect(picker(d)!.querySelector("p.cp-hint")?.textContent).toBe(c.says);
		});

		it.each<{ name: string; typed: string; pick: (d: HTMLElement) => Promise<unknown>; adds: string }>([
			{ name: "a click on a tag", typed: "", pick: (d) => click(q(picker(d)!, '[data-option="work"]')), adds: "work" },
			{ name: "Enter on a tag's own name", typed: "calls", pick: (d) => pressKey(field(d), "Enter"), adds: "home/calls" },
			{ name: "Enter on a new name", typed: "errand", pick: (d) => pressKey(field(d), "Enter"), adds: "errand" },
			{ name: "a click on New tag", typed: "cal", pick: (d) => click(qa(picker(d)!, '[role="option"]').at(-1)), adds: "cal" },
		])("$name adds it in one step and gives the focus back to the button", async (c) => {
			const { d, h, add, tags } = await adding();
			await typeInto(field(d), c.typed);
			await c.pick(d);
			await settle();
			expect([tags(), picker(d), document.activeElement === add]).toEqual([["garden", c.adds], null, true]);
			expect(h.app.store.undoLabel).toBe("Edit task");
		});

		it("the arrow keys go from the field to the tags, and Tab reaches them", async () => {
			const { d } = await adding();
			expect((await pressKey(field(d), "ArrowDown")).defaultPrevented).toBe(true);
			expect(document.activeElement?.textContent).toBe("#Calls");
			await pressKey(document.activeElement!, "ArrowDown");
			expect(document.activeElement?.textContent).toBe("#Home");
			expect(qa(picker(d)!, '[role="option"][tabindex="0"]').map((o) => o.textContent)).toEqual(["#Calls"]);
		});

		it("#247: Enter on a tag the task already has writes nothing and keeps the popover open", async () => {
			const { d, h } = await adding();
			const { state } = h.app.store;
			await typeInto(field(d), "garden");
			expect(picker(d)!.querySelector("p")?.textContent).toBe("Already on this task");
			await pressKey(field(d), "Enter");
			expect([field(d).value, h.app.store.state === state]).toEqual(["", true]);
		});

		it.each<{ name: string; reach: (d: HTMLElement) => Promise<unknown>; shiftKey: boolean; to: (d: HTMLElement) => HTMLElement }>([
			{ name: "Tab from the second tag goes round to the field", reach: (d) => pressKey(field(d), "ArrowDown").then(() => pressKey(document.activeElement!, "ArrowDown")), shiftKey: false, to: field },
			{ name: "Shift+Tab from the second tag goes to the first", reach: (d) => pressKey(field(d), "ArrowDown").then(() => pressKey(document.activeElement!, "ArrowDown")), shiftKey: true, to: (d) => q(picker(d)!, '[role="option"][tabindex="0"]') },
			{ name: "Tab from the repeat choice after Never goes round to Never", reach: (d) => openProp(d, "repeat").then(() => pressKey(document.activeElement!, "ArrowDown")), shiftKey: false, to: (d) => q(d, '.cp-repeat-pop [role="option"][tabindex="0"]') },
		])("#247: the focus stays in the popover: $name", async (c) => {
			const { d } = await adding();
			await c.reach(d);
			const from = document.activeElement!;
			expect(from.getAttribute("tabindex")).toBe("-1");
			const target = c.to(d);
			expect((await pressKey(from, "Tab", { shiftKey: c.shiftKey })).defaultPrevented).toBe(true);
			expect(document.activeElement).toBe(target);
			expect(d.querySelector(".cp-line-pop")).not.toBeNull();
		});

		it("a tag that cannot be made says why and stays open", async () => {
			const { d, h, host, tags } = await adding();
			h.app.tags.create = () => Promise.reject(new Error("The database is read-only."));
			await typeInto(field(d), "errand");
			await pressKey(field(d), "Enter");
			expect([tags(), field(d).value, host.messages]).toEqual([["garden"], "errand", ["The database is read-only."]]);
		});
	});

	describe("#247: the note area's actions", () => {
		const named = (root: ParentNode, sel: string) => qa(root, sel).map((b) => b.textContent);

		it("no note: two quiet rows; linked: Change and Unlink in the heading; missing: Relink and Unlink there", async () => {
			const { h, host, root } = await mountApp();
			h.notes.files.set("Plan.md", "body");
			const { task } = await h.app.tasks.create({ title: "Noted" });
			const d = await openTask(root, "Noted");
			expect(named(d, ".cp-description .cp-quiet-row")).toEqual(["Link existing note", "Create description note"]);
			await h.app.tasks.linkNote(task.id, "Plan.md");
			await settle();
			expect(named(d, ".cp-description .cp-section-heading button")).toEqual(["Change", "Unlink"]);
			h.notes.files.delete("Plan.md");
			host.noteEvents.emit("note", "Plan.md");
			await settle();
			expect(named(d, ".cp-description .cp-section-heading button")).toEqual(["Relink", "Unlink"]);
			expect(q(d, ".cp-note-card").getAttribute("role")).toBe("status");
		});

		const button = (d: HTMLElement, name: string) => qa<HTMLButtonElement>(d, ".cp-description button").find((b) => b.textContent === name)!;
		const pressButton = async (d: HTMLElement, name: string) => {
			button(d, name).focus();
			button(d, name).click();
			await settle();
		};

		/** The details of a task over the files Plan.md and Archive/Plan.md, with a note picker that works as Obsidian's. */
		const openNoted = async () => {
			const picker = notePicker();
			const { h, host, root } = await mountApp();
			host.pickNote = picker.pickNote;
			h.notes.files.set("Plan.md", "body");
			const { task } = await h.app.tasks.create({ title: "Noted" });
			const d = await openTask(root, "Noted");
			const lose = async () => {
				h.notes.files.delete("Plan.md");
				h.notes.files.set("Archive/Plan.md", "body");
				host.noteEvents.emit("note", "Plan.md");
				await settle();
			};
			return { h, task, d, picker, lose };
		};

		it.each<[string, (m: Awaited<ReturnType<typeof openNoted>>) => Promise<void>, string]>([
			[
				"linking a note",
				async ({ d, picker }) => {
					await pressButton(d, "Link existing note");
					picker.close("Plan.md");
					await settle();
				},
				"Change",
			],
			[
				"unlinking",
				async ({ h, d, task }) => {
					await h.app.tasks.linkNote(task.id, "Plan.md");
					await settle();
					await pressButton(d, "Unlink");
				},
				"Link existing note",
			],
			[
				"relinking to the suggested note",
				async ({ h, d, task, lose }) => {
					await h.app.tasks.linkNote(task.id, "Plan.md");
					await lose();
					await pressButton(d, "Relink to Archive/Plan.md");
				},
				"Change",
			],
		])("#351: %s leaves the focus on the button in its place, and a later change does not move it", async (_name, act, focused) => {
			const m = await openNoted();
			await act(m);
			expect(document.activeElement).toBe(button(m.d, focused));
			(document.activeElement as HTMLElement).blur();
			await (focused === "Change" ? m.h.app.tasks.unlinkNote(m.task.id) : m.h.app.tasks.linkNote(m.task.id, "Plan.md"));
			await settle();
			expect(document.activeElement).toBe(document.body);
		});

		it("#351: the focus moved to another control before the link is written stays there", async () => {
			const { d, picker } = await openNoted();
			await pressButton(d, "Link existing note");
			picker.close("Plan.md");
			const title = q<HTMLTextAreaElement>(d, ".cp-details-title");
			title.focus();
			await settle();
			expect(button(d, "Change")).toBeDefined();
			expect(document.activeElement).toBe(title);
		});

		it.each<[string, "linkNote" | "unlinkNote", (m: Awaited<ReturnType<typeof openNoted>>) => Promise<void>]>([
			[
				"a refused link",
				"linkNote",
				async ({ d, picker }) => {
					await pressButton(d, "Link existing note");
					picker.close("Plan.md");
					await settle();
				},
			],
			[
				"a refused unlink",
				"unlinkNote",
				async ({ h, d, task }) => {
					await h.app.tasks.linkNote(task.id, "Plan.md");
					await settle();
					await pressButton(d, "Unlink");
				},
			],
			[
				"picking the note that is already linked",
				"linkNote",
				async ({ h, d, task, picker }) => {
					await h.app.tasks.linkNote(task.id, "Plan.md");
					await settle();
					await pressButton(d, "Change");
					picker.close("Plan.md");
					await settle();
				},
			],
			[
				"picking a note that was linked elsewhere while the picker was open",
				"linkNote",
				async ({ h, d, task, picker }) => {
					await pressButton(d, "Link existing note");
					await h.app.tasks.linkNote(task.id, "Plan.md");
					await settle();
					picker.close("Plan.md");
					await settle();
				},
			],
		])("#351: after %s, a later change does not pull the focus", async (name, write, act) => {
			const m = await openNoted();
			const { h, task } = m;
			if (name.startsWith("a refused")) vi.spyOn(h.app.tasks, write).mockRejectedValueOnce(new Error("read-only"));
			await act(m);
			(document.activeElement as HTMLElement).blur();
			const linked = h.app.store.state.tasks.get(task.id)!.descriptionNote !== null;
			await (linked ? h.app.tasks.unlinkNote(task.id) : h.app.tasks.linkNote(task.id, "Plan.md"));
			await settle();
			expect(document.activeElement).toBe(document.body);
		});

		it("#351: a cancelled note picker leaves the focus on its button, and a link made elsewhere does not move it", async () => {
			const { h, task, d, picker } = await openNoted();
			await pressButton(d, "Link existing note");
			picker.close(null);
			await settle();
			expect(document.activeElement).toBe(button(d, "Link existing note"));
			(document.activeElement as HTMLElement).blur();
			await h.app.tasks.linkNote(task.id, "Plan.md");
			await settle();
			expect(document.activeElement).toBe(document.body);
		});
	});

	describe("details pane", () => {
		it("top bar: priority checkbox, date chip, priority flag, more menu", async () => {
			const { h, host, root } = await mountApp();
			const { task } = await h.app.tasks.create({
				title: "Plan",
				scheduled: { kind: "datetime", local: "2026-10-01T19:00", tz: "Europe/Berlin" },
				plannedDurationMin: 45,
			});
			await h.app.tasks.setPriority(task.id, 1);
			const d = await openTask(root, "Plan");
			const top = d.querySelector(".cp-details-top")!;
			expect(top.querySelector(".cp-task-checkbox")!.classList.contains("cp-pri-1")).toBe(true);
			const chip = top.querySelector<HTMLButtonElement>(".cp-due-chip")!;
			expect(chip.tagName).toBe("BUTTON");
			expect(chip.textContent).toContain("Today, 19:00 · 45m");
			expect(chip.classList.contains("is-today")).toBe(true);
			const flag = top.querySelector<HTMLButtonElement>('[aria-label="Priority: high"]')!;
			expect(icon(flag)).toBe("flag");
			flag.click();
			const menu = host.menus.at(-1);
			// One icon per meaning: every priority menu item is a flag.
			for (const title of ["High", "Medium", "Low", "None"]) expect(menuItem(menu, title).icon).toBe("flag");
			expect(menuItem(menu, "Medium").run).toBeTypeOf("function");
			menuItem(menu, "Medium").run();
			await settle();
			expect(h.app.store.state.tasks.get(task.id)?.priority).toBe(2);
			expect(top.querySelector('[aria-label="Priority: medium"]')).not.toBeNull();
			expect(top.querySelector('[aria-label="More task actions"]')).not.toBeNull();
		});

		it("#4: Enter that saved a property and is still down does not open its popover again", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Call the bank" });
			const d = await openTask(root, "Call the bank");
			const pop = await openProp(d, "scheduled");
			await typeInto(dateLine(pop), "Oct 14");
			dateLine(pop).focus();
			await pressFocused("Enter");
			expect([d.querySelector(".cp-line-pop"), document.activeElement]).toEqual([null, propButton(d, "scheduled")]);
			expect((await pressFocused("Enter", { repeat: true })).defaultPrevented).toBe(true);
			expect((await pressFocused("Enter")).defaultPrevented).toBe(false);
		});

		it("#4: Enter and Escape that end a composition neither leave the title nor put the old one back", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Call the bank" });
			const title = q<HTMLTextAreaElement>(await openTask(root, "Call the bank"), ".cp-details-title");
			title.focus();
			await typeInto(title, "Call the bank today");
			for (const key of ["Enter", "Escape"]) await pressFocused(key, { isComposing: true });
			expect([document.activeElement, title.value]).toEqual([title, "Call the bank today"]);
		});

		interface TitleField {
			m: AppMount;
			id: string;
			/** Types a title; `save` then leaves the field. */
			type: (title: string) => Promise<void>;
			save: (title: string) => Promise<void>;
		}
		it.each<{ name: string; go: (t: TitleField) => Promise<unknown>; shown: string; stored?: string; message?: string }>([
			{ name: "a refused save", go: (t) => ((t.m.h.app.tasks.update = () => Promise.reject(new Error("read-only"))), t.save("B")), shown: "A", message: "read-only" },
			{
				name: "a title typed while the one before is being saved",
				go: async (t) => {
					const release = holdQueue(t.m);
					await t.save("B");
					await t.type("C");
					release();
				},
				shown: "C",
				stored: "B",
			},
			{
				name: "a title typed while the two before are being saved",
				go: async (t) => {
					const release = holdQueue(t.m);
					await t.save("B");
					await t.save("C");
					await t.type("D");
					release();
				},
				shown: "D",
				stored: "C",
			},
			{
				name: "the old title put back while a new one is being saved",
				go: async (t) => {
					const release = holdQueue(t.m);
					await t.save("B");
					await t.save("A");
					release();
				},
				shown: "A",
			},
			{
				name: "a title cleared while another one is being saved",
				go: async (t) => {
					const release = holdQueue(t.m);
					await t.save("B");
					await t.save(" ");
					release();
				},
				shown: "B",
				message: "A task needs a title. The previous title was restored.",
			},
			{
				name: "a title changed elsewhere while one is being saved",
				go: async (t) => {
					const release = holdQueue(t.m);
					await t.save("B");
					void t.m.h.app.tasks.update(t.id, { title: "C" });
					release();
				},
				shown: "C",
			},
			{ name: "another change of the task while typing", go: async (t) => (await t.type("B"), t.m.h.app.tasks.update(t.id, { important: true })), shown: "B", stored: "A" },
			{ name: "a title changed elsewhere while typing", go: async (t) => (await t.type("B"), t.m.h.app.tasks.update(t.id, { title: "C" })), shown: "C" },
		])("#341: the title field after $name", async ({ go, shown, stored = shown, message }) => {
			const m = await mountApp();
			const { task } = await m.h.app.tasks.create({ title: "A" });
			const title = q<HTMLTextAreaElement>(await openTask(m.root, "A"), ".cp-details-title");
			const type = async (text: string) => {
				title.focus();
				await typeInto(title, text);
			};
			const save = async (text: string) => {
				await type(text);
				title.blur();
				await settle();
			};
			const inStore = () => m.h.app.store.state.tasks.get(task.id)!.title;
			await go({ m, id: task.id, type, save });
			await settle();
			expect([title.value, inStore()]).toEqual([shown, stored]);
			expect(m.host.messages).toEqual(message === undefined ? [] : [expect.stringContaining(message)]);
			// Leaving the field saves what was typed since, and nothing when that is what is stored.
			const steps = undoDepth(m);
			title.focus();
			title.blur();
			await settle();
			expect([title.value, inStore(), undoDepth(m)]).toEqual([shown, shown, steps + (shown === stored ? 0 : 1)]);
		});

		it("#341: a change elsewhere leaves the text of a running composition alone", async () => {
			const { h, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Call the bank" });
			const title = q<HTMLTextAreaElement>(await openTask(root, "Call the bank"), ".cp-details-title");
			title.focus();
			title.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
			await typeInto(title, "Call the bank to");
			// Setting the value, even to the same text, ends a composition.
			const set = vi.spyOn(title, "value", "set");
			await h.app.tasks.update(task.id, { important: true });
			await settle();
			expect([title.value, set.mock.calls]).toEqual(["Call the bank to", []]);
		});

		describe("Make subtask of…", () => {
			/** The details of "Call the bank" with the picker of a parent open from the menu, beside two more tasks and a subtask. */
			async function openParentPicker() {
				const m = await mountApp();
				const { h, host, root } = m;
				const make = async (title: string, more: Partial<TaskInput> = {}) => (await h.app.tasks.create({ title, scheduled: { kind: "date", date: "2026-09-30" }, ...more })).task;
				const report = await make("Quarterly report");
				await make("Collect the numbers", { parentId: report.id });
				await make("Annual budget");
				const task = await make("Call the bank");
				const d = await openTask(root, "Call the bank");
				await click(q(d, '[aria-label="More task actions"]'));
				menuItem(host.menus.at(-1), "Make subtask of…").run();
				await settle();
				const parentOf = () => h.app.store.state.tasks.get(task.id)?.parentId;
				const isOpen = () => root.querySelector(".cp-picker-pop") !== null;
				expect(isOpen()).toBe(true);
				return { m, h, root, d, task, report, parentOf, more: q(d, '[aria-label="More task actions"]'), isOpen };
			}

			it("#4: offers the open top-level tasks except itself under the top line, and moves the task under the picked one", async () => {
				const { h, d, report, parentOf, more, isOpen } = await openParentPicker();
				expect(q(d, ".cp-picker-pop").parentElement).toBe(q(d, ".cp-details-top"));
				expect([document.activeElement, pickerField(d).placeholder]).toEqual([pickerField(d), "Find the parent task"]);
				expect(pickerTexts(d)).toEqual(["Annual budget", "Quarterly report"]);
				expect(d.querySelector('.cp-picker-pop [aria-selected="true"]')).toBeNull();
				await click(pickerRow(d, report.id));
				await settle();
				expect([parentOf(), isOpen(), document.activeElement]).toEqual([report.id, false, more]);
				await h.app.store.undo();
				expect(parentOf()).toBeNull();
			});

			it("#4: Enter still held from the menu picks no task; the next press does", async () => {
				const { d, parentOf, isOpen } = await openParentPicker();
				expect((await pressFocused("Enter", { repeat: true })).defaultPrevented).toBe(true);
				expect([parentOf(), isOpen(), document.activeElement]).toEqual([null, true, pickerField(d)]);
				await pressFocused("Enter");
				expect([parentOf() !== null, isOpen()]).toEqual([true, false]);
				// The focus is back on the button of the menu, which the key still down does not press.
				expect((await pressFocused("Enter", { repeat: true })).defaultPrevented).toBe(true);
			});

			it("#4: Escape changes nothing and gives the focus back to the button of the menu", async () => {
				const { d, parentOf, more, isOpen } = await openParentPicker();
				await pressKey(pickerField(d), "Escape");
				expect([parentOf(), isOpen(), document.activeElement]).toEqual([null, false, more]);
			});

			it("#4: another task closes it, also when the first one is shown again", async () => {
				const { root, isOpen } = await openParentPicker();
				await openTask(root, "Annual budget");
				expect(isOpen()).toBe(false);
				await openTask(root, "Call the bank");
				expect(isOpen()).toBe(false);
			});

			it("#4: another task shown without a press, as by a link in a note, closes it for good", async () => {
				const { m, task, report, isOpen } = await openParentPicker();
				for (const id of [report.id, task.id]) {
					m.handle.current!.showTasks({ kind: "inbox" }, id);
					await settle();
					expect(isOpen()).toBe(false);
				}
			});

			it("#4: a task deleted meanwhile closes it", async () => {
				const { h, task, isOpen } = await openParentPicker();
				await h.app.tasks.delete(task.id);
				await settle();
				expect(isOpen()).toBe(false);
			});
		});

		it("#221: a repeating task shows, links and unlinks the note of its current day, and offers to create none", async () => {
			const { h, root } = await mountApp();
			h.notes.files.set("Today.md", "Squats");
			const { task } = await h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-09-30" }, repeat: { rule: rule() } });
			await h.app.tasks.linkNote(task.id, "Yesterday.md", "2026-09-30");
			const d = await openTask(root, "Gym");
			const empty = d.querySelector(".cp-description.is-empty")!;
			expect([...empty.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Link existing note"]);
			await h.app.tasks.linkNote(task.id, "Today.md");
			await settle();
			expect(d.querySelector(".cp-description.is-linked .cp-note-name")?.textContent).toBe("Today");
			[...d.querySelectorAll<HTMLButtonElement>(".cp-description button")].find((b) => b.textContent === "Unlink")!.click();
			await settle();
			expect([...h.app.store.state.occurrenceOverrides.keys()]).toEqual([`${task.id}:2026-09-30`]);
			expect(d.querySelector(".cp-description.is-empty")).not.toBeNull();
		});

		it.each([
			["Relink to Archive/Gym.md", "2026-10-01 Archive/Gym.md"],
			["Relink", "2026-10-01 Picked.md"],
			["Unlink", null],
		])("#221: past midnight, %s still acts on the day whose note the pane shows", async (button, linked) => {
			const { h, host, root } = await mountApp();
			h.notes.files.set("Archive/Gym.md", "");
			host.pickNote = () => Promise.resolve("Picked.md");
			const { task } = await h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: rule() } });
			await h.app.tasks.linkNote(task.id, "Gym.md");
			await h.app.tasks.linkNote(task.id, "Tomorrow.md", "2026-10-02");
			const d = await openTask(root, "Gym");
			h.clock.set("2026-10-02T08:00:00.000Z");
			[...d.querySelectorAll<HTMLButtonElement>(".cp-description button")].find((b) => b.textContent === button)!.click();
			await settle();
			const days = [...h.app.store.state.occurrenceOverrides.values()].map((o) => `${o.occurrenceDate} ${o.note?.path}`);
			expect(days.sort()).toEqual([...(linked === null ? [] : [linked]), "2026-10-02 Tomorrow.md"]);
		});

		it("shows No date and priority none", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Bare" });
			const d = await openTask(root, "Bare");
			expect(d.querySelector(".cp-due-chip")?.textContent).toContain("No date");
			expect(d.querySelector('[aria-label="Priority: none"]')).not.toBeNull();
		});

		it("#247: the date chip shows a hidden chevron-down when fields are closed and chevron-up when open", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Plan" });
			const d = await openTask(root, "Plan");
			const chip = q<HTMLButtonElement>(d, ".cp-due-chip");
			const chevron = () => q(chip, ".cp-due-chip-chevron");
			expect(chip.getAttribute("aria-expanded")).toBe("false");
			expect(chevron().getAttribute("aria-hidden")).toBe("true");
			expect(chevron().getAttribute("data-icon")).toBe("chevron-down");
			expect(q(chip, ".cp-due-chip-text").textContent).toBe("No date");

			await click(chip);
			expect(chip.getAttribute("aria-expanded")).toBe("true");
			expect(d.querySelector(".cp-details-fields")).not.toBeNull();
			expect(chevron().getAttribute("data-icon")).toBe("chevron-up");
			// Open, the rows say the date: the line above says only what it opens.
			expect(q(chip, ".cp-due-chip-text").textContent).toBe("Details");
			expect(chip.getAttribute("aria-label")).toBe("Date and details: No date");

			await click(chip);
			expect(chip.getAttribute("aria-expanded")).toBe("false");
			expect(d.querySelector(".cp-details-fields")).toBeNull();
			expect(chevron().getAttribute("data-icon")).toBe("chevron-down");
		});

		it.each<{ name: string; input: Partial<TaskInput>; icons: string[] }>([
			{ name: "a scheduled date", input: { scheduled: { kind: "date", date: "2026-10-02" } }, icons: ["calendar", "chevron-down"] },
			{ name: "a scheduled date before a deadline", input: { scheduled: { kind: "date", date: "2026-10-02" }, deadline: { kind: "date", date: "2026-10-03" } }, icons: ["calendar", "chevron-down"] },
			{ name: "a deadline alone", input: { deadline: { kind: "date", date: "2026-10-03" } }, icons: ["alarm-clock", "chevron-down"] },
			{ name: "no date", input: {}, icons: ["calendar", "chevron-down"] },
		])("#247: the date chip starts with the icon of $name, and drops it while open", async (c) => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Plan", ...c.input });
			const d = await openTask(root, "Plan");
			const chip = q<HTMLButtonElement>(d, ".cp-due-chip");
			const icons = () => qa(chip, "[data-icon]").map((i) => i.getAttribute("data-icon"));
			expect(icons()).toEqual(c.icons);
			expect(chip.firstElementChild?.getAttribute("data-icon")).toBe(c.icons[0]);
			await click(chip);
			expect(icons()).toEqual(["chevron-up"]);
		});

		it("#247: a tag pill holds its name in an element of its own, with the whole name on hover", async () => {
			const { h, root } = await mountApp();
			const long = "a".repeat(64);
			const tag = await h.app.tags.create(long, "blue");
			await h.app.tasks.create({ title: "Tagged", tagKeys: [tag.key] });
			const d = await openTask(root, "Tagged");
			const pill = q(d, ".cp-details-tags .cp-tag-pill");
			const name = q(pill, ".cp-tag-pill-name");
			expect([name.textContent, name.title]).toEqual([`#${long}`, long]);
			expect(q(pill, ".cp-tag-remove").parentElement).toBe(pill);
		});

		it("#247: the relink button carries the whole path on hover", async () => {
			const { h, root } = await mountApp();
			h.notes.files.set("Archive/Plan.md", "");
			const { task } = await h.app.tasks.create({ title: "Noted" });
			await h.app.tasks.linkNote(task.id, "Plan.md");
			const d = await openTask(root, "Noted");
			const relink = q<HTMLButtonElement>(d, ".cp-description.is-missing .cp-tint-button");
			expect([relink.textContent, relink.title]).toEqual(["Relink to Archive/Plan.md", "Archive/Plan.md"]);
		});

		it("body: add-tag button, tag pills, subtasks n / m", async () => {
			const { h, root } = await mountApp();
			const tag = await h.app.tags.create("work", "blue");
			const { task } = await h.app.tasks.create({ title: "Parent", tagKeys: [tag.key] });
			const sub = await h.app.tasks.create({ title: "Child", parentId: task.id });
			await h.app.tasks.complete(sub.task.id);
			const d = await openTask(root, "Parent");
			expect(d.querySelector(".cp-details-tags .cp-tag-pill.cp-hue-blue")?.textContent).toContain("#work");
			const add = d.querySelector<HTMLButtonElement>(".cp-add-tag")!;
			expect(add.getAttribute("aria-label")).toBe("Add tag");
			const count = q(d, ".cp-subtasks-count");
			expect(q(count, '[aria-hidden="true"]').textContent).toBe("1/1");
			expect(q(count, ".cp-sr-only").textContent).toBe("1 / 1");
		});

		it("#106: a tag typed in Add tag for one task is not carried to the next selected task", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Alpha" });
			const { task: bravo } = await h.app.tasks.create({ title: "Bravo" });
			const d = await openTask(root, "Alpha");
			await click(q(d, ".cp-add-tag"));
			await typeInto(q<HTMLInputElement>(d, ".cp-tag-picker input"), "errand");
			[...root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")].find((e) => e.textContent?.includes("Bravo"))!.click();
			await settle();
			const pane = root.querySelector<HTMLElement>(".cp-tasks .cp-details")!;
			expect(pane.querySelector<HTMLInputElement>(".cp-details-title")!.value).toBe("Bravo");
			expect(pane.querySelector(".cp-tag-picker")).toBeNull();
			await click(q(pane, ".cp-add-tag"));
			const input = q<HTMLInputElement>(pane, ".cp-tag-picker input");
			expect(input.value).toBe("");
			await pressKey(input, "Enter");
			expect(h.app.store.state.tasks.get(bravo.id)!.tagKeys).toEqual([]);
		});

		it("note card: none, linked (file name, open button), missing", async () => {
			const { h, host, root } = await mountApp();
			h.notes.files.set("Notes/Plan.md", "body");
			const { task } = await h.app.tasks.create({ title: "Noted" });
			let d = await openTask(root, "Noted");
			expect(d.querySelector(".cp-description.is-empty")).not.toBeNull();
			await h.app.tasks.linkNote(task.id, "Notes/Plan.md");
			await settle();
			d = root.querySelector<HTMLElement>(".cp-tasks .cp-details")!;
			const card = d.querySelector(".cp-description.is-linked")!;
			expect(card.querySelector(".cp-note-name")?.textContent).toBe("Plan");
			expect(icon(card.querySelector(".cp-note-head"))).toBe("file-text");
			const open = card.querySelector<HTMLButtonElement>('[aria-label="Open note"]')!;
			expect(icon(open)).toBe("external-link");
			open.click();
			expect(host.opened).toEqual(["Notes/Plan.md"]);
			h.notes.files.delete("Notes/Plan.md");
			host.noteEvents.emit("note", "Notes/Plan.md");
			await settle();
			expect(root.querySelector(".cp-tasks .cp-description.is-missing")).not.toBeNull();
		});

		it("#210: note card lists the other linked tasks one per line, with the full title on hover", async () => {
			const { h, root } = await mountApp();
			h.notes.files.set("Notes/Plan.md", "body");
			const long = "Module 1, Network Automation with RESTCONF, from 27%, then the post-assessment";
			const { task } = await h.app.tasks.create({ title: "Noted" });
			const { task: other } = await h.app.tasks.create({ title: long });
			await h.app.tasks.create({ title: "Short one" }).then(({ task: t }) => h.app.tasks.linkNote(t.id, "Notes/Plan.md"));
			await h.app.tasks.linkNote(task.id, "Notes/Plan.md");
			await h.app.tasks.linkNote(other.id, "Notes/Plan.md");
			await openTask(root, "Noted");
			const also = root.querySelector<HTMLElement>(".cp-tasks .cp-details .cp-also-linked")!;
			expect(also.querySelector(".cp-also-linked-label")?.textContent).toBe("Also linked from");
			const items = [...also.querySelectorAll("ul > li")];
			expect(items.map((li) => li.textContent).sort()).toEqual([long, "Short one"].sort());
			const button = items.map((li) => li.querySelector<HTMLButtonElement>("button.cp-link-button")!).find((b) => b.textContent === long)!;
			expect(button.title).toBe(long);
			button.click();
			await settle();
			expect(root.querySelector<HTMLTextAreaElement>(".cp-tasks .cp-details .cp-details-title")?.value).toBe(long);
		});

		it("note card: only the .md extension is hidden from the name", async () => {
			const { h, root } = await mountApp();
			h.notes.files.set("Files/report.pdf", "body");
			const { task } = await h.app.tasks.create({ title: "Reported" });
			await openTask(root, "Reported");
			await h.app.tasks.linkNote(task.id, "Files/report.pdf");
			await settle();
			const d = root.querySelector<HTMLElement>(".cp-tasks .cp-details")!;
			expect(d.querySelector(".cp-note-name")?.textContent).toBe("report.pdf");
		});

		const footButtons = (root: HTMLElement) => qa<HTMLButtonElement>(root, ".cp-tasks .cp-details-foot > *");

		it("#247: the foot holds Start focus, which starts focus on the task, then Delete, and nothing else", async () => {
			const { h, host, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Footed" });
			await openTask(root, "Footed");
			const [focus, del] = footButtons(root);
			expect(footButtons(root).map((b) => [b.tagName, b.textContent])).toEqual([["BUTTON", "Start focus"], ["BUTTON", "Delete"]]);
			expect(icon(focus!)).toBe("play");
			expect(icon(del!)).toBeUndefined();
			const started: (string | null)[] = [];
			host.startFocus = async (id: string | null) => {
				started.push(id);
			};
			await click(focus);
			expect(started).toEqual([task.id]);
		});

		it("#247: Delete in the foot moves the task to Trash and closes the pane, and Undo brings it back", async () => {
			const { h, host, root } = await mountApp();
			const notices = recordNotices(host);
			const { task } = await h.app.tasks.create({ title: "Doomed" });
			await openTask(root, "Doomed");
			await click(footButtons(root)[1]);
			expect(h.app.store.state.tasks.has(task.id)).toBe(false);
			expect(root.querySelector(".cp-tasks .cp-details")).toBeNull();
			expect(notices).toHaveLength(1);
			await h.app.store.undo();
			expect(h.app.store.state.tasks.has(task.id)).toBe(true);
		});

		it("#247: Delete in the foot asks first for a task with subtasks, and cancelling changes nothing", async () => {
			const { h, host, root } = await mountApp();
			const { asked } = recordChoices(host);
			const { task } = await h.app.tasks.create({ title: "Parent" });
			await h.app.tasks.create({ title: "Child", parentId: task.id });
			await openTask(root, "Parent");
			const before = h.app.store.state;
			await click(footButtons(root)[1]);
			expect(asked.map((a) => a.title)).toEqual(["Delete task"]);
			expect(h.app.store.state).toBe(before);
			expect(root.querySelector(".cp-tasks .cp-details")).not.toBeNull();
		});
	});

	describe("list icon and color editing", () => {
		it("the list menu offers Change icon and Change color", async () => {
			const { h, host, root } = await mountApp();
			const cat = await h.app.categories.create("Study");
			await settle();
			sidebarItem(root, "Study").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
			const menu = host.menus.at(-1);
			host.nextIcon = "book-open";
			menuItem(menu, "Change icon…").run();
			await settle();
			expect(h.app.store.state.categories.get(cat.id)?.icon).toBe("book-open");
			expect(icon(sidebarItem(root, "Study"))).toBe("book-open");

			host.nextIcon = null;
			menuItem(menu, "Change icon…").run();
			await settle();
			expect(h.app.store.state.categories.get(cat.id)?.icon).toBeNull();

			host.nextIcon = undefined;
			menuItem(menu, "Change icon…").run();
			await settle();
			expect(h.app.store.state.categories.get(cat.id)?.icon).toBeNull();

			menuItem(menu, "Change color…").run();
			const colorMenu = host.menus.at(-1);
			menuItem(colorMenu, "Green").run();
			await settle();
			expect(h.app.store.state.categories.get(cat.id)?.color).toBe("green");
			expect(sidebarItem(root, "Study").classList.contains("cp-hue-green")).toBe(true);
			menuItem(host.menus.at(-1), "None").run();
			await settle();
			expect(h.app.store.state.categories.get(cat.id)?.color).toBeNull();
		});

		it("the color menu lists all eight colors and none, marking the current one", async () => {
			const { h, host, root } = await mountApp();
			const cat = await h.app.categories.create("Study");
			await h.app.categories.setColor(cat.id, "pink");
			await settle();
			sidebarItem(root, "Study").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
			menuItem(host.menus.at(-1), "Change color…").run();
			const items = host.menus.at(-1)!.filter((i) => i !== "separator");
			expect(items.map((i) => i.title)).toEqual(["Red", "Orange", "Yellow", "Green", "Cyan", "Blue", "Purple", "Pink", "None"]);
			expect(items.filter((i) => i.checked).map((i) => i.title)).toEqual(["Pink"]);
		});
	});

	describe("details completion checkbox", () => {
		it("reflects completing and reopening at once (checked, aria-label, no other interaction)", async () => {
			const { h, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Finish me" });
			const d = await openTask(root, "Finish me");
			const box = () => d.querySelector<HTMLInputElement>(".cp-details-top .cp-task-checkbox")!;
			expect(box().checked).toBe(false);
			box().click();
			await settle();
			expect(h.app.store.state.tasks.get(task.id)?.status).toBe("completed");
			expect(box().checked).toBe(true);
			expect(box().getAttribute("aria-label")).toBe('Reopen "Finish me"');
			box().click();
			await settle();
			expect(box().checked).toBe(false);
			expect(box().getAttribute("aria-label")).toBe('Complete "Finish me"');
		});
	});

	describe("details subtasks use the Quick Add parser", () => {
		const subInput = (d: HTMLElement) => d.querySelector<HTMLInputElement>(".cp-details-section .cp-qa-input")!;

		it("parses date, priority and tags, keeps the parent's category and ID", async () => {
			const { h, root } = await mountApp();
			const cat = await h.app.categories.create("Study");
			const { task: parent } = await h.app.tasks.create({ title: "Parent", categoryId: cat.id });
			sidebarItem(root, "Study").click();
			await settle();
			[...root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")].find((e) => e.textContent?.includes("Parent"))!.click();
			await settle();
			const d = root.querySelector<HTMLElement>(".cp-tasks .cp-details")!;
			await typeInto(subInput(d), "Read ch 2 tomorrow !1 #reading");
			await pressKey(subInput(d), "Enter");
			const subs = [...h.app.store.state.tasks.values()].filter((t) => t.parentId === parent.id);
			expect(subs).toHaveLength(1);
			const sub = subs[0]!;
			expect(sub.title).toBe("Read ch 2");
			expect(sub.scheduled).toEqual({ kind: "date", date: addDays(h.app.queryContext().today, 1) });
			expect(sub.priority).toBe(1);
			expect(sub.tagKeys).toEqual(["reading"]);
			expect(sub.categoryId).toBe(cat.id);
			// The input is empty and ready for the next one.
			expect(subInput(d).value).toBe("");
		});

		it("a typed @Category never moves a subtask: it stays in the parent's category", async () => {
			const { h, root } = await mountApp();
			const study = await h.app.categories.create("Study");
			const work = await h.app.categories.create("Work");
			const { task: parent } = await h.app.tasks.create({ title: "Parent", categoryId: study.id });
			sidebarItem(root, "Study").click();
			await settle();
			[...root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")].find((e) => e.textContent?.includes("Parent"))!.click();
			await settle();
			const d = root.querySelector<HTMLElement>(".cp-tasks .cp-details")!;
			await typeInto(subInput(d), "Draft @Work");
			await pressKey(subInput(d), "Enter");
			const sub = [...h.app.store.state.tasks.values()].find((t) => t.parentId === parent.id)!;
			expect(sub.categoryId).toBe(study.id);
			expect(sub.categoryId).not.toBe(work.id);
		});
	});
});

describe("duration in the details line", () => {
	useOldSeries();

	// Issue 42: the details line writes a planned duration like a row does ("1h 30m"), not as raw minutes.

	const task = (plannedDurationMin: number | null) => ({ scheduled: null, deadline: null, plannedDurationMin });

	describe("details line duration", () => {
		it("writes 90 minutes as 1h 30m", () => {
			expect(detailsDateText(task(90), "UTC", "2026-10-10")).toBe("No date · 1h 30m");
		});

		it("writes whole hours and short durations the way formatDuration does", () => {
			expect(detailsDateText(task(120), "UTC", "2026-10-10")).toBe("No date · 2h");
			expect(detailsDateText(task(45), "UTC", "2026-10-10")).toBe("No date · 45m");
		});

		it("puts a repeat before the duration", () => {
			expect(detailsDateText(task(60), "UTC", "2026-10-10", { repeat: "every Fri" })).toBe("No date · every Fri · 1h");
		});

		it("shows nothing for a task without a duration", () => {
			expect(detailsDateText(task(null), "UTC", "2026-10-10")).toBe("No date");
		});
	});

	describe("the day of a repeating task", () => {
		// Today is Thursday 2026-10-01. Gym repeats every day from Monday 2026-09-28: Tuesday is done, Monday and
		// Wednesday are missed, Tuesday, Wednesday and today have a note.
		async function gym(extra: (h: AppMount["h"], id: string) => Promise<unknown> = async () => undefined) {
			const m = await mountApp();
			const { app, notes } = m.h;
			for (const path of ["Tue.md", "Wed.md", "Today.md"]) notes.files.set(path, path);
			const { task } = await app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-09-28" }, repeat: { rule: rule() } });
			await app.recurrence.complete(task.id, "2026-09-29");
			await app.tasks.linkNote(task.id, "Tue.md", "2026-09-29");
			await app.tasks.linkNote(task.id, "Wed.md", "2026-09-30");
			await app.tasks.linkNote(task.id, "Today.md", "2026-10-01");
			await app.tasks.create({ title: "Dentist", scheduled: { kind: "date", date: "2026-10-01" } });
			await extra(m.h, task.id);
			await openCalendar(m);
			return { m, id: task.id };
		}
		const openDay = (m: AppMount, day: string) => click(entries(cal(m.root), "Gym").find((e) => entryName(e).includes(day)));
		const pane = (m: AppMount) => q(cal(m.root), ".cp-details");
		const heading = (m: AppMount) => dayText(pane(m));
		const back = (m: AppMount) => dayButtons(pane(m)).find((b) => b.textContent.startsWith("Back to")) ?? null;
		const box = (m: AppMount) => {
			const { checked, disabled } = q<HTMLInputElement>(pane(m), ".cp-details-top .cp-task-checkbox");
			return [q(pane(m), ".cp-details-top .cp-task-checkbox").getAttribute("aria-label"), checked, disabled];
		};
		const note = (m: AppMount) => pane(m).querySelector(".cp-note-name")?.textContent ?? null;
		const never = (h: AppMount["h"], id: string) => h.app.recurrence.setRepeat(id, null);
		const stopped = (h: AppMount["h"], id: string) => h.app.recurrence.stop(id);
		const thursdays = (h: AppMount["h"], id: string) => h.app.recurrence.setRepeat(id, rule({ freq: "weekly", weekdays: ["TH"] }));

		it.each([
			{ name: "a done day", open: "Sep 29", heading: "Tue, Sep 29 · Done", back: "Back to Today", note: "Tue", box: ['Reopen "Gym" for Tue, Sep 29', true, false] },
			{ name: "a missed day", open: "Sep 30", heading: "Wed, Sep 30 · Missed", back: "Back to Today", note: "Wed", box: ['Complete "Gym" for Yesterday', false, false] },
			{ name: "the current day", open: "Oct 1", heading: "Thu, Oct 1 · Today", back: undefined, note: "Today", box: ['Complete "Gym"', false, false] },
			{ name: "a coming day", open: "Oct 2", heading: "Fri, Oct 2 · Coming up", back: "Back to Today", note: null, box: ['Complete "Gym" for Tomorrow', false, true] },
			{
				name: "a day kept only for its note",
				open: "Oct 3",
				heading: "Sat, Oct 3 · Not due",
				back: "Back to Today",
				note: "Sat",
				box: ['Complete "Gym" for Sat, Oct 3', false, true],
				extra: async (h: AppMount["h"], id: string) => {
					h.notes.files.set("Sat.md", "");
					await h.app.tasks.linkNote(id, "Sat.md", "2026-10-03");
					await h.app.recurrence.setRepeat(id, rule({ freq: "weekly", weekdays: ["TH"] }));
				},
			},
			{ name: "a done day of a task that no longer repeats", open: "Sep 29", heading: "Tue, Sep 29 · Done", back: "Back to task", note: "Tue", box: ['Reopen "Gym" for Tue, Sep 29', true, true], extra: never },
			{ name: "a done day before the date the series was moved to", open: "Sep 29", heading: "Tue, Sep 29 · Done", back: "Back to Fri, Oct 2", note: "Tue", box: ['Reopen "Gym" for Tue, Sep 29', true, true], extra: (h: AppMount["h"], id: string) => h.app.tasks.update(id, { scheduled: { kind: "date", date: "2026-10-02" } }) },
			{ name: "a missed day of a task that no longer repeats", open: "Sep 30", heading: "Wed, Sep 30 · Not due", back: "Back to task", note: "Wed", box: ['Complete "Gym" for Yesterday', false, true], extra: never },
		])("#221: $name opened from the calendar shows its state, its note and what the checkbox does", async (c) => {
			const { m } = await gym(c.extra);
			await openDay(m, c.open);
			expect({ heading: heading(m), back: back(m)?.textContent, note: note(m), box: box(m) }).toEqual({ heading: c.heading, back: c.back, note: c.note, box: c.box });
			expect(pane(m).textContent).not.toContain("Create description note");
			// Only the entry of the day shown is marked.
			const marked = [...cal(m.root).querySelectorAll(".cp-cal-entry.is-selected")].map(entryName);
			expect(marked).toHaveLength(1);
			expect(marked[0]).toContain(c.open);
		});

		it.each([
			{ name: "whose current day is further away", to: async (h: AppMount["h"], id: string) => void (await h.app.tasks.update(id, { scheduled: { kind: "date", date: "2026-10-09" } })), heading: "Fri, Oct 9" },
			{ name: "that ended on a skipped day", to: async (h: AppMount["h"], id: string) => {
				await h.app.recurrence.setRepeat(id, rule(), undefined, { kind: "date", date: "2026-10-01" });
				await h.app.recurrence.skip(id);
			}, heading: "Thu, Oct 1 · Skipped" },
			{ name: "that was stopped before today was done", to: stopped, heading: "Thu, Oct 1 · Not due" },
			{ name: "that no longer repeats", to: never, heading: null },
		])("#221: without a chosen day, a task $name says so above the note", async ({ to, heading: expected }) => {
			const { m, id } = await gym();
			await to(m.h, id);
			await settle();
			m.handle.current!.showTasks({ kind: "inbox" }, id);
			await settle();
			const d = q(m.root, ".cp-tasks .cp-details");
			expect(dayText(d)).toBe(expected);
			expect(d.textContent).not.toContain("Back to");
		});

		it("#221: the checkbox completes a missed day and stays on it with its note; Undo and a second click take it back", async () => {
			const { m, id } = await gym();
			const chip = () => q(pane(m), ".cp-due-chip").textContent;
			await openDay(m, "Sep 30");
			const before = chip();
			await click(q(pane(m), ".cp-details-top .cp-task-checkbox"));
			expect(m.h.app.store.state.occurrenceRecords.get(`${id}:2026-09-30`)?.status).toBe("done");
			expect(m.host.messages.at(-1)).toBe('Completed "Gym" for Yesterday.');
			expect([heading(m), note(m), chip()]).toEqual(["Wed, Sep 30 · Done", "Wed", before]);
			expect(before).toContain("Today");
			await m.host.undoButtons.at(-1)!();
			await settle();
			expect(heading(m)).toBe("Wed, Sep 30 · Missed");
			await click(q(pane(m), ".cp-details-top .cp-task-checkbox"));
			await click(q(pane(m), ".cp-details-top .cp-task-checkbox"));
			expect(m.host.messages.at(-1)).toBe('Reopened "Gym" for Yesterday.');
			expect(heading(m)).toBe("Wed, Sep 30 · Missed");
		});

		it("#221: completing the current day moves on with the task, also when it was opened from the calendar", async () => {
			const { m } = await gym();
			await openDay(m, "Oct 1");
			await click(q(pane(m), ".cp-details-top .cp-task-checkbox"));
			expect([heading(m), note(m)]).toEqual(["Fri, Oct 2 · Tomorrow", null]);
		});

		it("#221: unticking the last day of a repeat that reached its end reopens that day, with Undo, and keeps the end", async () => {
			const end = { kind: "date", date: "2026-10-01" } as const;
			const { m, id } = await gym((h, id) => h.app.recurrence.setRepeat(id, rule(), undefined, end));
			await openDay(m, "Oct 1");
			await click(q(pane(m), ".cp-details-top .cp-task-checkbox"));
			expect([heading(m), back(m), box(m)]).toEqual(["Thu, Oct 1 · Done", null, ['Reopen "Gym"', true, false]]);
			await click(q(pane(m), ".cp-details-top .cp-task-checkbox"));
			expect(m.h.app.store.state.occurrenceRecords.has(`${id}:2026-10-01`)).toBe(false);
			expect(m.h.app.store.state.tasks.get(id)).toMatchObject({ status: "open", recurrence: { end } });
			expect(m.host.messages.at(-1)).toBe('Reopened "Gym" for Today.');
			expect(heading(m)).toBe("Thu, Oct 1 · Today");
		});

		it("#221: a done day of a stopped repeat cannot be reopened", async () => {
			const { m, id } = await gym(stopped);
			m.handle.current!.showTasks({ kind: "inbox" }, id, "2026-09-29");
			await settle();
			const checkbox = q<HTMLInputElement>(m.root, ".cp-tasks .cp-details-top .cp-task-checkbox");
			expect([checkbox.getAttribute("aria-label"), checkbox.checked, checkbox.disabled]).toEqual(['Reopen "Gym" for Tue, Sep 29', true, true]);
			expect(dayText(q(m.root, ".cp-tasks"))).toBe("Tue, Sep 29 · Done");
		});

		it("#221: the last done day of a stopped repeat has the task's own checkbox, however it was opened", async () => {
			const { m, id } = await gym(async (h, id) => {
				await h.app.recurrence.complete(id, "2026-10-01");
				await stopped(h, id);
			});
			for (const day of ["2026-10-01", undefined]) {
				m.handle.current!.showTasks({ kind: "inbox" }, id, day);
				await settle();
				const checkbox = q<HTMLInputElement>(m.root, ".cp-tasks .cp-details-top .cp-task-checkbox");
				expect([checkbox.getAttribute("aria-label"), checkbox.checked, checkbox.disabled]).toEqual(['Reopen "Gym"', true, false]);
			}
		});

		it("#221: reopening a repeat whose end is used up says that the end was removed, with Undo", async () => {
			const { m, id } = await gym(async (h, id) => {
				await h.app.recurrence.setRepeat(id, rule(), undefined, { kind: "date", date: "2026-10-01" });
				await h.app.recurrence.skip(id);
			});
			m.handle.current!.showTasks({ kind: "inbox" }, id);
			await settle();
			await click(q(m.root, ".cp-tasks .cp-details-top .cp-task-checkbox"));
			expect(m.host.messages.at(-1)).toBe('"Gym" repeats again. Its end was removed.');
			await m.host.undoButtons.at(-1)!();
			expect(m.h.app.store.state.tasks.get(id)).toMatchObject({ status: "completed", recurrence: { end: { kind: "date", date: "2026-10-01" } } });
		});

		it("#221: moving a repeat timed in another zone names the day shown here", async () => {
			const m = await mountApp();
			const { task } = await m.h.app.tasks.create({ title: "Call", scheduled: { kind: "datetime", local: "2026-10-01T20:00", tz: "America/Los_Angeles" }, repeat: { rule: rule() } });
			recordChoices(m.host).answer.value = "later";
			await updateTask(m.host, task, { scheduled: { kind: "datetime", local: "2026-10-05T20:00", tz: "America/Los_Angeles" } });
			expect(m.host.messages.at(-1)).toBe('"Call" now repeats from Tue, Oct 6.');
		});

		it("#13: a moved date is named by the day it was moved to, and its checkbox completes the date it was moved from", async () => {
			const m = await mountApp();
			const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-09-18" }, repeat: { rule: rule({ freq: "weekly" }) } });
			await storeOverride(m.h, movedDate("2026-09-18", "2026-09-21", task.id));
			await storeOverride(m.h, movedDate("2026-09-25", "2026-10-01", task.id));
			m.handle.current!.showTasks({ kind: "inbox" }, task.id, "2026-09-18");
			await settle();
			const shown = q(m.root, ".cp-tasks .cp-details");
			expect(dayText(shown)).toBe("Mon, Sep 21 · Missed · Moved from Fri, Sep 18");
			expect(dayButtons(shown).map((b) => b.textContent)).toEqual(["Back to Today"]);
			await click(q(shown, ".cp-details-top .cp-task-checkbox"));
			expect(m.host.messages.at(-1)).toBe('Completed "Gym" for Mon, Sep 21.');
			expect([...m.h.app.store.state.occurrenceRecords.keys()]).toEqual([`${task.id}:2026-09-18`]);
		});

		it("#13: a yearly repeat moved to another day from a later date on is named by that day, not by its first date", async () => {
			const m = await mountApp();
			const { task } = await m.h.app.tasks.create({ title: "Renew", scheduled: { kind: "date", date: "2025-09-28" }, repeat: { rule: rule({ freq: "yearly" }) } });
			await m.h.app.tasks.update(task.id, { scheduled: { kind: "date", date: "2026-10-02" }, occurrence: { date: "2026-09-28", scope: "later" } });
			m.handle.current!.showTasks({ kind: "inbox" }, task.id);
			await settle();
			await click(q(m.root, ".cp-tasks .cp-details .cp-due-chip"));
			expect(propValue(q(m.root, ".cp-tasks"), "repeat")).toBe("Yearly · Oct 2");
			await setRepeat(m.host, m.h.app.store.state.tasks.get(task.id)!, { rule: rule({ freq: "yearly", interval: 2 }), end: { kind: "never" } }, "2026-10-02");
			expect(m.host.messages.at(-1)).toBe('"Renew" repeats every 2 years on Oct 2.');
		});

		it("#13: a repeat stopped before the day its date was moved to still names that day", async () => {
			const m = await mountApp();
			const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: rule({ freq: "weekly" }) } });
			await storeOverride(m.h, movedDate("2026-10-01", "2026-10-05", task.id));
			m.handle.current!.showTasks({ kind: "inbox" }, task.id);
			await settle();
			const named = () => dayText(q(m.root, ".cp-tasks"));
			expect(named()).toBe("Mon, Oct 5 · Moved from Thu, Oct 1");
			await m.h.app.recurrence.stop(task.id);
			await settle();
			expect(named()).toBe("Mon, Oct 5 · Not due · Moved from Thu, Oct 1");
		});

		describe("moving the day shown", () => {
			// Gym repeats every Monday and Friday at 18:00 from Monday 2026-09-28, which is done: Friday Oct 2 is current.
			async function monFri(day: string | null, setUp: (h: AppMount["h"], id: string) => Promise<unknown> = async () => undefined, time: string | null = "18:00") {
				const m = await mountApp();
				const scheduled = time === null ? { kind: "date" as const, date: "2026-09-28" } : at("2026-09-28", time);
				const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled, repeat: { rule: rule({ freq: "weekly", weekdays: ["MO", "FR"] }) } });
				await m.h.app.recurrence.complete(task.id, "2026-09-28");
				await setUp(m.h, task.id);
				const show = async (d: string | null) => {
					m.handle.current!.showTasks({ kind: "inbox" }, task.id, d ?? undefined);
					await settle();
				};
				await show(day);
				const d = () => q(m.root, ".cp-tasks .cp-details");
				const buttons = () => dayButtons(d());
				return {
					m,
					id: task.id,
					show,
					d,
					line: () => dayText(d()),
					names: () => buttons().map((b) => b.textContent),
					button: (text: string) => buttons().find((b) => b.textContent === text),
					editor: () => d().querySelector<HTMLElement>(".cp-day .cp-date-editor"),
					moves: () => [...m.h.app.queryContext().movesOf(task.id)],
					...recordChoices(m.host),
				};
			}
			const moved = (date: string, to: DateSpec) => (h: AppMount["h"], id: string) => storeOverride(h, movedDate(date, to, id));
			const both = (...steps: ((h: AppMount["h"], id: string) => Promise<unknown>)[]) => async (h: AppMount["h"], id: string) => {
				for (const step of steps) await step(h, id);
			};
			const done = (date: string) => (h: AppMount["h"], id: string) => h.app.recurrence.complete(id, date);

			it.each<{ name: string; day: string | null; setUp?: (h: AppMount["h"], id: string) => Promise<unknown>; now?: string; line: string; buttons: string[] }>([
				{ name: "the current date", day: null, line: "Fri, Oct 2 18:00 · Tomorrow", buttons: ["Move…"] },
				{ name: "a coming date", day: "2026-10-05", line: "Mon, Oct 5 18:00 · Coming up", buttons: ["Back to Fri, Oct 2", "Move…"] },
				{ name: "the current date, moved", day: null, setUp: moved("2026-10-02", at("2026-10-03", "18:00")), line: "Sat, Oct 3 18:00 · Moved from Fri, Oct 2", buttons: ["Move…", "Move back"] },
				{ name: "the current date, moved to another time too", day: null, setUp: moved("2026-10-02", at("2026-10-03", "09:00")), line: "Sat, Oct 3 09:00 · Moved from Fri, Oct 2 18:00", buttons: ["Move…", "Move back"] },
				{ name: "a coming date, moved", day: "2026-10-05", setUp: moved("2026-10-05", at("2026-10-06", "18:00")), line: "Tue, Oct 6 18:00 · Moved from Mon, Oct 5", buttons: ["Back to Fri, Oct 2", "Move…", "Move back"] },
				{ name: "a done date", day: "2026-09-28", line: "Mon, Sep 28 18:00 · Done", buttons: ["Back to Fri, Oct 2"] },
				{
					name: "a done date that had been moved",
					day: "2026-10-02",
					setUp: both(moved("2026-10-02", at("2026-10-01", "18:00")), done("2026-10-02")),
					line: "Thu, Oct 1 18:00 · Done · Moved from Fri, Oct 2",
					buttons: ["Back to Mon, Oct 5"],
				},
				{ name: "a missed date that had been moved", day: "2026-10-02", setUp: moved("2026-10-02", at("2026-10-03", "18:00")), now: "2026-10-05T10:00:00.000Z", line: "Sat, Oct 3 18:00 · Missed · Moved from Fri, Oct 2", buttons: ["Back to Today"] },
				{ name: "a repeat that was stopped", day: null, setUp: (h, id) => h.app.recurrence.stop(id), line: "Mon, Sep 28 18:00 · Done", buttons: [] },
			])("#13: $name says what it is and offers its actions", async (c) => {
				const t = await monFri(null, c.setUp);
				if (c.now !== undefined) t.m.h.clock.set(c.now);
				await t.m.rerender();
				await t.show(c.day);
				expect({ line: t.line(), buttons: t.names() }).toEqual({ line: c.line, buttons: c.buttons });
				// A second line only for a moved date.
				expect(t.d().querySelectorAll(".cp-day-line")).toHaveLength(c.line.includes("Moved from") ? 2 : 1);
			});

			const moveButton = (t: Awaited<ReturnType<typeof monFri>>) => q<HTMLButtonElement>(t.editor()!, ".cp-pop-ok");

			it("#247: Move… opens the date popover on the date and time, and everything but Move drops the entry and gives the focus back", async () => {
				const t = await monFri(null);
				const { state } = t.m.h.app.store;
				for (const [name, close] of [
					["Escape", () => pressKey(dateLine(t.editor()!), "Escape")],
					["Cancel", () => click(qa(t.editor()!, ".cp-pop-foot button")[0])],
					["the button again", () => click(t.button("Move…"))],
					["a press outside", async () => {
						q(t.d(), ".cp-details-title").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
						(document.activeElement as HTMLElement).blur();
						await settle();
					}],
					["#4: a press on the text of the line", () => pressPlain(q(t.d(), ".cp-day-line strong"))],
				] as const) {
					expect(t.button("Move…")!.getAttribute("aria-expanded")).toBe("false");
					await click(t.button("Move…"));
					expect(t.button("Move…")!.getAttribute("aria-expanded")).toBe("true");
					const editor = t.editor()!;
					expect([q(editor, ".cp-date-title").textContent, dateLine(editor).value, timeLine(editor).value]).toEqual(["Move Fri, Oct 2", "Fri, Oct 2, 2026", "18:00"]);
					expect(qa(editor, ".cp-pop-foot button").map((b) => b.textContent)).toEqual(["Cancel", "Move"]);
					expect((document.activeElement as HTMLElement).dataset.date).toBe("2026-10-02");
					await typeInto(dateLine(editor), "Oct 3");
					const e = await close();
					// Obsidian must not see the Escape: it would leave the view.
					if (e instanceof KeyboardEvent) expect(e.defaultPrevented).toBe(true);
					expect(t.editor(), name).toBeNull();
					expect(document.activeElement, name).toBe(t.button("Move…"));
				}
				expect([t.asked, t.m.host.messages, t.m.h.app.store.state === state]).toEqual([[], [], true]);
			});

			it("#4: another section closes the Move popover and drops its entry", async () => {
				const sizes = fakeResizeObserver();
				const t = await monFri(null);
				fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
				await click(t.button("Move…"));
				await typeInto(dateLine(t.editor()!), "Oct 3");
				const pop = q(t.d(), ".cp-line-pop");
				t.m.handle.current!.showSection("focus");
				await settle();
				sizes.resize(pop);
				await settle();
				t.m.handle.current!.showSection("tasks");
				await settle();
				expect([t.editor(), t.asked, t.moves()]).toEqual([null, [], []]);
			});

			it("#247: a quick pick only fills the Move popover; Tonight brings the evening time", async () => {
				const t = await monFri("2026-10-05");
				await click(t.button("Move…"));
				for (const [name, date, time] of [["Today", "Thu, Oct 1, 2026", "18:00"], ["Next week", "Thu, Oct 8, 2026", "18:00"], ["Tonight", "Thu, Oct 1, 2026", "20:00"]] as const) {
					await click(quickPick(t.editor()!, name));
					expect([dateLine(t.editor()!).value, timeLine(t.editor()!).value], name).toEqual([date, time]);
				}
				expect([t.asked, t.moves()]).toEqual([[], []]);
			});

			it("#247: an all-day date is moved to a day, not to a time, and an unfinished entry cannot be moved", async () => {
				const t = await monFri(null, undefined, null);
				await click(t.button("Move…"));
				expect(t.editor()!.querySelector(".cp-date-time")).toBeNull();
				expect(qa(t.editor()!, ".cp-quick-btn").map((b) => b.textContent)).toEqual(["Today", "Tomorrow", "Next week"]);
				for (const [typed, isWrong] of [["", false], ["Oct 3 6pm", true], ["6pm", true], ["soon", true]] as const) {
					await typeInto(dateLine(t.editor()!), typed);
					await pressKey(dateLine(t.editor()!), "Enter");
					expect([moveButton(t).disabled, dateLine(t.editor()!).getAttribute("aria-invalid")], typed).toEqual([true, String(isWrong)]);
				}
				expect([t.asked, t.m.host.messages]).toEqual([[], []]);
			});

			it("#247: a date with a time needs one to be moved, so its time has no ×", async () => {
				const t = await monFri(null);
				await click(t.button("Move…"));
				expect(t.editor()!.querySelector('[aria-label="Clear time"]')).toBeNull();
				await typeInto(timeLine(t.editor()!), "");
				expect(moveButton(t).disabled).toBe(true);
				await typeInto(timeLine(t.editor()!), "7pm");
				expect(moveButton(t).disabled).toBe(false);
			});

			it("#13: another day or another task closes the editor, and it stays closed on the way back", async () => {
				const t = await monFri(null);
				const other = await t.m.h.app.tasks.create({ title: "Call the bank" });
				for (const go of [() => t.show("2026-10-05"), async () => {
					t.m.handle.current!.showTasks({ kind: "inbox" }, other.task.id);
					await settle();
				}]) {
					await click(t.button("Move…"));
					expect(t.editor()).not.toBeNull();
					await go();
					expect(t.editor()).toBeNull();
					await t.show(null);
					expect(t.editor()).toBeNull();
				}
			});

			const submit = async (t: Awaited<ReturnType<typeof monFri>>, date: string) => {
				await click(t.button("Move…"));
				await typeInto(dateLine(t.editor()!), date);
				await click(moveButton(t));
			};

			it("#13: a coming date moves and moves back; the pane keeps showing it and the focus stays on Move…", async () => {
				const t = await monFri("2026-10-05");
				await submit(t, "2026-10-07");
				expect([t.line(), t.names(), t.editor()]).toEqual(["Wed, Oct 7 18:00 · Moved from Mon, Oct 5", ["Back to Fri, Oct 2", "Move…", "Move back"], null]);
				expect(document.activeElement).toBe(t.button("Move…"));
				await click(t.button("Move back"));
				expect([t.line(), t.moves()]).toEqual(["Mon, Oct 5 18:00 · Coming up", []]);
				expect(document.activeElement).toBe(t.button("Move…"));
				expect(t.asked).toEqual([]);
				expect(t.m.host.messages).toEqual(['Moved "Gym" to Wed, Oct 7 at 18:00.', 'Moved "Gym" back to Mon, Oct 5.']);
				// Undo of the way back, then of the move.
				await t.m.host.undoButtons.at(-1)!();
				await settle();
				expect(t.line()).toBe("Wed, Oct 7 18:00 · Moved from Mon, Oct 5");
			});

			it("#13: a refused or cancelled move leaves the editor open with what was entered", async () => {
				const t = await monFri(null);
				// Who has the focus when the question opens gets it back when it closes.
				let asker: Element | null = null;
				t.answer.value = () => {
					asker = document.activeElement;
					return null;
				};
				await submit(t, "2026-10-03");
				expect([t.asked.length, asker]).toEqual([1, t.button("Move…")]);
				expect(dateLine(t.editor()!).value).toBe(fullDate("2026-10-03"));
				expect(t.editor()!.contains(document.activeElement)).toBe(true);
				await t.show("2026-10-05");
				await submit(t, "2026-10-09");
				expect(t.m.host.messages).toEqual(["Not possible: the next one is on Oct 9."]);
				expect(dateLine(t.editor()!).value).toBe(fullDate("2026-10-09"));
			});

			it("#13: after all later dates moved the pane shows the current date", async () => {
				const t = await monFri(null);
				t.answer.value = "later";
				await submit(t, "2026-10-03");
				expect([t.line(), t.names()]).toEqual(["Sat, Oct 3 18:00", ["Move…"]]);
				expect(document.activeElement).toBe(t.button("Move…"));
			});

			it("#13: Move back says why when the way is blocked, and changes nothing", async () => {
				const t = await monFri("2026-10-05", moved("2026-10-05", at("2026-10-08", "18:00")));
				const { state } = t.m.h.app.store;
				// The date was done elsewhere a moment ago: the write refuses what the pane still offers.
				t.m.h.app.tasks.update = () => Promise.reject(new Error("A completed day cannot be moved."));
				await click(t.button("Move back"));
				expect(t.m.host.messages).toEqual(["A completed day cannot be moved."]);
				expect(t.m.h.app.store.state).toBe(state);
				expect(t.button("Move back")).toBeDefined();
			});

			describe("the Scheduled field", () => {
				const fields = (t: Awaited<ReturnType<typeof monFri>>) => openProp(t.d(), "scheduled");
				const isOpen = (t: Awaited<ReturnType<typeof monFri>>) => propButton(t.d(), "scheduled").getAttribute("aria-expanded") === "true";
				const date = (t: Awaited<ReturnType<typeof monFri>>) => dateLine(t.d());
				const time = (t: Awaited<ReturnType<typeof monFri>>) => timeLine(t.d());

				it.each<{ name: string; finish: (t: Awaited<ReturnType<typeof monFri>>) => Promise<unknown>; focus: (t: Awaited<ReturnType<typeof monFri>>) => Element }>([
					{ name: "Enter", finish: (t) => pressKey(time(t), "Enter"), focus: (t) => propButton(t.d(), "scheduled") },
					{ name: "OK", finish: (t) => click(q(t.d(), ".cp-pop-foot .cp-pop-ok")), focus: (t) => propButton(t.d(), "scheduled") },
					{ name: "leaving the popover", finish: (t) => (q(t.d(), ".cp-due-chip").focus(), settle()), focus: (t) => q(t.d(), ".cp-due-chip") },
				])("#13: asks only when the entry is finished with $name, once, with the popover closed; Cancel keeps the stored date and the focus", async ({ finish, focus }) => {
					const t = await monFri(null);
					// Who has the focus when the question opens gets it back when it closes.
					let asker: Element | null = null;
					t.answer.value = () => {
						asker = document.activeElement;
						return null;
					};
					await fields(t);
					date(t).focus();
					for (const part of ["Oct", "Oct 1", "Oct 3"]) await typeInto(date(t), part);
					time(t).focus();
					for (const part of ["1", "19", "19:3", "19:30"]) await typeInto(time(t), part);
					expect(t.asked).toEqual([]);
					await finish(t);
					expect(t.asked.map((a) => a.title)).toEqual(['Move "Gym" to Sat, Oct 3 at 19:30?']);
					expect(asker).toBe(focus(t));
					expect([isOpen(t), propValue(t.d(), "scheduled")]).toEqual([false, "Tomorrow, 18:00"]);
					expect(document.activeElement).toBe(focus(t));
				});

				it("#247: a quick pick asks at once, and a day of the month only with OK", async () => {
					const t = await monFri(null);
					await fields(t);
					await click(popDay(t.d(), "2026-10-03"));
					expect(t.asked).toEqual([]);
					await click(quickPick(t.d(), "Today"));
					expect(t.asked.map((a) => a.title)).toEqual(['Move "Gym" to Thu, Oct 1 at 18:00?']);
				});

				it.each<{ name: string; meanwhile: (t: Awaited<ReturnType<typeof monFri>>) => unknown; says: string }>([
					{ name: "done", meanwhile: (t) => t.m.h.app.recurrence.complete(t.id, "2026-10-02"), says: "A completed day cannot be moved." },
					{ name: "missed", meanwhile: (t) => (t.m.h.clock.set("2026-10-05T10:00:00.000Z"), t.m.rerender()), says: "A missed day cannot be moved." },
				])("#13: an entry whose date is $name meanwhile moves no other date, and says why", async ({ meanwhile, says }) => {
					const t = await monFri(null);
					await fields(t);
					await typeInto(date(t), "2026-10-03");
					await meanwhile(t);
					const { state } = t.m.h.app.store;
					await settle();
					expect(t.asked).toEqual([]);
					expect(t.m.host.messages).toEqual([says]);
					expect(t.m.h.app.store.state).toBe(state);
					// The popover goes on with the date that is current now.
					expect(date(t).value).toBe(fullDate("2026-10-05"));
					await pressKey(date(t), "Enter");
					expect([t.asked, t.m.host.messages]).toEqual([[], [says]]);
				});

				it.each<{ name: string; focused: (t: Awaited<ReturnType<typeof monFri>>) => HTMLElement }>([
					{ name: "#13: Escape", focused: date },
					{ name: "#247: Escape with the focus on the popover itself", focused: (t) => q(t.d(), ".cp-line-pop") },
				])("$name drops the entry and closes, and nothing is asked", async ({ focused }) => {
					const t = await monFri(null);
					await fields(t);
					await typeInto(date(t), "2026-10-03");
					focused(t).focus();
					// Obsidian must not see it.
					expect((await pressKey(focused(t), "Escape")).defaultPrevented).toBe(true);
					expect([isOpen(t), t.asked, propValue(t.d(), "scheduled")]).toEqual([false, [], "Tomorrow, 18:00"]);
				});

				it("#13: another window taking the focus does not finish the entry", async () => {
					const t = await monFri(null);
					await fields(t);
					date(t).focus();
					await typeInto(date(t), "2026-10-03");
					date(t).dispatchEvent(new FocusEvent("blur"));
					await settle();
					expect([t.asked, isOpen(t), date(t).value]).toEqual([[], true, "2026-10-03"]);
				});
			});
		});

		it("#221: a second click on Unlink never reaches the note of the day the pane falls back to", async () => {
			const { m, id } = await gym(async (h, id) => {
				await h.app.tasks.linkNote(id, "Wed.md", "2026-10-03");
				await thursdays(h, id);
			});
			await openDay(m, "Oct 3");
			const unlink = () => [...pane(m).querySelectorAll("button")].find((b) => b.textContent === "Unlink")!;
			const first = unlink();
			first.focus();
			await click(first);
			expect([heading(m), note(m)]).toEqual(["Thu, Oct 1 · Today", "Today"]);
			expect(document.activeElement).toBe(q(pane(m), ".cp-due-chip"));
			// The same button again (Enter), and the second click of a double click on the new one in its place.
			first.click();
			unlink().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
			await settle();
			expect(m.h.app.store.state.occurrenceOverrides.has(`${id}:2026-10-01`)).toBe(true);
		});

		it("#221: a repeat timed in another zone names one day everywhere: the day shown here", async () => {
			// 20:00 in Los Angeles on Sep 29 is Sep 30 in Berlin.
			const m = await mountApp();
			const { task } = await m.h.app.tasks.create({ title: "Call", scheduled: { kind: "datetime", local: "2026-09-29T20:00", tz: "America/Los_Angeles" }, repeat: { rule: rule() } });
			await m.h.app.recurrence.complete(task.id, "2026-09-29");
			await m.h.app.tasks.linkNote(task.id, "Tue.md", "2026-09-29");
			m.handle.current!.showTasks({ kind: "inbox" }, task.id, "2026-09-29");
			await settle();
			const tasks = q(m.root, ".cp-tasks");
			expect(dayText(tasks)).toBe("Wed, Sep 30 05:00 · Done");
			const toggle = q(tasks, ".cp-completed-toggle");
			if (toggle.getAttribute("aria-expanded") !== "true") await click(toggle);
			const row = q(tasks, '.cp-task-row[data-occurrence="2026-09-29"]');
			expect(q(row, ".cp-occurrence-date").textContent).toBe(" · Yesterday");
			expect(q(row, ".cp-meta-note button").getAttribute("aria-label")).toBe("Open note of Wed, Sep 30");
			await click(q(tasks, ".cp-details-top .cp-task-checkbox"));
			expect(m.host.messages.at(-1)).toBe('Reopened "Call" for Yesterday.');
			expect(m.h.app.store.state.occurrenceRecords.size).toBe(0);
		});

		it("#221: a relink that cannot be saved says why", async () => {
			const { m } = await gym((h) => {
				h.notes.files.delete("Wed.md");
				h.notes.files.set("Moved/Wed.md", "");
				return Promise.resolve();
			});
			await openDay(m, "Sep 30");
			const relink = [...pane(m).querySelectorAll("button")].find((b) => b.textContent === "Relink to Moved/Wed.md");
			m.h.app.tasks.linkNote = () => Promise.reject(new Error("read-only"));
			await click(relink);
			expect(m.host.messages.at(-1)).toContain("read-only");
		});

		it("#221: Back to the current day shows it, and focus stays in the pane", async () => {
			const { m } = await gym();
			await openDay(m, "Sep 30");
			await click(back(m));
			expect([heading(m), back(m)]).toEqual(["Thu, Oct 1 · Today", null]);
			expect(document.activeElement).toBe(q(pane(m), ".cp-due-chip"));
		});

		it("#221: a note is linked to and unlinked from the day shown, no other", async () => {
			const { m, id } = await gym();
			m.host.pickNote = () => Promise.resolve("Tue.md");
			await openDay(m, "Oct 2");
			await click(q(pane(m), ".cp-description button"));
			expect(m.h.app.store.state.occurrenceOverrides.get(`${id}:2026-10-02`)?.note?.path).toBe("Tue.md");
			expect([heading(m), note(m)]).toEqual(["Fri, Oct 2 · Coming up", "Tue"]);
			await click([...pane(m).querySelectorAll("button")].find((b) => b.textContent === "Unlink"));
			expect([...m.h.app.store.state.occurrenceOverrides.keys()].sort()).toEqual(["2026-09-29", "2026-09-30", "2026-10-01"].map((d) => `${id}:${d}`));
		});

		it("#221: Also linked from opens the linked task on the day that links the note", async () => {
			const { m } = await gym(async (h) => {
				const { task } = await h.app.tasks.create({ title: "Swim", scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: rule() } });
				await h.app.tasks.linkNote(task.id, "Wed.md", "2026-10-02");
			});
			await openDay(m, "Sep 30");
			await click(q(pane(m), ".cp-also-linked button"));
			expect(q<HTMLTextAreaElement>(pane(m), ".cp-details-title").value).toBe("Swim");
			expect([heading(m), note(m)]).toEqual(["Fri, Oct 2 · Coming up", "Wed"]);
		});

		it("#221: selecting another task, or the task itself, drops the day", async () => {
			const { m, id } = await gym();
			await openDay(m, "Sep 30");
			await click(entries(cal(m.root), "Dentist")[0]);
			expect(heading(m)).toBeNull();
			expect(pane(m).textContent).toContain("Create description note");
			await openDay(m, "Oct 1");
			expect(heading(m)).toBe("Thu, Oct 1 · Today");
			m.handle.current!.showTasks({ kind: "inbox" }, id, "2026-09-29");
			await settle();
			expect(dayText(q(m.root, ".cp-tasks"))).toBe("Tue, Sep 29 · Done");
			m.handle.current!.showTasks({ kind: "inbox" }, id);
			await settle();
			expect(dayText(q(m.root, ".cp-tasks"))).toBe("Thu, Oct 1 · Today");
		});

		describe("when the day shown goes away", () => {
			it.each([
				{ name: "the rule no longer gives a day without a note", open: "Oct 2", go: thursdays, heading: "Thu, Oct 1 · Today" },
				{ name: "the task stops repeating", open: "Oct 2", go: stopped, heading: "Thu, Oct 1 · Not due" },
				{ name: "the note is unlinked from a day kept for it", open: "Sep 30", extra: never, go: (h: AppMount["h"], id: string) => h.app.tasks.unlinkNote(id, "2026-09-30"), heading: null },
			])("#221: $name: the pane falls back to the current day", async ({ open, extra, go, heading: expected }) => {
				const { m, id } = await gym(extra);
				await openDay(m, open);
				expect(back(m)).not.toBeNull();
				await go(m.h, id);
				await settle();
				expect([heading(m), back(m)]).toEqual([expected, null]);
				expect(q<HTMLTextAreaElement>(pane(m), ".cp-details-title").value).toBe("Gym");
				// The day comes back with Undo, and so does what the user was looking at.
				await m.h.app.store.undo();
				await settle();
				expect(back(m)).not.toBeNull();
			});

			it("#221: a deleted task says so instead of showing a day", async () => {
				const { m, id } = await gym();
				await openDay(m, "Sep 30");
				await m.h.app.tasks.delete(id);
				await settle();
				expect(pane(m).textContent).toContain("This task is no longer available");
			});
		});

		it.each([
			{ name: "the current day moves on with the task", open: "Oct 1", heading: "Fri, Oct 2 · Today" },
			{ name: "a coming day becomes the current one", open: "Oct 2", heading: "Fri, Oct 2 · Today" },
			{ name: "a missed day stays", open: "Sep 30", heading: "Wed, Sep 30 · Missed" },
		])("#221: past midnight with the pane open, $name", async ({ open, heading: expected }) => {
			const { m } = await gym();
			await openDay(m, open);
			m.h.clock.set("2026-10-02T08:00:00.000Z");
			await m.rerender();
			expect(heading(m)).toBe(expected);
		});

		it.each(["Tasks", "Calendar", "Matrix", "Search"])("#341: a chosen day that became the current one while %s was hidden is followed there from then on", async (page) => {
			const { m } = await gym(async (h, id) => {
				h.notes.files.set("Fri.md", "");
				await h.app.tasks.linkNote(id, "Fri.md", "2026-10-02");
				await h.app.tasks.linkNote([...h.app.store.state.tasks.values()].find((t) => t.title === "Dentist")!.id, "Fri.md");
			});
			const show = (name: string) => click(q(m.root, `.cp-mode-bar [aria-label="${name}"]`));
			const section = () => q(m.root, ".cp-section:not([hidden])");
			const days = () => [dayText(q(section(), ".cp-details")), dayButtons(section()).filter((b) => b.textContent.startsWith("Back to")).length];
			await show(page);
			if (page === "Search") await typeInto(q<HTMLInputElement>(section(), 'input[type="search"]'), "Dentist");
			// The one way to a chosen day that every page has: the note of Friday's Gym is the dentist's too.
			await click(qa(section(), ".cp-cal-entry, .cp-task-row").find((e) => e.textContent.includes("Dentist")));
			await click(q(section(), ".cp-also-linked button"));
			expect(days()).toEqual(["Fri, Oct 2 · Coming up", 1]);
			await show("Habits");
			m.h.clock.set("2026-10-02T08:00:00.000Z");
			await m.rerender();
			await flushEffects();
			m.h.clock.set("2026-10-03T08:00:00.000Z");
			await show(page);
			expect(days()).toEqual(["Sat, Oct 3 · Today", 0]);
		});

		it("#221: a chosen day that became the current one is followed from then on, past a second midnight too", async () => {
			const { m } = await gym();
			await openDay(m, "Oct 2");
			for (const [now, expected] of [["2026-10-02T08:00:00.000Z", "Fri, Oct 2 · Today"], ["2026-10-03T08:00:00.000Z", "Sat, Oct 3 · Today"]] as const) {
				m.h.clock.set(now);
				await m.rerender();
				expect([heading(m), back(m)]).toEqual([expected, null]);
			}
		});
	});
});
