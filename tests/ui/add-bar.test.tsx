// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { DURATION_RANGE_MESSAGE } from "../../src/domain/tasks";
import { focusables } from "../../src/ui/popoverKeys";
import { chipLabel } from "../../src/ui/quickadd/chipLabels";
import { click, datePop, dateTool, formTasks, morePop, moreTool, mountApp, mountQuickForm, pickerRow, popDay, pressFocused, pressKey, pressPlain, q, qa, settle, titleInput, typeInto } from "./app-helpers";

// The add bar (highlighting, manual pills, tools), the date popover and the more menu.
// Real services and parser, a fake host. The harness clock is 2026-10-01T10:00Z (Thursday),
// zone Europe/Berlin, so October 2026 starts on a Thursday.

const byText = (scope: ParentNode, sel: string, text: string) =>
	[...scope.querySelectorAll<HTMLElement>(sel)].find((e) => e.textContent?.trim().startsWith(text)) ?? null;

describe("add bar tools", () => {
	it("renders the Date and more tools as icon buttons with ARIA labels and the Lucide icons", async () => {
		const m = await mountQuickForm();
		expect(dateTool(m.root).querySelector('[data-icon="calendar"]')).not.toBeNull();
		expect(moreTool(m.root).querySelector('[data-icon="chevron-down"]')).not.toBeNull();
		expect(m.root.querySelector('.cp-qa-bar [data-icon="plus"]')).not.toBeNull();
		expect(dateTool(m.root).getAttribute("aria-expanded")).toBe("false");
		expect(dateTool(m.root).classList.contains("is-on")).toBe(false);
	});

	it("#247: the bar and its chips sit in one card, and there is no empty lower part without chips", async () => {
		const m = await mountQuickForm();
		const card = q(m.root, ".cp-qa-card");
		expect(card.contains(q(m.root, ".cp-qa-bar"))).toBe(true);
		expect(m.root.querySelector(".cp-qa-chips")).toBeNull();
		await typeInto(titleInput(m.root), "Call mom tomorrow");
		expect(card.contains(q(m.root, ".cp-qa-chips"))).toBe(true);
		await click(q(m.root, ".cp-qa-chip-remove"));
		expect(m.root.querySelector(".cp-qa-chips")).toBeNull();
		await click(dateTool(m.root));
		await click(popDay(m.root, "2026-10-05"));
		expect(card.contains(q(m.root, ".cp-qa-chips"))).toBe(true);
	});

	it("#247: neither the modal editor nor the inline add bar carries the unused is-compact class", async () => {
		const modal = await mountQuickForm();
		expect(q(modal.root, ".cp-qa").classList.contains("is-compact")).toBe(false);
		const app = await mountApp();
		expect(q(app.root, ".cp-qa").classList.contains("is-compact")).toBe(false);
	});

	it("opens and closes the date popover from its tool and marks the tool .is-on", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		expect(datePop(m.root)).not.toBeNull();
		expect(dateTool(m.root).classList.contains("is-on")).toBe(true);
		expect(dateTool(m.root).getAttribute("aria-expanded")).toBe("true");
		await click(dateTool(m.root));
		expect(datePop(m.root)).toBeNull();
		expect(dateTool(m.root).classList.contains("is-on")).toBe(false);
	});

	it("opening the more menu closes the date popover (one popover at a time)", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(moreTool(m.root));
		expect(datePop(m.root)).toBeNull();
		expect(morePop(m.root)).not.toBeNull();
		expect(moreTool(m.root).classList.contains("is-on")).toBe(true);
	});

	it("renders popovers inside the plugin container, never on the body", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const pop = datePop(m.root)!;
		expect(m.root.contains(pop)).toBe(true);
		expect(pop.parentElement).not.toBe(document.body);
		expect(pop.getAttribute("role")).toBe("dialog");
		expect(pop.hasAttribute("aria-label")).toBe(false);
		expect(document.getElementById(pop.getAttribute("aria-labelledby")!)!.textContent).toBe("Date and duration");
	});

	it("moves focus into the popover on open", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		expect(datePop(m.root)!.contains(document.activeElement)).toBe(true);
		await pressKey(datePop(m.root)!, "Escape");
		await click(moreTool(m.root));
		expect(morePop(m.root)!.contains(document.activeElement)).toBe(true);
	});

	it("closes on an outside press and stays open on a press inside", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		datePop(m.root)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
		await settle();
		expect(datePop(m.root)).not.toBeNull();
		document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
		await settle();
		expect(datePop(m.root)).toBeNull();
	});

	it("removes the outside-press listener on unmount (no leaks)", async () => {
		const spy = vi.spyOn(document, "removeEventListener");
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		m.unmount();
		expect(spy.mock.calls.some(([type]) => type === "mousedown")).toBe(true);
		spy.mockRestore();
	});
});

describe("a press on a part of a popover that takes no focus", () => {
	const openDate = (root: HTMLElement) => click(dateTool(root));
	const openCustom = async (root: HTMLElement) => {
		await openDate(root);
		await click(q(root, '.cp-pop-row[data-row="repeat"]'));
		await click(qa(root, ".cp-repeat-presets .cp-opt").at(-1));
	};
	const openMore = (root: HTMLElement) => click(moreTool(root));
	const openTags = async (root: HTMLElement) => {
		await openMore(root);
		await click(q(root, '.cp-pop-row[data-row="tags"]'));
	};
	it.each<{ name: string; open: (root: HTMLElement) => Promise<void>; part: string; tool: (root: HTMLElement) => HTMLElement }>([
		{ name: "the month name", open: openDate, part: ".cp-cal-title", tool: dateTool },
		{ name: "the gap around the switch", open: openDate, part: ".cp-date-pop-head", tool: dateTool },
		{ name: "the title of the custom repeat", open: openCustom, part: ".cp-repeat-head > span", tool: dateTool },
		{ name: "the heading of the more menu", open: openMore, part: ".cp-pop-label", tool: moreTool },
		{ name: "the text of a submenu", open: openTags, part: ".cp-pop-empty", tool: moreTool },
	])("#4: on $name leaves the keys working: Enter saves nothing, Tab goes to a control, Escape closes and gives the focus back", async (c) => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Pay rent");
		await c.open(m.root);
		const pop = q(m.root, ".cp-pop");
		await pressPlain(q(pop, c.part));
		expect(document.activeElement).toBe(pop);
		await pressFocused("Enter");
		expect([m.saved, pop.isConnected]).toEqual([[], true]);
		await pressFocused("Tab");
		expect([pop.contains(document.activeElement), document.activeElement?.tagName]).toEqual([true, "BUTTON"]);
		await pressPlain(q(pop, c.part));
		await pressFocused("Escape");
		expect([m.root.querySelector(".cp-pop"), document.activeElement, m.closed.n]).toEqual([null, c.tool(m.root), 0]);
	});

	it("#4: Tab goes on from where the press was, and Shift+Tab goes back from there", async () => {
		const m = await mountQuickForm();
		await openCustom(m.root);
		const pop = q(m.root, ".cp-pop");
		const controls = focusables(pop);
		const after = controls.indexOf(q(pop, ".cp-repeat-every button"));
		expect(after).toBeGreaterThan(1);
		for (const [shiftKey, to] of [
			[false, after],
			[true, after - 1],
		] as const) {
			await pressPlain(q(pop, ".cp-repeat-every > span"));
			await pressFocused("Tab", { shiftKey });
			expect(controls.indexOf(document.activeElement as HTMLElement)).toBe(to);
		}
	});

	it("#4: an arrow key goes back to the day that had the focus, and the next one moves on from it", async () => {
		const m = await mountQuickForm();
		await openDate(m.root);
		const pop = q(m.root, ".cp-pop");
		q(pop, '.cp-cal-day[tabindex="0"]').focus();
		const day = document.activeElement!;
		// A second press must not forget it.
		for (const part of [".cp-cal-title", ".cp-date-pop-head"]) await pressPlain(q(pop, part));
		await pressFocused("ArrowRight");
		expect(document.activeElement).toBe(day);
		await pressFocused("ArrowRight");
		expect(document.activeElement).toBe(day.nextElementSibling);
	});

	it.each([
		{ key: "ArrowDown", by: 0 },
		{ key: "ArrowUp", by: -1 },
	])("#4: $key goes to the control beside the press when nothing in the popover had the focus", async ({ key, by }) => {
		const m = await mountQuickForm();
		await openCustom(m.root);
		const pop = q(m.root, ".cp-pop");
		titleInput(m.root).focus();
		await pressPlain(q(pop, ".cp-repeat-every > span"));
		await pressFocused(key);
		const controls = focusables(pop);
		expect(controls.indexOf(document.activeElement as HTMLElement)).toBe(controls.indexOf(q(pop, ".cp-repeat-every button")) + by);
	});

	it.each([
		{ key: "ArrowDown", to: "the first control", at: 0 },
		{ key: "ArrowUp", to: "the last one", at: -1 },
	])("#4: $key goes to $to of the more menu", async ({ key, at }) => {
		const m = await mountQuickForm();
		await openMore(m.root);
		await pressPlain(q(m.root, ".cp-pop-label"));
		await pressFocused(key);
		expect(document.activeElement).toBe(qa(morePop(m.root)!, "button").at(at));
	});
});

describe("a press on a part of the bar that is no control, with a popover open", () => {
	it.each<{ name: string; part: string; tool: (root: HTMLElement) => HTMLElement }>([
		{ name: "the plus icon", part: ".cp-qa-lead", tool: dateTool },
		{ name: "the gap between the controls", part: ".cp-qa-bar", tool: moreTool },
	])("#4: on $name closes it and gives the focus to its button", async ({ part, tool }) => {
		const m = await mountQuickForm();
		await click(tool(m.root));
		await pressPlain(q(m.root, part));
		await settle();
		expect([m.root.querySelector(".cp-pop"), document.activeElement, m.closed.n]).toEqual([null, tool(m.root), 0]);
	});

	it("#4: gives the focus back to the title field when it was there", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		titleInput(m.root).focus();
		await pressPlain(q(m.root, ".cp-qa-lead"));
		await settle();
		expect([datePop(m.root), document.activeElement]).toEqual([null, titleInput(m.root)]);
	});

	it("#4: does so where something around the bar takes the focus, such as the code block of a note", async () => {
		const m = await mountQuickForm();
		m.root.tabIndex = -1;
		await click(dateTool(m.root));
		await pressPlain(q(m.root, ".cp-qa-lead"));
		await settle();
		expect([datePop(m.root), document.activeElement]).toEqual([null, dateTool(m.root)]);
	});

	it("#4: a press in the title field leaves the popover open and the focus in the field", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const title = titleInput(m.root);
		title.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
		title.focus();
		await settle();
		expect([datePop(m.root) !== null, document.activeElement]).toEqual([true, title]);
	});

	it("#4: a press on a field elsewhere closes it and leaves the focus there", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const other = q<HTMLInputElement>(m.root, '.cp-quick-add-fields input[type="date"]');
		other.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
		other.focus();
		await settle();
		expect([datePop(m.root), document.activeElement]).toEqual([null, other]);
	});
});

describe("Escape and Enter", () => {
	it("Escape in the popover closes only the popover, returns focus to the tool and does not reach the form", async () => {
		const m = await mountQuickForm();
		const seen: string[] = [];
		m.root.addEventListener("keydown", (e) => seen.push(e.key));
		await click(dateTool(m.root));
		const evt = await pressKey(datePop(m.root)!, "Escape");
		expect(datePop(m.root)).toBeNull();
		expect(evt.defaultPrevented).toBe(true);
		expect(seen).toEqual([]);
		expect(document.activeElement).toBe(dateTool(m.root));
		expect(m.closed.n).toBe(0);
	});

	it("the escape hook (used by the modal's close()) closes an open popover first, then reports nothing open", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		expect(m.closeOverlay()).toBe(true);
		await settle();
		expect(morePop(m.root)).toBeNull();
		expect(m.closeOverlay()).toBe(false);
	});

	it("Enter in the input saves while no popover is open", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(m.saved).toEqual(["Pay rent"]);
	});

	it("Enter in the input saves even when a popover is open (focus is in the input)", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Pay rent");
		await click(dateTool(m.root));
		await pressKey(titleInput(m.root), "Enter");
		expect(m.saved).toEqual(["Pay rent"]);
	});

	it("Enter inside the popover does not save: a time input commits and stays in the popover", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Pay rent");
		await click(dateTool(m.root));
		await click(popDay(m.root, "2026-10-05"));
		await click(m.root.querySelector('.cp-pop-row[data-row="time"]'));
		const time = m.root.querySelector<HTMLInputElement>('.cp-date-pop input[type="time"]')!;
		time.value = "19:00";
		time.dispatchEvent(new Event("input", { bubbles: true }));
		const evt = await pressKey(time, "Enter");
		expect(evt.defaultPrevented).toBe(true);
		expect(m.saved).toEqual([]);
		expect(datePop(m.root)).not.toBeNull();
	});

	it("Enter on a day button picks it and does not save", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Pay rent");
		await click(dateTool(m.root));
		const target = popDay(m.root, "2026-10-07");
		target.focus();
		await pressKey(target, "Enter");
		expect(m.saved).toEqual([]);
		expect(popDay(m.root, "2026-10-07").classList.contains("is-picked")).toBe(true);
	});
});

describe("date popover", () => {
	it("#247: the date popover opens at its top with focus on the day, and arrow keys still scroll", async () => {
		const m = await mountQuickForm();
		const spy = vi.spyOn(HTMLElement.prototype, "focus");
		const dayCalls = () =>
			spy.mock.calls.flatMap(([opts], i) => {
				const el = spy.mock.contexts[i] as HTMLElement | undefined;
				return el?.classList.contains("cp-cal-day") ? [{ date: el.getAttribute("data-date"), opts }] : [];
			});
		try {
			await click(dateTool(m.root));
			expect(document.activeElement).toBe(popDay(m.root, "2026-10-01"));
			expect(dayCalls()).toContainEqual({ date: "2026-10-01", opts: { preventScroll: true } });
			spy.mockClear();
			await pressKey(popDay(m.root, "2026-10-01"), "ArrowDown");
			expect(document.activeElement).toBe(popDay(m.root, "2026-10-08"));
			expect(dayCalls()).toContainEqual({ date: "2026-10-08", opts: undefined });
		} finally {
			spy.mockRestore();
		}
	});

	it("#247: the Date/Duration switch sits outside the scrolling body and the month reuses .cp-month", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const pop = datePop(m.root)!;
		const seg = q(pop, ".cp-date-pop-head .cp-segmented");
		const body = q(pop, ".cp-pop-body");
		expect(body.contains(seg)).toBe(false);
		expect(body.querySelector(".cp-month .cp-cal")).not.toBeNull();
	});

	it("honors weekStart: Monday, Sunday and Saturday grids", async () => {
		for (const [start, firstDay, initials] of [
			["MO", "2026-09-28", "MTWTFSS"],
			["SU", "2026-09-27", "SMTWTFS"],
			["SA", "2026-09-26", "SSMTWTF"],
		] as const) {
			const m = await mountQuickForm({ weekStart: start });
			await click(dateTool(m.root));
			const days = [...m.root.querySelectorAll<HTMLElement>(".cp-cal-day")];
			expect(days[0]!.getAttribute("data-date")).toBe(firstDay);
			expect(days.length % 7).toBe(0);
			expect([...m.root.querySelectorAll(".cp-cal-wd")].map((e) => e.textContent).join("")).toBe(initials);
			m.unmount();
		}
	});

	it("shows the month title and marks today, muted out-of-month days and the picked day", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		expect(m.root.querySelector(".cp-cal-title")!.textContent).toBe("October 2026");
		expect(popDay(m.root, "2026-10-01").classList.contains("is-today")).toBe(true);
		expect(popDay(m.root, "2026-09-30").classList.contains("is-muted")).toBe(true);
		expect(popDay(m.root, "2026-10-14").classList.contains("is-muted")).toBe(false);
		await click(popDay(m.root, "2026-10-14"));
		expect(popDay(m.root, "2026-10-14").classList.contains("is-picked")).toBe(true);
		expect(popDay(m.root, "2026-10-14").getAttribute("aria-pressed")).toBe("true");
	});

	it("has Previous month and Next month buttons", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(m.root.querySelector('.cp-date-pop [aria-label="Next month"]'));
		expect(m.root.querySelector(".cp-cal-title")!.textContent).toBe("November 2026");
		await click(m.root.querySelector('.cp-date-pop [aria-label="Previous month"]'));
		await click(m.root.querySelector('.cp-date-pop [aria-label="Previous month"]'));
		expect(m.root.querySelector(".cp-cal-title")!.textContent).toBe("September 2026");
	});

	it("quick picks set the date: Today, Tomorrow, Next week and Tonight, with a pill", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const labels = [...m.root.querySelectorAll(".cp-quick button")].map((b) => b.textContent.trim());
		expect(labels).toEqual(["Today", "Tomorrow", "Next week", "Tonight"]);
		expect([...m.root.querySelectorAll(".cp-quick [data-icon]")].map((e) => e.getAttribute("data-icon"))).toEqual([
			"sun",
			"sunrise",
			"calendar-plus",
			"moon",
		]);
		await click(byText(m.root, ".cp-quick button", "Tomorrow"));
		const pill = m.root.querySelector('.cp-qa-manual[data-kind="scheduled"]')!;
		expect(pill.textContent).toContain("Tomorrow");
		expect(popDay(m.root, "2026-10-02").classList.contains("is-picked")).toBe(true);
		await click(byText(m.root, ".cp-quick button", "Next week"));
		expect(popDay(m.root, "2026-10-08").classList.contains("is-picked")).toBe(true);
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.scheduled).toEqual({ kind: "date", date: "2026-10-08" });
	});

	it("Tonight is today at the evening time (default 20:00), like the parser's 'tonight'", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(byText(m.root, ".cp-quick button", "Tonight"));
		expect(m.root.querySelector('.cp-pop-row[data-row="time"] .cp-pop-val')!.textContent).toBe("20:00");
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.scheduled).toEqual({ kind: "datetime", local: "2026-10-01T20:00", tz: "Europe/Berlin" });
	});

	it("Tonight follows the evening time setting, and the typed word gives the same value", async () => {
		const m = await mountQuickForm({ eveningTime: "18:45" });
		await click(dateTool(m.root));
		await click(byText(m.root, ".cp-quick button", "Tonight"));
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		const picked = formTasks(m)[0]!.scheduled;
		expect(picked).toEqual({ kind: "datetime", local: "2026-10-01T18:45", tz: "Europe/Berlin" });
		const typed = await mountQuickForm({ eveningTime: "18:45" });
		await typeInto(titleInput(typed.root), "Pay rent tonight");
		await pressKey(titleInput(typed.root), "Enter");
		expect(formTasks(typed)[0]!.scheduled).toEqual(picked);
	});

	it("a picked day plus the Time row saves a datetime; the Deadline row saves a deadline", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(popDay(m.root, "2026-10-05"));
		expect(m.root.querySelector('.cp-pop-row[data-row="time"] .cp-pop-val')!.textContent).toBe("None");
		await click(m.root.querySelector('.cp-pop-row[data-row="time"]'));
		const time = m.root.querySelector<HTMLInputElement>('.cp-date-pop input[type="time"]')!;
		time.value = "19:00";
		time.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		expect(m.root.querySelector('.cp-pop-row[data-row="time"] .cp-pop-val')!.textContent).toBe("19:00");
		await click(m.root.querySelector('.cp-pop-row[data-row="deadline"]'));
		const dl = m.root.querySelector<HTMLInputElement>('.cp-date-pop input[type="date"]')!;
		dl.value = "2026-10-09";
		dl.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		expect(m.root.querySelector('.cp-pop-row[data-row="deadline"] .cp-pop-val')!.textContent).not.toBe("None");
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		const t = formTasks(m)[0]!;
		expect(t.scheduled).toEqual({ kind: "datetime", local: "2026-10-05T19:00", tz: "Europe/Berlin" });
		expect(t.deadline).toEqual({ kind: "date", date: "2026-10-09" });
	});

	it("a time with no date yet picks today", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(m.root.querySelector('.cp-pop-row[data-row="time"]'));
		const time = m.root.querySelector<HTMLInputElement>('.cp-date-pop input[type="time"]')!;
		time.value = "08:30";
		time.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.scheduled).toEqual({ kind: "datetime", local: "2026-10-01T08:30", tz: "Europe/Berlin" });
	});

	it("Clear removes the picked values; OK closes the popover and returns focus to the tool", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(popDay(m.root, "2026-10-05"));
		expect(m.root.querySelector('.cp-qa-manual[data-kind="scheduled"]')).not.toBeNull();
		await click(m.root.querySelector(".cp-pop-clear"));
		expect(m.root.querySelector('.cp-qa-manual[data-kind="scheduled"]')).toBeNull();
		expect(popDay(m.root, "2026-10-05").classList.contains("is-picked")).toBe(false);
		await typeInto(titleInput(m.root), "Pay rent");
		await click(popDay(m.root, "2026-10-06"));
		await click(m.root.querySelector(".cp-pop-ok"));
		expect(datePop(m.root)).toBeNull();
		expect(document.activeElement).toBe(dateTool(m.root));
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.scheduled).toEqual({ kind: "date", date: "2026-10-06" });
	});

	it("a typed date then a popover pick follows the replace-date rule: the typed one becomes a suggestion", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Call mom tomorrow");
		await click(dateTool(m.root));
		await click(popDay(m.root, "2026-10-15"));
		const chip = m.root.querySelector('.cp-qa-chip[data-kind="scheduled"]')!;
		expect(chip.getAttribute("data-status")).toBe("suggestion");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.scheduled).toEqual({ kind: "date", date: "2026-10-15" });
	});

	it("Duration tab: presets and a custom value set the duration", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const toDuration = byText(m.root, ".cp-date-pop .cp-segmented button", "Duration")!;
		toDuration.focus();
		await click(toDuration);
		// The switch keeps the keyboard focus on the choice that was clicked.
		expect(toDuration.ownerDocument.activeElement).toBe(toDuration);
		expect(toDuration.getAttribute("aria-pressed")).toBe("true");
		expect([...m.root.querySelectorAll(".cp-dur-presets button")].map((b) => b.textContent)).toEqual(["15m", "30m", "45m", "1h", "1h30", "2h"]);
		const p45 = byText(m.root, ".cp-dur-presets button", "45m")!;
		await click(p45);
		expect(byText(m.root, ".cp-dur-presets button", "45m")!.classList.contains("is-on")).toBe(true);
		expect(m.root.querySelector('.cp-qa-manual[data-kind="duration"]')!.textContent).toContain("45");
		const custom = m.root.querySelector<HTMLInputElement>(".cp-dur-custom input")!;
		custom.value = "50";
		custom.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.plannedDurationMin).toBe(50);
	});

	it.each(["2e1", "2.5", "0", "1441"])("#247: %s minutes are refused when the task is saved, and the pill shows them as typed", async (typed) => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Pay rent");
		await click(dateTool(m.root));
		await click(byText(m.root, ".cp-date-pop .cp-segmented button", "Duration"));
		await typeInto(q(m.root, ".cp-dur-custom input"), typed);
		expect(q(m.root, '.cp-qa-manual[data-kind="duration"] .cp-qa-manual-label').textContent).toBe(`Duration: ${typed}`);
		await pressKey(titleInput(m.root), "Enter");
		expect(q(m.root, ".cp-form-message").textContent).toBe(DURATION_RANGE_MESSAGE);
		expect(formTasks(m)).toEqual([]);
	});

	it("two quick arrow keys on the same day both count (the second arrives before focus moves)", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const start = popDay(m.root, "2026-10-01");
		// Dispatch both keys to the day that has focus now, without waiting for a re-render.
		start.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
		start.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
		await settle();
		expect(document.activeElement).toBe(popDay(m.root, "2026-10-09"));
	});

	it("arrow keys move within the day grid with a roving tabindex; Enter picks", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const active = () => document.activeElement as HTMLElement;
		expect(active()).toBe(popDay(m.root, "2026-10-01"));
		expect(popDay(m.root, "2026-10-01").tabIndex).toBe(0);
		expect(popDay(m.root, "2026-10-02").tabIndex).toBe(-1);
		await pressKey(active(), "ArrowRight");
		expect(active()).toBe(popDay(m.root, "2026-10-02"));
		expect(popDay(m.root, "2026-10-02").tabIndex).toBe(0);
		expect(popDay(m.root, "2026-10-01").tabIndex).toBe(-1);
		await pressKey(active(), "ArrowDown");
		expect(active()).toBe(popDay(m.root, "2026-10-09"));
		await pressKey(active(), "ArrowLeft");
		await pressKey(active(), "ArrowUp");
		expect(active()).toBe(popDay(m.root, "2026-10-01"));
		await pressKey(active(), "ArrowDown");
		await pressKey(active(), "ArrowDown");
		await pressKey(active(), "ArrowDown");
		await pressKey(active(), "ArrowDown");
		expect(m.root.querySelector(".cp-cal-title")!.textContent).toBe("October 2026");
		await pressKey(active(), "ArrowDown");
		expect(m.root.querySelector(".cp-cal-title")!.textContent).toBe("November 2026");
		expect(active().getAttribute("data-date")).toBe("2026-11-05");
		await pressKey(active(), " ");
		expect(active().classList.contains("is-picked")).toBe(true);
	});

	it("Tab at the last control wraps to the first (focus stays in the popover)", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const pop = datePop(m.root)!;
		const ok = pop.querySelector<HTMLElement>(".cp-pop-ok")!;
		ok.focus();
		const evt = await pressKey(ok, "Tab");
		expect(evt.defaultPrevented).toBe(true);
		expect(pop.contains(document.activeElement)).toBe(true);
		expect(document.activeElement).not.toBe(ok);
		const first = document.activeElement as HTMLElement;
		const back = await pressKey(first, "Tab", { shiftKey: true });
		expect(back.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(ok);
	});
});

describe("more menu", () => {
	it("has four priority flags with ARIA labels and aria-pressed; none is on by default", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		const flags = [...m.root.querySelectorAll<HTMLButtonElement>(".cp-pri-flags button")];
		expect(flags.map((f) => f.getAttribute("aria-label"))).toEqual(["High", "Medium", "Low", "None"]);
		expect(flags.map((f) => f.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "true"]);
		expect(flags[3]!.classList.contains("is-on")).toBe(true);
		expect(m.root.querySelector(".cp-more-pop .cp-pop-label")!.textContent).toBe("Priority");
	});

	it.each([
		{ name: "the deadline pill is an alarm clock", kind: "deadline", icon: "alarm-clock" },
		{ name: "the priority pill is a flag", kind: "priority", icon: "flag" },
		{ name: "the duration pill is a timer", kind: "duration", icon: "timer" },
	])("one icon per meaning: $name", async ({ kind, icon }) => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(m.root.querySelector('.cp-pop-row[data-row="deadline"]'));
		const dl = m.root.querySelector<HTMLInputElement>('.cp-date-pop input[type="date"]')!;
		dl.value = "2026-10-09";
		dl.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		await click(byText(m.root, ".cp-date-pop .cp-segmented button", "Duration"));
		await click(byText(m.root, ".cp-dur-presets button", "45m"));
		await click(moreTool(m.root));
		await click(m.root.querySelector('.cp-pri-flags [aria-label="High"]'));
		expect(m.root.querySelector(`.cp-qa-manual[data-kind="${kind}"] [data-icon]`)?.getAttribute("data-icon")).toBe(icon);
	});

	it("picking High marks it .is-on, shows a pill and saves priority 1", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		await click(m.root.querySelector('.cp-pri-flags [aria-label="High"]'));
		const flag = m.root.querySelector('.cp-pri-flags [aria-label="High"]')!;
		expect(flag.classList.contains("is-on")).toBe(true);
		expect(flag.getAttribute("aria-pressed")).toBe("true");
		const pill = m.root.querySelector('.cp-qa-manual[data-kind="priority"]')!;
		expect(pill.textContent).toContain("High");
		expect(pill.getAttribute("data-priority")).toBe("1");
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.priority).toBe(1);
	});

	it("choosing None after a pick saves 0 and removes the pill", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		await click(m.root.querySelector('.cp-pri-flags [aria-label="Low"]'));
		await click(m.root.querySelector('.cp-pri-flags [aria-label="None"]'));
		expect(m.root.querySelector('.cp-qa-manual[data-kind="priority"]')).toBeNull();
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.priority).toBe(0);
	});

	it("a typed !2 shows a priority chip, 'Medium', and marks the flag", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Pay rent !2");
		const chip = m.root.querySelector('.cp-qa-chip[data-kind="priority"]')!;
		expect(chip.textContent).toContain("Medium");
		expect(chip.getAttribute("data-priority")).toBe("2");
		await click(moreTool(m.root));
		expect(m.root.querySelector('.cp-pri-flags [aria-label="Medium"]')!.classList.contains("is-on")).toBe(true);
	});

	it("lists List, Tags, Description note and Matrix quadrant rows, 44px rows with chevrons", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		const rows = [...m.root.querySelectorAll<HTMLElement>(".cp-more-pop .cp-pop-row")];
		expect(rows.map((r) => r.getAttribute("data-row"))).toEqual(["list", "tags", "note", "quadrant"]);
		expect(rows[0]!.querySelector(".cp-pop-val")!.textContent).toBe("Inbox");
		expect(rows[0]!.querySelector('[data-icon="chevron-right"]')).not.toBeNull();
	});

	const options = (root: ParentNode) => qa(root, '.cp-more-pop [role="option"]');
	const option = (root: ParentNode, id: string) => q<HTMLButtonElement>(root, `.cp-more-pop [data-option="${id}"]`);
	const openSub = async (root: HTMLElement, row: "list" | "tags" | "quadrant") => {
		await click(moreTool(root));
		await click(q(root, `.cp-pop-row[data-row="${row}"]`));
	};
	/** The options as [label, selected, has the check mark]. */
	const marks = (root: ParentNode) =>
		options(root).map((o) => [q(o, ".cp-opt-label").textContent, o.getAttribute("aria-selected"), o.querySelector('.cp-opt-check [data-icon="check"]') !== null]);

	it("List: the lists with their icons and a check on the current one; picking one sets it and goes back", async () => {
		const m = await mountQuickForm();
		const study = await m.app.categories.create("Study");
		await openSub(m.root, "list");
		expect(marks(m.root)).toEqual([
			["Inbox", "true", true],
			["Study", "false", false],
		]);
		// The fake host draws nothing into an icon, so each shows the fallback name: only its presence is checked.
		expect(options(m.root).map((o) => o.querySelector(":scope > .cp-icon") !== null)).toEqual([true, true]);
		await click(option(m.root, study.id));
		expect(m.root.querySelector('.cp-pop-row[data-row="list"] .cp-pop-val')!.textContent).toBe("Study");
		expect(m.root.querySelector('.cp-qa-manual[data-kind="category"]')!.textContent).toContain("Study");
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.categoryId).toBe(study.id);
	});

	it("Tags: toggles existing tags; the task gets them", async () => {
		const m = await mountQuickForm();
		await m.app.tags.create("python");
		await click(moreTool(m.root));
		await click(m.root.querySelector('.cp-pop-row[data-row="tags"]'));
		const choice = byText(m.root, ".cp-pop-choice", "python")!;
		await click(choice);
		expect(byText(m.root, ".cp-pop-choice", "python")!.getAttribute("aria-pressed")).toBe("true");
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.tagKeys).toEqual(["python"]);
	});

	it.each<[quadrant: string, pick: string, urgent: boolean, important: boolean]>([
		["Urgent and important", "urgent-important", true, true],
		["Important, not urgent", "important", false, true],
		["Urgent, not important", "urgent", true, false],
		["Neither", "neither", false, false],
	])("Matrix quadrant: picking %s sets both flags and goes back to the menu", async (title, pick, urgent, important) => {
		// Opened with the opposite flags, so that a pick has to set and to clear.
		const m = await mountQuickForm({ preset: { urgent: !urgent, important: !important } });
		await openSub(m.root, "quadrant");
		expect(options(m.root).map((o) => q(o, ".cp-opt-label").textContent)).toEqual(["Urgent and important", "Important, not urgent", "Urgent, not important", "Neither"]);
		await click(option(m.root, pick));
		expect(m.root.querySelector(".cp-pop-back")).toBeNull();
		expect(document.activeElement).toBe(q(m.root, ".cp-pri-flag.is-on"));
		await click(q(m.root, '.cp-pop-row[data-row="quadrant"]'));
		expect(marks(m.root).filter(([, selected, check]) => selected === "true" || check)).toEqual([[title, "true", true]]);
		await typeInto(titleInput(m.root), "Pay rent");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]).toMatchObject({ urgent, important });
	});

	it("Description note: the row hides .md and keeps any other extension", async () => {
		for (const [path, shown] of [["Notes/Budget.md", "Budget"], ["Files/report.pdf", "report.pdf"]] as const) {
			const m = await mountQuickForm({ notePaths: () => [path] });
			await click(moreTool(m.root));
			const value = () => m.root.querySelector('.cp-pop-row[data-row="note"] .cp-pop-val')?.textContent;
			expect(value()).toBe("None");
			await click(m.root.querySelector('.cp-pop-row[data-row="note"]'));
			await click(pickerRow(m.root, path));
			await click(moreTool(m.root));
			expect(value()).toBe(shown);
		}
	});

	it("Matrix quadrant: the row names both flags joined with a dot, like a task row", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		const value = () => m.root.querySelector('.cp-pop-row[data-row="quadrant"] .cp-pop-val')?.textContent;
		expect(value()).toBe("Not set");
		await click(m.root.querySelector('.cp-pop-row[data-row="quadrant"]'));
		await click(option(m.root, "urgent-important"));
		expect(value()).toBe("Urgent · Important");
	});

	it("Escape in a submenu closes the whole popover (and nothing else)", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		await click(m.root.querySelector('.cp-pop-row[data-row="list"]'));
		await pressKey(morePop(m.root)!, "Escape");
		expect(morePop(m.root)).toBeNull();
		expect(m.closed.n).toBe(0);
		expect(document.activeElement).toBe(moreTool(m.root));
	});

	it.each(["list", "quadrant"] as const)("arrow keys in the %s submenu move one option at a time, also from Back", async (row) => {
		const m = await mountQuickForm();
		await m.app.categories.create("Study");
		await m.app.categories.create("Home");
		await openSub(m.root, row);
		const all = options(m.root);
		const at = all.findIndex((o) => o.getAttribute("aria-selected") === "true");
		expect(document.activeElement).toBe(q(m.root, ".cp-pop-back"));
		await pressFocused("ArrowDown");
		expect(all.indexOf(document.activeElement as HTMLElement)).toBe(at);
		await pressFocused("Home");
		await pressFocused("ArrowDown");
		expect(all.indexOf(document.activeElement as HTMLElement)).toBe(1);
		await pressFocused("ArrowDown");
		expect(all.indexOf(document.activeElement as HTMLElement)).toBe(2);
		await pressFocused("ArrowUp");
		expect(all.indexOf(document.activeElement as HTMLElement)).toBe(1);
		await pressFocused("End");
		await pressFocused("ArrowDown");
		expect(all.indexOf(document.activeElement as HTMLElement)).toBe(all.length - 1);
		await pressFocused("Escape");
		expect([morePop(m.root), document.activeElement, m.closed.n]).toEqual([null, moreTool(m.root), 0]);
	});

	it("arrow keys move through the flags", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		const flags = [...m.root.querySelectorAll<HTMLButtonElement>(".cp-pri-flags button")];
		flags[0]!.focus();
		await pressKey(flags[0]!, "ArrowRight");
		expect(document.activeElement).toBe(flags[1]);
		await pressKey(flags[1]!, "ArrowLeft");
		expect(document.activeElement).toBe(flags[0]);
	});
});

describe("token highlighting and chips", () => {
	it("highlights date, duration, list and priority spans with kind classes (priority by level)", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Read tomorrow for 45m @Inbox !1");
		const marks = [...m.root.querySelectorAll<HTMLElement>(".cp-qa-mirror mark.cp-qa-span")];
		const byKind = (cls: string) => marks.find((x) => x.classList.contains(cls));
		expect(byKind("cp-qa-tok-date")?.textContent).toBe("tomorrow");
		expect(byKind("cp-qa-tok-dur")?.textContent).toBe("for 45m");
		expect(byKind("cp-qa-tok-cat")?.textContent).toBe("@Inbox");
		expect(byKind("cp-qa-tok-pri-1")?.textContent).toBe("!1");
		await typeInto(titleInput(m.root), "A !2");
		expect(m.root.querySelector(".cp-qa-mirror mark.cp-qa-tok-pri-2")?.textContent).toBe("!2");
		await typeInto(titleInput(m.root), "A !3");
		expect(m.root.querySelector(".cp-qa-mirror mark.cp-qa-tok-pri-3")?.textContent).toBe("!3");
	});

	it("the highlight layer is one inline run, so spaces between highlights are kept", async () => {
		const m = await mountQuickForm();
		const text = "Plan demo next friday for 1h @Inbox !1";
		await typeInto(titleInput(m.root), text);
		const mirror = m.root.querySelector<HTMLElement>(".cp-qa-mirror")!;
		// A flex container drops whitespace-only children; a single wrapper keeps them.
		expect(mirror.children).toHaveLength(1);
		expect(mirror.children[0]!.classList.contains("cp-qa-mirror-text")).toBe(true);
		expect(mirror.textContent).toBe(text);
	});

	it("priority chip labels read 'High', 'Medium' and 'Low'", () => {
		const env = { zone: "Europe/Berlin", today: "2026-10-01", categories: [], sections: new Map(), tags: new Map() };
		const chip = (priority: 1 | 2 | 3) => ({ kind: "priority", status: "applied", priority, text: `!${priority}` }) as never;
		expect(chipLabel(chip(1), env)).toBe("High");
		expect(chipLabel(chip(2), env)).toBe("Medium");
		expect(chipLabel(chip(3), env)).toBe("Low");
	});

	it("manual pills are removable and do not count as parsed chips", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		await click(m.root.querySelector('.cp-pri-flags [aria-label="High"]'));
		expect(m.root.querySelectorAll(".cp-qa-chip")).toHaveLength(0);
		const remove = m.root.querySelector<HTMLButtonElement>('.cp-qa-manual[data-kind="priority"] .cp-qa-manual-remove')!;
		expect(remove.getAttribute("aria-label")).toMatch(/Remove/);
		expect([remove.textContent, q(remove, ".cp-icon").dataset.icon]).toEqual(["", "x"]);
		await click(remove);
		expect(m.root.querySelector('.cp-qa-manual[data-kind="priority"]')).toBeNull();
	});

	/** What has the focus: the title, a × by the label of its value, or a chip by its kind. */
	const focused = (root: HTMLElement) => {
		const el = document.activeElement!;
		if (el === titleInput(root)) return "title";
		if (el.matches(".cp-qa-manual-remove")) return el.getAttribute("aria-label");
		return el.matches(".cp-qa-chip-main") ? `chip ${el.closest<HTMLElement>(".cp-qa-chip")!.dataset.kind}` : "nothing";
	};
	const removeButton = (m: { root: HTMLElement }, kind: string) => q(m.root, `[data-kind="${kind}"] :is(.cp-qa-manual-remove, .cp-qa-chip-remove)`);
	const picks: Record<string, (root: HTMLElement) => Promise<void>> = {
		scheduled: async (root) => {
			await click(dateTool(root));
			await click(popDay(root, "2026-10-05"));
		},
		duration: async (root) => {
			await click(dateTool(root));
			await click(byText(root, ".cp-date-pop .cp-segmented button", "Duration"));
			await click(byText(root, ".cp-dur-presets button", "45m"));
		},
		priority: async (root) => {
			await click(moreTool(root));
			await click(q(root, '.cp-pri-flags [aria-label="High"]'));
		},
	};

	it.each<[goesTo: string, text: string, picked: string[], removed: string, focus: string]>([
		["the value that took its place", "Pay rent #home", ["scheduled", "duration", "priority"], "duration", "Remove High"],
		["the previous value, after the last one", "Pay rent #home", ["scheduled", "duration", "priority"], "priority", "Remove Duration: 45m"],
		["the nearest chip, after the only value", "Pay rent friday #home", ["priority"], "priority", "chip tag"],
		["the title, after the only value without chips", "Pay rent", ["priority"], "priority", "title"],
		["the title, after the only value with an empty title", "", ["priority"], "priority", "title"],
		["the chip that took its place, after a chip", "Pay rent friday !1 #home", [], "scheduled", "chip priority"],
		["the previous chip, after the last one", "Pay rent friday !1 #home", [], "tag", "chip priority"],
		["the title, after the only chip", "Pay rent friday", [], "scheduled", "title"],
	])("#4: the × of a value or chip moves the focus to %s", async (_goesTo, text, picked, removed, focus) => {
		const m = await mountQuickForm();
		if (text !== "") await typeInto(titleInput(m.root), text);
		for (const kind of picked) {
			await picks[kind]!(m.root);
			await pressFocused("Escape");
		}
		const remove = removeButton(m, removed);
		remove.focus();
		await click(remove);
		expect(remove.isConnected).toBe(false);
		expect(focused(m.root)).toBe(focus);
	});
});

describe("inline add bar in the app", () => {
	it("uses the view name in the placeholder, has the tools, and shows a count pill by the title", async () => {
		const { root, unmount } = await mountApp();
		const bar = root.querySelector<HTMLInputElement>('.cp-add-bar input[aria-label="Add task"]')!;
		expect(bar.placeholder).toBe("Add task to Today — try “Read chapter 3 tomorrow 7pm @Study !1”");
		expect(root.querySelector('.cp-add-bar [aria-label="Date"]')).not.toBeNull();
		expect(root.querySelector('.cp-add-bar [aria-label="Priority, list, tags and note"]')).not.toBeNull();
		const pill = root.querySelector(".cp-main-header .cp-count-pill");
		expect(pill).not.toBeNull();
		unmount();
	});

	it("Escape in the inline popover closes only the popover; Enter still saves with the picked date", async () => {
		const { h, root, unmount } = await mountApp();
		const bar = root.querySelector<HTMLInputElement>('.cp-add-bar input[aria-label="Add task"]')!;
		const dateBtn = root.querySelector<HTMLButtonElement>('.cp-add-bar [aria-label="Date"]')!;
		await click(dateBtn);
		const pop = root.querySelector<HTMLElement>(".cp-add-bar .cp-date-pop")!;
		expect(pop).not.toBeNull();
		await click(pop.querySelector(`.cp-cal-day[data-date="2026-10-20"]`));
		await pressKey(pop, "Escape");
		expect(root.querySelector(".cp-date-pop")).toBeNull();
		expect(root.querySelector(".cp-sidebar")).not.toBeNull();
		await typeInto(bar, "Buy milk");
		await pressKey(bar, "Enter");
		expect([...h.app.store.state.tasks.values()][0]!.scheduled).toEqual({ kind: "date", date: "2026-10-20" });
		unmount();
	});
});

describe("Clear, Enter and Escape in the add bar", () => {
	it("Clear also dismisses typed date, deadline and duration chips (their text stays literal)", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "buy milk tomorrow");
		expect(m.root.querySelector('.cp-qa-chip[data-kind="scheduled"], [data-kind="scheduled"]')).not.toBeNull();
		await click(dateTool(m.root));
		await click(m.root.querySelector(".cp-pop-clear"));
		await pressKey(titleInput(m.root), "Enter");
		const t = formTasks(m)[0]!;
		expect(t.scheduled).toBeNull();
		expect(t.title).toBe("buy milk tomorrow");
	});

	it("Clear keeps focus inside the popover", async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "buy milk tomorrow");
		await click(dateTool(m.root));
		const clear = m.root.querySelector<HTMLButtonElement>(".cp-pop-clear")!;
		clear.focus();
		await click(clear);
		expect(datePop(m.root)!.contains(document.activeElement)).toBe(true);
	});

	it("Enter in the Time field returns focus to the Time row", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(popDay(m.root, "2026-10-05"));
		await click(m.root.querySelector('.cp-pop-row[data-row="time"]'));
		const time = m.root.querySelector<HTMLInputElement>('.cp-date-pop input[type="time"]')!;
		await pressKey(time, "Enter");
		expect(document.activeElement).toBe(m.root.querySelector('.cp-pop-row[data-row="time"]'));
	});

	it("Enter in the Deadline field returns focus to the Deadline row", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		await click(m.root.querySelector('.cp-pop-row[data-row="deadline"]'));
		const f = m.root.querySelector<HTMLInputElement>('.cp-date-pop input[type="date"]')!;
		await pressKey(f, "Enter");
		expect(document.activeElement).toBe(m.root.querySelector('.cp-pop-row[data-row="deadline"]'));
	});

	it("Escape with focus in the bar input closes an open popover and stops there", async () => {
		const m = await mountQuickForm();
		const seen: string[] = [];
		m.root.parentElement!.addEventListener("keydown", (e) => seen.push(e.key));
		await click(dateTool(m.root));
		const evt = await pressKey(titleInput(m.root), "Escape");
		expect(datePop(m.root)).toBeNull();
		expect(evt.defaultPrevented).toBe(true);
		expect(seen).toEqual([]);
	});

	it("Escape in the bar input with no popover open is left alone", async () => {
		const m = await mountQuickForm();
		const evt = await pressKey(titleInput(m.root), "Escape");
		expect(evt.defaultPrevented).toBe(false);
	});

	it("the more menu Back button has visible text as its accessible name", async () => {
		const m = await mountQuickForm();
		await click(moreTool(m.root));
		await click(m.root.querySelector('.cp-pop-row[data-row="list"]'));
		const back = m.root.querySelector<HTMLElement>(".cp-pop-back")!;
		expect(back.hasAttribute("aria-label")).toBe(false);
		expect(back.textContent).toContain("List");
	});
});
