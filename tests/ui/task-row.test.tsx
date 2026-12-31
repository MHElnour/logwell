// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { TOGGLE_COMPLETE_EVENT } from "../../src/ui/rowItem";
import { dateTone, detailsDateText, formatDateSpec, rowDateText } from "../../src/ui/format";
import { click, day, flushEffects, menuItem, markLines, mountApp, mountNode, settle, sidebarItem } from "./app-helpers";
import { render } from "preact";
import type { ListEntry, QueryContext } from "../../src/domain/queries";
import { type SyncLink, syncLinkId } from "../../src/domain/types";
import { TaskCheckbox } from "../../src/ui/common";
import { metaLines } from "../../src/ui/rowMeta";
import { css } from "./styles-helpers";

describe("task row", () => {
	// The task row (priority look and menu), completion, list color.
	const TODAY = "2026-10-01";

	const row = (root: HTMLElement, title: string) =>
		[...root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")].find((e) => e.textContent?.includes(title))!;
	const openInbox = (root: HTMLElement) => click(sidebarItem(root, "Inbox"));

	describe("date helpers", () => {
		it("tones follow the color semantics", () => {
			expect(dateTone(day("2026-09-30"), "Europe/Berlin", TODAY)).toBe("overdue");
			expect(dateTone(day(TODAY), "Europe/Berlin", TODAY)).toBe("today");
			expect(dateTone(day("2026-10-02"), "Europe/Berlin", TODAY)).toBe("tomorrow");
			expect(dateTone(day("2026-10-09"), "Europe/Berlin", TODAY)).toBe("later");
			expect(dateTone(null, "Europe/Berlin", TODAY)).toBe("none");
		});
		it("row shows only the time for a timed task today; details chip combines date, time and duration", () => {
			const timed = { kind: "datetime" as const, local: "2026-10-01T19:00", tz: "Europe/Berlin" };
			expect(rowDateText(timed, "Europe/Berlin", TODAY)).toBe("19:00");
			expect(rowDateText({ kind: "date", date: TODAY }, "Europe/Berlin", TODAY)).toBe("Today");
			expect(detailsDateText({ scheduled: timed, deadline: null, plannedDurationMin: 45 }, "Europe/Berlin", TODAY)).toBe("Today, 19:00 · 45m");
			expect(detailsDateText({ scheduled: null, deadline: null, plannedDurationMin: null }, "Europe/Berlin", TODAY)).toBe("No date");
		});
	});

	describe("a row's date under its group heading", () => {
		const timed = (date: string, time: string) => ({ kind: "datetime" as const, local: `${date}T${time}`, tz: "Europe/Berlin" });
		const allDay = (date: string) => ({ kind: "date" as const, date });
		it.each([
			{ name: "a timed task on the group's day is its time", spec: timed(TODAY, "19:00"), groupDay: TODAY, text: "19:00" },
			{ name: "an all-day task on the group's day is nothing", spec: allDay(TODAY), groupDay: TODAY, text: "" },
			{ name: "a timed task on a later group's day is its time", spec: timed("2026-10-05", "09:30"), groupDay: "2026-10-05", text: "09:30" },
			{ name: "an all-day task on a later group's day is nothing", spec: allDay("2026-10-05"), groupDay: "2026-10-05", text: "" },
			{ name: "a task on another day than the group's is the full date", spec: allDay("2026-10-05"), groupDay: TODAY, text: null },
			{ name: "a timed task on another day than the group's is the full date with its time", spec: timed("2026-10-05", "09:30"), groupDay: TODAY, text: null },
			{ name: "no group day is the text as before", spec: allDay(TODAY), groupDay: null, text: "Today" },
		])("rowDateText: $name", ({ spec, groupDay, text }) => {
			expect(rowDateText(spec, "Europe/Berlin", TODAY, groupDay)).toBe(text ?? formatDateSpec(spec, "Europe/Berlin", TODAY));
		});
	});

	describe("task row", () => {
		it("checkbox carries the priority class and an accessible label", async () => {
			const { h, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Urgent thing" });
			await h.app.tasks.setPriority(task.id, 1);
			await h.app.tasks.create({ title: "Plain thing" });
			await openInbox(root);
			expect(row(root, "Urgent thing").querySelector(".cp-task-checkbox")!.classList.contains("cp-pri-1")).toBe(true);
			const plain = row(root, "Plain thing").querySelector(".cp-task-checkbox")!;
			expect(plain.className).not.toMatch(/cp-pri-[123]/);
			expect(plain.getAttribute("aria-label")).toBe('Complete "Plain thing"');
		});

		const letters = ["a", "b", "c", "d", "e"];
		it.each([
			{ name: "one tag has no +N", count: 1, more: [] },
			{ name: "two tags count the second when narrow", count: 2, more: [{ cls: "is-narrow", text: "+1", hidden: "#b" }] },
			{ name: "three tags are all drawn", count: 3, more: [{ cls: "is-narrow", text: "+2", hidden: "#b #c" }] },
			{
				name: "five tags draw three and count the rest, wide and narrow",
				count: 5,
				more: [
					{ cls: "is-wide", text: "+2", hidden: "#d #e" },
					{ cls: "is-narrow", text: "+4", hidden: "#b #c #d #e" },
				],
			},
		])("tags: $name", async ({ count, more }) => {
			const { h, root } = await mountApp();
			const names = letters.slice(0, count);
			await h.app.tags.create("a", "yellow");
			for (const name of names.slice(1)) await h.app.tags.create(name, "blue");
			await h.app.tasks.create({ title: "Many tags", tagKeys: names, scheduled: { kind: "date", date: "2026-09-29" } });
			await settle();
			const group = row(root, "Many tags").querySelector(".cp-row-l2 .cp-meta-tags")!;
			const tags = [...group.querySelectorAll(".cp-meta-tag")];
			expect(tags.map((t) => t.textContent)).toEqual(names.slice(0, 3).map((n) => `#${n}`));
			// Only the hash takes the tag's color.
			expect(tags[0]!.classList.contains("cp-hue-yellow")).toBe(true);
			expect(tags[0]!.querySelector(".cp-tag-hash")!.textContent).toBe("#");
			const counts = [...group.querySelectorAll(".cp-meta-more")];
			expect(counts.map((c) => ({ cls: c.classList[1], text: c.querySelector('[aria-hidden="true"]')!.textContent, hidden: c.querySelector(".cp-sr-only")!.textContent }))).toEqual(more);
			for (const c of counts) expect(c.getAttribute("title")).toBe(names.map((n) => `#${n}`).join("\n"));
		});

		it.each([
			{ urgent: true, important: true, text: "Urgent · Important", classes: ["cp-meta-urgent", "cp-meta-important"] },
			{ urgent: true, important: false, text: "Urgent", classes: ["cp-meta-urgent"] },
			{ urgent: false, important: true, text: "Important", classes: ["cp-meta-important"] },
		])("lists keep the matrix flags, each in its own color: $text", async ({ urgent, important, text, classes }) => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Flagged", urgent, important, scheduled: { kind: "date", date: "2026-09-29" } });
			await openInbox(root);
			const mark = row(root, "Flagged").querySelector(".cp-meta-matrix")!;
			expect(mark.textContent).toBe(text);
			expect([...mark.querySelectorAll(":scope > span > span")].map((s) => s.className)).toEqual(classes);
		});

		it("draws the title and the date on the first line and the marks under it", async () => {
			const { h, root } = await mountApp();
			const cat = await h.app.categories.create("Work", "briefcase");
			await h.app.categories.setColor(cat.id, "green");
			await h.app.tasks.create({ title: "Report", categoryId: cat.id, scheduled: { kind: "date", date: "2026-09-29" } });
			await settle();
			const r = row(root, "Report");
			const body = r.querySelector(".cp-task-body")!;
			expect([...r.children].map((c) => c.className.split(" ")[0])).toEqual(["cp-task-checkbox", "cp-task-body"]);
			expect([...body.children].map((c) => c.className.split(" ")[0])).toEqual(["cp-task-top", "cp-row-l2"]);
			const top = body.querySelector(".cp-task-top")!;
			expect([...top.children].map((c) => c.className.split(" ")[0])).toEqual(["cp-task-title", "cp-meta-date"]);
			expect(top.querySelector(".cp-meta-date")!.classList.contains("is-overdue")).toBe(true);
			expect(body.querySelector(".cp-row-l2 .cp-meta-date")).toBeNull();
			expect(body.querySelector(".cp-row-l2 .cp-meta-list")?.textContent).toContain("Work");
		});

		it.each([
			{ total: 1, done: 0, shown: "0/1", full: "0 of 1 subtask", allDone: false },
			{ total: 3, done: 1, shown: "1/3", full: "1 of 3 subtasks", allDone: false },
			{ total: 2, done: 2, shown: "2/2", full: "2 of 2 subtasks", allDone: true },
		])("the subtask count is an icon, the numbers and a bar, said in words to a screen reader: $full", async ({ total, done, shown, full, allDone }) => {
			const { h, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Report" });
			for (let i = 0; i < total; i++) {
				const sub = await h.app.tasks.create({ title: `Part ${i}`, parentId: task.id });
				if (i < done) await h.app.tasks.complete(sub.task.id);
			}
			await openInbox(root);
			await settle();
			const mark = row(root, "Report").querySelector(".cp-meta-subtasks")!;
			expect(mark.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("git-branch");
			expect(mark.querySelector('[aria-hidden="true"]:not(.cp-icon, .cp-meta-bar)')!.textContent).toBe(shown);
			expect(mark.querySelector(".cp-sr-only")!.textContent).toBe(full);
			const bar = mark.querySelector(".cp-meta-bar")!;
			expect(bar.getAttribute("aria-hidden")).toBe("true");
			expect(bar.firstElementChild!.classList.contains("is-done")).toBe(allDone);
		});

		it.each([
			{
				name: "every mark, on both lines",
				input: { work: true, tagKeys: ["calls", "home"], urgent: true, important: true, deadline: { kind: "date", date: "2026-10-05" }, plannedDurationMin: 90 },
				parts: true,
				lines: [["list", "tags", "matrix"], ["deadline", "subtasks", "duration", "note"]],
			},
			{ name: "a tag alone leaves no third line", input: { tagKeys: ["calls"] }, parts: false, lines: [["tags"], null] },
			{ name: "a planned time alone leaves no second line", input: { plannedDurationMin: 30 }, parts: false, lines: [null, ["duration"]] },
			{ name: "a date alone leaves neither", input: {}, parts: false, lines: [null, null] },
		])("the marks keep one order, and an empty line is not drawn: $name", async ({ input, parts, lines }) => {
			const { h, root } = await mountApp();
			const cat = await h.app.categories.create("Work", "briefcase");
			for (const name of ["calls", "home"]) await h.app.tags.create(name, "blue");
			const { work, ...fields } = input as { work?: boolean } & Record<string, unknown>;
			const { task } = await h.app.tasks.create({ ...fields, title: "Report", categoryId: work === true ? cat.id : undefined, scheduled: { kind: "date", date: "2026-09-29" } } as never);
			if (parts) {
				await h.app.tasks.create({ title: "Sub", parentId: task.id });
				h.notes.files.set("Plan.md", "x");
				await h.app.tasks.linkNote(task.id, "Plan.md");
			}
			await settle();
			// The list is named in Today, and left out in its own view.
			if (work !== true) await openInbox(root);
			const r = row(root, "Report");
			expect(markLines(r)).toEqual(lines);
			if (parts) {
				const note = r.querySelector(".cp-meta-note")!;
				expect(note.getAttribute("aria-label")).toBe("Has description note");
				expect(note.hasAttribute("title")).toBe(false);
				expect(note.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("file-text");
				expect(r.querySelector(".cp-meta-list .cp-list-dot")).not.toBeNull();
				expect(r.querySelector(".cp-meta-list")?.textContent).toContain("Work");
			}
		});

		it("Not synced and then the repeat mark come last on the third line, each with an icon and words", async () => {
			// A repeating task has no deadline, so this order is read from `metaLines` on a record that has both.
			const m = await mountApp();
			const cat = await m.h.app.categories.create("Work", "briefcase");
			const { task } = await m.h.app.tasks.create({ title: "Review", categoryId: cat.id, scheduled: { kind: "date", date: "2026-10-09" }, repeat: { rule: { freq: "weekly", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } } });
			const descriptionNote = { path: "Plan.md", linkedAt: task.modifiedAt };
			const withDeadline = { ...task, deadline: { kind: "date" as const, date: "2026-10-12" }, plannedDurationMin: 30, descriptionNote };
			const state = { ...m.h.app.store.state, syncLinks: new Map([[syncLinkId("list", cat.id), {} as SyncLink]]) };
			const entry: ListEntry = { task: withDeadline, depth: 0, parentTitle: null };
			const ctx = { today: "2026-10-01", zone: "Europe/Berlin" } as Partial<QueryContext> as QueryContext;
			const drawn = mountNode(metaLines(m.host, state, entry, ctx, { showCategory: true, showMatrix: true, subtasks: { total: 2, done: 1 } }));
			expect(markLines(drawn)).toEqual([["list"], ["deadline", "subtasks", "duration", "note", "notsynced", "repeat"]]);
			const sync = drawn.querySelector(".cp-meta-notsynced")!;
			expect(sync.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("cloud-off");
			expect(sync.textContent).toBe("Not synced");
			const repeat = drawn.querySelector(".cp-meta-repeat")!;
			expect(repeat.textContent).toBe("every Fri");
			expect(repeat.getAttribute("aria-label")).toBe("Repeats every Fri");
		});

		it("a deadline-only task shows its deadline at the right edge with an alarm clock; a missed one is red", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Pay rent", deadline: { kind: "date", date: "2026-10-20" } });
			await h.app.tasks.create({ title: "File the form", deadline: { kind: "date", date: "2026-09-29" } });
			await h.app.tasks.create({ title: "Both", scheduled: { kind: "date", date: "2026-10-20" }, deadline: { kind: "date", date: "2026-10-25" } });
			await openInbox(root);
			const rent = row(root, "Pay rent").querySelector(".cp-task-top .cp-meta-date")!;
			expect(rent.classList.contains("is-deadline")).toBe(true);
			expect(rent.getAttribute("title")).toBe("Deadline");
			expect(rent.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("alarm-clock");
			expect(rent.querySelector(".cp-sr-only")?.textContent).toBe("Deadline");
			expect(rent.textContent).toContain("Oct 20");
			expect(markLines(row(root, "Pay rent"))).toEqual([null, null]);
			const missed = row(root, "File the form").querySelector(".cp-task-top .cp-meta-date")!;
			expect(missed.classList.contains("is-overdue")).toBe(true);
			expect(missed.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("alarm-clock");
			// A task with a schedule keeps its schedule on the right and its alarm clock under the title.
			const both = row(root, "Both");
			expect(both.querySelector(".cp-task-top .cp-meta-date")!.classList.contains("is-deadline")).toBe(false);
			expect(both.querySelector(".cp-task-top .cp-meta-date [data-icon]")).toBeNull();
			expect(both.querySelector(".cp-row-l3 .cp-meta-deadline [data-icon]")?.getAttribute("data-icon")).toBe("alarm-clock");
		});

		it.each([
			{ name: "a deadline-only date at the right edge", title: "Pay rent", input: {}, pick: ".cp-task-top .cp-meta-date", icon: "alarm-clock" },
			{ name: "a third-line deadline beside a schedule", title: "Both", input: { scheduled: { kind: "date", date: "2026-10-20" } }, pick: ".cp-row-l3 .cp-meta-deadline", icon: "alarm-clock" },
		] as const)("one icon per meaning: $name shows the $icon", async ({ title, input, pick, icon }) => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title, deadline: { kind: "date", date: "2026-10-25" }, ...input });
			await openInbox(root);
			expect(row(root, title).querySelector(`${pick} [data-icon]`)?.getAttribute("data-icon")).toBe(icon);
		});

		it.each([
			{ name: "a timed task under Today", view: "Today", input: { scheduled: { kind: "datetime", local: "2026-10-01T19:00", tz: "Europe/Berlin" } }, shown: "19:00" },
			{ name: "an all-day task under Today", view: "Today", input: { scheduled: { kind: "date", date: "2026-10-01" } }, shown: null },
			{ name: "a timed task under an Upcoming day", view: "Upcoming", input: { scheduled: { kind: "datetime", local: "2026-10-03T09:30", tz: "Europe/Berlin" } }, shown: "09:30" },
			{ name: "an all-day task under an Upcoming day", view: "Upcoming", input: { scheduled: { kind: "date", date: "2026-10-03" } }, shown: null },
			{ name: "a deadline-only task on the group's day: the alarm clock alone", view: "Today", input: { deadline: { kind: "date", date: "2026-10-01" } }, shown: "" },
			{ name: "a deadline-only task on an Upcoming day: the alarm clock alone", view: "Upcoming", input: { deadline: { kind: "date", date: "2026-10-05" } }, shown: "" },
			{ name: "a deadline-only task under the Overdue group: the alarm clock and the date", view: "Today", input: { deadline: { kind: "date", date: "2026-09-30" } }, shown: "date" },
			{ name: "an all-day repeating task under Today", view: "Today", input: { scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: { freq: "weekly", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } } }, shown: null },
			{ name: "a task under the Overdue group keeps its date", view: "Today", input: { scheduled: { kind: "date", date: "2026-09-30" } }, shown: "date" },
			{ name: "a task in the Inbox keeps its date", view: "Inbox", input: { scheduled: { kind: "date", date: "2026-10-01" } }, shown: "Today" },
			{ name: "a task in the search results keeps its date", view: "Search", input: { scheduled: { kind: "date", date: "2026-10-01" } }, shown: "Today" },
		])("a row does not repeat the day its heading says: $name", async ({ view, input, shown }) => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Call the bank", ...input } as never);
			if (view === "Search") {
				await click(root.querySelector('.cp-mode-bar [aria-label="Search"]'));
				const box = root.querySelector<HTMLInputElement>('.cp-search input[type="search"]')!;
				box.value = "bank";
				box.dispatchEvent(new Event("input", { bubbles: true }));
				await settle();
			} else if (view !== "Today") {
				await click(sidebarItem(root, view));
			}
			const r = [...root.querySelectorAll<HTMLElement>(view === "Search" ? ".cp-search .cp-task-row" : ".cp-tasks .cp-task-row")].find((e) => e.textContent?.includes("Call the bank"))!;
			const date = r.querySelector<HTMLElement>(".cp-task-top .cp-meta-date");
			if (shown === null) {
				expect(date).toBeNull();
			} else if (shown === "") {
				// The alarm clock alone: no text but the icon and the screen-reader word.
				expect(date!.classList.contains("is-deadline")).toBe(true);
				expect([...date!.children].filter((c) => !c.matches(".cp-icon, .cp-sr-only"))).toEqual([]);
			} else if (shown === "date") {
				expect(date!.textContent.replace("Deadline", "").trim()).not.toBe("");
				expect(date!.textContent).not.toMatch(/^\d\d:\d\d$/);
			} else {
				expect(date!.textContent).toBe(shown);
			}
		});

		it("a completed row draws the same lines", async () => {
			const { h, root } = await mountApp();
			const cat = await h.app.categories.create("Work", "briefcase");
			const { task } = await h.app.tasks.create({ title: "Done thing", categoryId: cat.id, scheduled: { kind: "date", date: "2026-09-29" }, plannedDurationMin: 30 });
			await h.app.tasks.complete(task.id);
			await click(sidebarItem(root, "Completed"));
			const r = row(root, "Done thing");
			expect(r.classList.contains("is-completed")).toBe(true);
			expect([...r.querySelector(".cp-task-body")!.children].map((c) => c.className.split(" ")[0])).toEqual(["cp-task-top", "cp-row-l2", "cp-row-l3"]);
			// A done task has no date color.
			expect(r.querySelector(".cp-task-top .cp-meta-date")!.classList.contains("is-none")).toBe(true);
			expect(markLines(r)).toEqual([["list"], ["duration"]]);
		});

		it.each([
			{ name: "planned time only", planned: 90, focusMin: 0, mark: ".cp-meta-duration", visible: "1h 30m", icon: "timer" },
			{ name: "focused time only", planned: null, focusMin: 25, mark: ".cp-meta-focus", visible: "25m", icon: "target", sr: "25m focused" },
			{ name: "both: one mark with the focused time of the planned time", planned: 30, focusMin: 25, mark: ".cp-meta-focus", visible: "25m / 30m", icon: "target", sr: "25m focused of 30m planned" },
		])("time mark: $name", async ({ planned, focusMin, mark, visible, icon, sr }) => {
			const { h, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Budget", plannedDurationMin: planned, scheduled: { kind: "date", date: TODAY } });
			if (focusMin > 0) {
				const start = "2026-10-01T08:00:00.000Z";
				const end = new Date(Date.parse(start) + focusMin * 60_000).toISOString();
				await h.app.store.run("Edit focus record", (tx) =>
					tx.put("focusSessions", { id: "s1", deviceId: "d", taskId: task.id, taskTitleSnapshot: "Budget", plannedSec: 1500, status: "completed", segments: [{ start, end }], unobserved: [], splitFrom: null, startedAt: start, endedAt: end, finalizedAt: end } as never),
				);
			}
			await settle();
			const meta = row(root, "Budget").querySelector(".cp-row-l3")!;
			const marks = [...meta.querySelectorAll(".cp-meta-duration, .cp-meta-focus")];
			expect(marks).toHaveLength(1);
			const el = marks[0]!;
			expect(el.matches(mark)).toBe(true);
			expect(el.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe(icon);
			expect(el.querySelector('[aria-hidden="true"]:not([data-icon])')?.textContent ?? el.textContent.trim()).toBe(visible);
			// The planned time beside the focused time stands alone, so that a narrow row can leave it out.
			expect(el.querySelector(".cp-meta-plan")?.textContent).toBe(focusMin > 0 && planned !== null ? " / 30m" : undefined);
			expect(el.querySelector(".cp-sr-only")?.textContent).toBe(sr);
		});

		it("hides the list name inside that list's own view", async () => {
			const { h, root } = await mountApp();
			const cat = await h.app.categories.create("Work");
			await h.app.tasks.create({ title: "In work", categoryId: cat.id });
			await settle();
			[...root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent?.includes("Work"))!.click();
			await settle();
			expect(row(root, "In work").querySelector(".cp-meta-list")).toBeNull();
		});

		it("date tones: today blue (time only), tomorrow, later", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "A", scheduled: { kind: "datetime", local: "2026-10-01T19:00", tz: "Europe/Berlin" } });
			await h.app.tasks.create({ title: "B", scheduled: { kind: "date", date: "2026-10-02" } });
			await h.app.tasks.create({ title: "C", scheduled: { kind: "date", date: "2026-10-20" } });
			await openInbox(root);
			expect(row(root, "A").querySelector(".cp-meta-date")?.textContent).toBe("19:00");
			expect(row(root, "A").querySelector(".cp-meta-date")?.classList.contains("is-today")).toBe(true);
			expect(row(root, "B").querySelector(".cp-meta-date")?.classList.contains("is-tomorrow")).toBe(true);
			expect(row(root, "C").querySelector(".cp-meta-date")?.classList.contains("is-later")).toBe(true);
		});

		it("selected row is marked", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Pick me" });
			await openInbox(root);
			row(root, "Pick me").click();
			await settle();
			expect(row(root, "Pick me").classList.contains("is-selected")).toBe(true);
		});

		it("context menu has Priority items with the current one checked, and sets it", async () => {
			const { h, host, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Menu me" });
			await h.app.tasks.setPriority(task.id, 2);
			await openInbox(root);
			row(root, "Menu me").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
			const menu = host.menus[0];
			expect(menuItem(menu, "Priority: medium").checked).toBe(true);
			expect(menuItem(menu, "Priority: high").checked).toBe(false);
			menuItem(menu, "Priority: low").run();
			await settle();
			expect(h.app.store.state.tasks.get(task.id)?.priority).toBe(3);
			menuItem(menu, "Priority: none").run();
			await settle();
			expect(h.app.store.state.tasks.get(task.id)?.priority).toBe(0);
		});

		it("Ctrl+Enter and the toggle event still complete the task", async () => {
			const { h, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Finish" });
			await openInbox(root);
			row(root, "Finish").dispatchEvent(new CustomEvent(TOGGLE_COMPLETE_EVENT));
			await settle();
			expect(h.app.store.state.tasks.get(task.id)?.status).toBe("completed");
		});

		it("a row of a view that was closed no longer takes the toggle event", async () => {
			const { h, root, unmount } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Finish" });
			await openInbox(root);
			await flushEffects();
			const gone = row(root, "Finish");
			unmount();
			gone.dispatchEvent(new CustomEvent(TOGGLE_COMPLETE_EVENT));
			await settle();
			expect(h.app.store.state.tasks.get(task.id)?.status).toBe("open");
		});

		it("completes without waiting for any animation", async () => {
			const { h, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Quick" });
			await openInbox(root);
			row(root, "Quick").querySelector<HTMLInputElement>(".cp-task-checkbox")!.click();
			await Promise.resolve();
			await settle();
			expect(h.app.store.state.tasks.get(task.id)?.status).toBe("completed");
		});
	});

	describe("completion animation", () => {
		it("rows mounted already completed are not marked as just completed", async () => {
			const { h, root } = await mountApp();
			const { task } = await h.app.tasks.create({ title: "Old news" });
			await h.app.tasks.complete(task.id);
			[...root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent?.includes("Completed"))!.click();
			await settle();
			const r = row(root, "Old news");
			expect(r.classList.contains("is-completed")).toBe(true);
			expect(r.classList.contains("is-just-completed")).toBe(false);
		});

		it("the user's own completion marks the row until the animation ends", async () => {
			const { h, root } = await mountApp();
			await h.app.tasks.create({ title: "Fresh", scheduled: { kind: "date", date: TODAY } });
			await settle();
			const r = row(root, "Fresh");
			let seen = false;
			new MutationObserver(() => {
				if (r.classList.contains("is-just-completed")) seen = true;
			}).observe(r, { attributes: true });
			r.querySelector<HTMLInputElement>(".cp-task-checkbox")!.click();
			await settle();
			expect(seen).toBe(true);
		});

		it("the stylesheet animates only a just-completed row's checkbox", async () => {
			expect(css).not.toMatch(/view \.cp-task-checkbox:checked\s*\{[^}]*animation/);
			expect(css).toMatch(/\.cp-task-row\.is-just-completed \.cp-task-checkbox:checked\s*\{[^}]*animation/);
		});
	});

	describe("search results", () => {
		it("use the same row and collect completed results in a collapsed group at the end", async () => {
			const { h, root } = await mountApp();
			const a = await h.app.tasks.create({ title: "Alpha open" });
			const b = await h.app.tasks.create({ title: "Alpha done" });
			await h.app.tasks.complete(b.task.id);
			void a;
			root.querySelector<HTMLElement>('.cp-mode-bar [aria-label="Search"]')!.click();
			await settle();
			const input = root.querySelector<HTMLInputElement>('.cp-search input[type="search"]')!;
			input.value = "alpha";
			input.dispatchEvent(new Event("input", { bubbles: true }));
			await settle();
			const rows = [...root.querySelectorAll<HTMLElement>(".cp-search .cp-task-row")];
			expect(rows.map((r) => r.textContent)).toHaveLength(1);
			const toggle = root.querySelector<HTMLButtonElement>(".cp-search .cp-completed-toggle")!;
			expect(toggle.getAttribute("aria-expanded")).toBe("false");
			expect(toggle.textContent).toContain("Completed");
			toggle.click();
			await settle();
			expect(root.querySelectorAll(".cp-search .cp-task-row.is-completed")).toHaveLength(1);
		});
	});
});

describe("the task checkbox", () => {
	// Details pane checkbox: the click handler cancels the native toggle. A real browser
	// restores the old `checked` after dispatch, which can be after the re-render. The box must end up
	// matching its prop.

	describe("TaskCheckbox", () => {
		it("matches its prop even when the browser restores the old state after the re-render", async () => {
			const host = mountNode(null);
			const draw = (done: boolean) => render(<TaskCheckbox done={done} title="T" onToggle={() => draw(true)} />, host);
			draw(false);
			const box = host.querySelector<HTMLInputElement>("input")!;
			box.click(); // onToggle re-renders at once, as a microtask-driven store update does
			box.checked = false; // what the browser does when it undoes a canceled click
			await new Promise((r) => window.setTimeout(r, 5));
			expect(box.checked).toBe(true);
			expect(box.getAttribute("aria-label")).toBe('Reopen "T"');
		});

		it("goes back to the prop when the toggle is refused", async () => {
			const host = mountNode(<TaskCheckbox done={false} title="T" onToggle={() => undefined} />);
			const box = host.querySelector<HTMLInputElement>("input")!;
			box.click();
			box.checked = true; // a browser that kept the native toggle
			await new Promise((r) => window.setTimeout(r, 5));
			expect(box.checked).toBe(false);
		});
	});
});
