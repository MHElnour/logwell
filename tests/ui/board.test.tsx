// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { makeReadOnly } from "../app/harness";
import { BOARD_MOVE_EVENT, routeBoardMove } from "../../src/ui/board/keys";
import { type AppMount, at, click, day, dragTo, mountApp, pressKey, releaseAt, settle, sidebarItem, taskOf, undoDepth } from "./app-helpers";
import { board, cardTitles, columnEl, columnTitles, item, modeButton, openBoard, stubBoardRects } from "./board-helpers";

// The board view and its drag. Today is 2026-10-01 (Europe/Berlin).

async function seed(m: AppMount) {
	const T = m.h.app.tasks;
	await T.create({ title: "Late", scheduled: day("2026-09-30") });
	const today = await T.create({ title: "Report", scheduled: at("2026-10-01", "19:00") });
	await T.create({ title: "Draft", parentId: today.task.id, scheduled: at("2026-10-01", "19:00") });
	await T.create({ title: "Review", parentId: today.task.id, scheduled: at("2026-10-01", "19:00") });
	await T.create({ title: "Lunch", scheduled: day("2026-10-01") });
	await T.create({ title: "Tomorrow A", scheduled: at("2026-10-02", "09:30") });
	await T.create({ title: "Tomorrow B", scheduled: day("2026-10-02") });
	await T.create({ title: "Inbox thing" });
	const done = await T.create({ title: "Finished", scheduled: day("2026-10-02") });
	await T.complete(done.task.id);
	// The just-completed task lingers among the open cards for a moment (useLingering).
	await new Promise((r) => setTimeout(r, 600));
	await settle();
}

describe("the List | Board switch", () => {
	it("#247: List/Board switch uses the shared .cp-segmented container and keeps aria-pressed and labels", async () => {
		const m = await mountApp();
		await seed(m);
		await settle();
		const seg = m.root.querySelector<HTMLElement>(".cp-tasks .cp-segmented")!;
		expect(seg).not.toBeNull();
		expect(seg.getAttribute("role")).toBe("group");
		expect(seg.hasAttribute("aria-label")).toBe(false);
		expect(document.getElementById(seg.getAttribute("aria-labelledby")!)?.textContent).toBe("Layout");
		const btns = [...seg.querySelectorAll<HTMLButtonElement>("button")];
		expect(btns.map((b) => b.textContent.trim())).toEqual(["List", "Board"]);
		expect(btns.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
		await click(btns[1]);
		expect(btns.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
	});

	it("is in Today, Upcoming, Inbox and lists, remembered per view, and absent in Tags, Completed and Trash", async () => {
		const m = await mountApp();
		await seed(m);
		await m.h.app.categories.create("Work", "briefcase");
		await m.h.app.tags.create("urgent", "red");
		await settle();
		const group = () => m.root.querySelector(".cp-tasks .cp-segmented");
		expect(modeButton(m.root, "List")!.getAttribute("aria-pressed")).toBe("true");
		expect(modeButton(m.root, "Board")!.getAttribute("aria-pressed")).toBe("false");
		expect(board(m.root)).toBeNull();
		await click(modeButton(m.root, "Board"));
		expect(board(m.root)).not.toBeNull();
		expect(modeButton(m.root, "Board")!.getAttribute("aria-pressed")).toBe("true");
		expect(m.root.querySelector(".cp-tasks .cp-task-list")).toBeNull();
		// Inbox keeps its own mode (the list).
		await click(sidebarItem(m.root, "Inbox"));
		expect(group()).not.toBeNull();
		expect(board(m.root)).toBeNull();
		await click(sidebarItem(m.root, "Today"));
		expect(board(m.root)).not.toBeNull();
		for (const name of ["Upcoming", "Work"]) {
			await click(sidebarItem(m.root, name));
			expect(group(), name).not.toBeNull();
		}
		for (const name of ["@urgent", "Completed", "Trash"]) {
			await click(sidebarItem(m.root, name.replace("@", "")));
			expect(group(), name).toBeNull();
		}
		// The mode survives a section switch.
		await click(sidebarItem(m.root, "Today"));
		await click(m.root.querySelector('.cp-mode-bar [aria-label="Calendar"]'));
		await click(m.root.querySelector('.cp-mode-bar [aria-label="Tasks"]'));
		expect(board(m.root)).not.toBeNull();
		await click(modeButton(m.root, "List"));
		expect(board(m.root)).toBeNull();
	});
});

describe("columns and cards", () => {
	it("Today has Overdue and Today; the board is built from the store", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Today");
		expect(columnTitles(m.root)).toEqual(["Overdue", "Today"]);
		expect(cardTitles(m.root, "overdue")).toEqual(["Late"]);
		expect(cardTitles(m.root, "today")).toEqual(["Report", "Lunch"]);
		expect(columnEl(m.root, "overdue").querySelector(".cp-board-add")).toBeNull();
		expect(columnEl(m.root, "today").querySelector(".cp-board-col-count")!.textContent).toBe("2");
		// The meta line: the date in color.
		expect(item(m.root, "Late").querySelector(".cp-meta-date.is-overdue")).not.toBeNull();
		// A card in the Today column says its time, not the day the column's heading already says.
		expect(item(m.root, "Report").querySelector(".cp-meta-date.is-today")!.textContent).toBe("19:00");
		expect(item(m.root, "Lunch").querySelector(".cp-meta-date")).toBeNull();
	});

	const parts = (el: Element) => [...el.children].map((c) => c.className.split(" ").find((x) => /^cp-(meta|board)-/.test(x)));

	it("#247: a card shows its tags, then its other marks in a row's order, then a foot with the list and the date", async () => {
		const m = await mountApp();
		const T = m.h.app.tasks;
		const work = await m.h.app.categories.create("Work", "briefcase");
		const calls = await m.h.app.tags.create("calls", "blue");
		const urgent = await m.h.app.tags.create("urgent", "red");
		const { task } = await T.create({
			title: "Plan the quarter",
			categoryId: work.id,
			tagKeys: [calls.key, urgent.key],
			scheduled: at("2026-10-01", "19:00"),
			deadline: day("2026-10-05"),
			plannedDurationMin: 90,
			urgent: true,
			important: true,
		});
		await T.create({ title: "Draft", parentId: task.id, scheduled: at("2026-10-01", "19:00") });
		m.h.notes.files.set("Plan.md", "x");
		await m.h.app.tasks.linkNote(task.id, "Plan.md");
		await settle();
		await openBoard(m, "Today");
		const card = item(m.root, "Plan the quarter");
		expect(parts(card)).toEqual(["cp-board-line", "cp-board-tags", "cp-board-marks", "cp-board-foot"]);
		for (const line of [...card.children].slice(1)) expect(line.classList.contains("cp-task-meta"), line.className).toBe(true);
		const [tags, marks, foot] = [".cp-board-tags", ".cp-board-marks", ".cp-board-foot"].map((c) => card.querySelector(c)!);
		expect([...tags!.children].map((c) => c.textContent)).toEqual(["@calls", "@urgent"]);
		expect(parts(marks!)).toEqual(["cp-meta-deadline", "cp-meta-subtasks", "cp-meta-note", "cp-meta-duration", "cp-meta-matrix"]);
		expect(parts(foot!)).toEqual(["cp-meta-list", "cp-meta-date"]);
		// One note mark, with no path tooltip.
		expect(marks!.querySelector(".cp-meta-note")!.hasAttribute("title")).toBe(false);
	});

	it.each<[string, { work: boolean; input: Partial<Parameters<AppMount["h"]["app"]["tasks"]["create"]>[0]> }, string, string[] | null]>([
		["a date only", { work: false, input: { scheduled: day("2026-10-20") } }, "Inbox", ["cp-meta-date"]],
		["a list only, its day named by the column", { work: true, input: { scheduled: day("2026-10-01") } }, "Today", ["cp-meta-list"]],
		["neither a list nor a date", { work: false, input: {} }, "Inbox", null],
		["a list and a date in the list's own view", { work: true, input: { scheduled: day("2026-10-20") } }, "Work", ["cp-meta-date"]],
		["a deadline only", { work: false, input: { deadline: day("2026-10-20") } }, "Inbox", ["cp-meta-date"]],
	])("#247: the card's foot with %s", async (_name, { work, input }, view, foot) => {
		const m = await mountApp();
		const list = await m.h.app.categories.create("Work", "briefcase");
		await m.h.app.tasks.create({ ...input, title: "Task", ...(work ? { categoryId: list.id } : {}) });
		await settle();
		await openBoard(m, view);
		const card = item(m.root, "Task");
		expect(parts(card)).toEqual(foot === null ? ["cp-board-line"] : ["cp-board-line", "cp-board-foot"]);
		if (foot !== null) expect(parts(card.querySelector(".cp-board-foot")!)).toEqual(foot);
		expect(card.querySelector(".cp-meta-date.is-deadline") !== null).toBe(input.deadline !== undefined);
	});

	it("#247: the title line is the checkbox and the title, with and without subtasks: there is no fold arrow", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Today");
		for (const title of ["Report", "Lunch", "Draft"]) {
			const [first, second, ...more] = [...item(m.root, title).querySelector(".cp-board-line")!.children];
			expect(first!.classList.contains("cp-task-checkbox"), title).toBe(true);
			expect(second!.classList.contains("cp-board-title"), title).toBe(true);
			expect(more, title).toEqual([]);
		}
		expect(board(m.root).querySelector("[aria-expanded]:not(.cp-completed-toggle)")).toBeNull();
	});

	it("#247: a nested subtask keeps one meta line with the date first", async () => {
		const m = await mountApp();
		const T = m.h.app.tasks;
		const tag = await m.h.app.tags.create("calls", "blue");
		const { task } = await T.create({ title: "Report", scheduled: at("2026-10-01", "19:00") });
		await T.create({ title: "Draft", parentId: task.id, scheduled: at("2026-10-01", "19:00"), tagKeys: [tag.key], plannedDurationMin: 30 });
		await settle();
		await openBoard(m, "Today");
		const sub = item(m.root, "Draft");
		expect(parts(sub)).toEqual(["cp-board-line", "cp-board-meta"]);
		expect(sub.querySelector(".cp-board-meta")!.classList.contains("cp-task-meta")).toBe(true);
		expect(parts(sub.querySelector(".cp-board-meta")!)).toEqual(["cp-meta-date", "cp-meta-tag", "cp-meta-duration"]);
	});

	it("a card in a day column shows only the time", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		expect(item(m.root, "Tomorrow A").querySelector(".cp-meta-date")!.textContent).toBe("09:30");
		expect(item(m.root, "Tomorrow B").querySelector(".cp-meta-date")).toBeNull();
		// The Inbox board has no day columns: the full date stays.
		await click(sidebarItem(m.root, "Inbox"));
		await click(modeButton(m.root, "Board"));
		expect(item(m.root, "Tomorrow B").querySelector(".cp-meta-date")!.textContent).toBe("Tomorrow");
	});

	it("#125: ticking the only overdue card keeps it and the Overdue column in place during its check animation", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Today");
		await m.h.app.tasks.complete(taskOf(m, "Late").id);
		await settle();
		expect(columnTitles(m.root)).toEqual(["Overdue", "Today"]);
		expect(cardTitles(m.root, "overdue")).toEqual(["Late"]);
		expect(cardTitles(m.root, "today")).toEqual(["Report", "Lunch"]);
		await new Promise((r) => setTimeout(r, 600));
		await settle();
		expect(columnTitles(m.root)).toEqual(["Today"]);
	});

	it("Upcoming has one column per day from tomorrow, empty days included, and Inbox has No section", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		const titles = columnTitles(m.root);
		expect(titles[0]).toBe("Tomorrow");
		expect(titles[1]).toBe("Sat, Oct 3");
		expect(titles).toHaveLength(14);
		expect(cardTitles(m.root, "2026-10-02")).toEqual(["Tomorrow A", "Tomorrow B"]);
		expect(cardTitles(m.root, "2026-10-03")).toEqual([]);
		expect(columnEl(m.root, "2026-10-03").querySelector(".cp-board-empty")).not.toBeNull();
		expect(item(m.root, "Tomorrow A").querySelector(".cp-meta-date.is-tomorrow")).not.toBeNull();
		await click(sidebarItem(m.root, "Inbox"));
		await click(modeButton(m.root, "Board"));
		expect(columnTitles(m.root)).toEqual(["No section"]);
		expect(cardTitles(m.root, "none")).toContain("Inbox thing");
	});

	it("#247: nests subtasks in the parent's card, always shown, and shows each column's Completed group", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Today");
		const card = item(m.root, "Report").closest<HTMLElement>(".cp-board-card")!;
		expect([...card.querySelectorAll(".cp-board-item.is-sub .cp-board-title")].map((e) => e.textContent.trim())).toEqual(["Draft", "Review"]);
		expect(card.querySelectorAll(".cp-board-item.is-sub .cp-task-checkbox")).toHaveLength(2);
		expect(item(m.root, "Report").querySelector(".cp-meta-subtasks")!.textContent).toBe("0/2 subtasks");
		// Selecting a card opens the details, as from a row.
		await click(item(m.root, "Lunch"));
		expect(m.root.querySelector<HTMLTextAreaElement>(".cp-tasks .cp-details-title")?.value).toBe("Lunch");
		// The Completed group is collapsed with its count.
		await click(sidebarItem(m.root, "Upcoming"));
		await click(modeButton(m.root, "Board"));
		const toggle = columnEl(m.root, "2026-10-02").querySelector<HTMLButtonElement>(".cp-completed-toggle")!;
		expect(toggle.textContent.trim()).toBe("Completed · 1");
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		await click(toggle);
		expect(columnEl(m.root, "2026-10-02").querySelector(".cp-completed-group .cp-task-row")).not.toBeNull();
	});

	it("a column's + opens Quick Add on that day and in that list", async () => {
		const m = await mountApp();
		await seed(m);
		const calls: unknown[] = [];
		m.host.quickAdd = (p?: unknown) => void calls.push(p);
		await openBoard(m, "Upcoming");
		await click(columnEl(m.root, "2026-10-03").querySelector(".cp-board-add"));
		expect(calls.at(-1)).toMatchObject({ date: "2026-10-03" });
		await click(sidebarItem(m.root, "Inbox"));
		await click(modeButton(m.root, "Board"));
		await click(columnEl(m.root, "none").querySelector(".cp-board-add"));
		expect(calls.at(-1)).toMatchObject({ date: null });
	});

	it("one icon per meaning: a card with only a deadline shows the alarm clock", async () => {
		const m = await mountApp();
		await m.h.app.tasks.create({ title: "Pay rent", deadline: day("2026-10-20") });
		await settle();
		await openBoard(m, "Inbox");
		expect(item(m.root, "Pay rent").querySelector(".cp-meta-date [data-icon]")?.getAttribute("data-icon")).toBe("alarm-clock");
	});

	it("#247: a card without marks has no foot, and selection marks the card for a parent or the subtask row alone", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Inbox");
		// Inbox hides the list mark; a bare task has no marks and therefore no meta foot.
		expect(item(m.root, "Inbox thing").querySelector(".cp-task-meta")).toBeNull();
		// A task with a date has the foot.
		expect(item(m.root, "Tomorrow A").querySelector(".cp-board-foot.cp-task-meta")).not.toBeNull();
		// Selecting a parent card marks the card box and its item; selecting a nested subtask marks only the subtask item.
		await openBoard(m, "Today");
		const parentItem = item(m.root, "Report");
		const parentCard = parentItem.closest<HTMLElement>(".cp-board-card")!;
		const subItem = item(m.root, "Draft");
		await click(parentItem);
		expect(parentCard.classList.contains("is-selected")).toBe(true);
		expect(parentItem.classList.contains("is-selected")).toBe(true);
		expect(subItem.classList.contains("is-selected")).toBe(false);
		await click(subItem);
		expect(parentCard.classList.contains("is-selected")).toBe(false);
		expect(parentItem.classList.contains("is-selected")).toBe(false);
		expect(subItem.classList.contains("is-selected")).toBe(true);
	});
});

describe("drag", () => {
	it("moves a card to another day: same id, new date, time kept, placed, one undo entry, an Undo notice", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		const rects = stubBoardRects(m.root);
		const a = taskOf(m, "Tomorrow A");
		const before = undoDepth(m);
		// Drop in the empty Oct 3 column.
		await dragTo(item(m.root, "Tomorrow A"), rects.card("Tomorrow A"), rects.columns["2026-10-03"]!);
		const moved = m.h.app.store.state.tasks.get(a.id)!;
		expect(moved.scheduled).toEqual(at("2026-10-03", "09:30"));
		expect(undoDepth(m)).toBe(before + 1);
		expect(m.h.app.store.undoLabel).toBe("Move task");
		expect(m.host.messages.at(-1)).toBe('Moved "Tomorrow A" to Sat, Oct 3.');
		expect(cardTitles(m.root, "2026-10-03")).toEqual(["Tomorrow A"]);
		await m.h.app.store.undo();
		expect(m.h.app.store.state.tasks.get(a.id)!.scheduled).toEqual(at("2026-10-02", "09:30"));
	});

	it("places the card at its drop position within a column (the same day: no date change)", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		const rects = stubBoardRects(m.root);
		const a = taskOf(m, "Tomorrow A");
		const dated = a.scheduled;
		// Below the middle of Tomorrow B: A goes last.
		await dragTo(item(m.root, "Tomorrow A"), rects.card("Tomorrow A"), { x: 150, y: 50 + 60 + 50 });
		expect(cardTitles(m.root, "2026-10-02")).toEqual(["Tomorrow B", "Tomorrow A"]);
		expect(m.h.app.store.state.tasks.get(a.id)!.scheduled).toEqual(dated);
		expect(m.host.messages.at(-1)).toBe('Moved "Tomorrow A".');
	});

	it("moves a card from Overdue to Today and keeps its place order", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Today");
		const rects = stubBoardRects(m.root);
		await dragTo(item(m.root, "Late"), rects.card("Late"), { x: 450, y: 700 });
		expect(taskOf(m, "Late").scheduled).toEqual(day("2026-10-01"));
		expect(cardTitles(m.root, "today")).toEqual(["Report", "Lunch", "Late"]);
		expect(columnTitles(m.root)).toEqual(["Today"]);
	});

	it("refuses a drop on Overdue", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Today");
		const rects = stubBoardRects(m.root);
		const before = undoDepth(m);
		await dragTo(item(m.root, "Lunch"), rects.card("Lunch"), { x: 150, y: 400 });
		expect(taskOf(m, "Lunch").scheduled).toEqual(day("2026-10-01"));
		expect(undoDepth(m)).toBe(before);
		expect(m.host.messages.some((x) => x.startsWith("Moved"))).toBe(false);
	});

	it("refuses a nested subtask dropped on another column, and reorders it among its siblings", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		// A parent with two subtasks on Oct 4.
		const p = await m.h.app.tasks.create({ title: "Parent", scheduled: day("2026-10-04") });
		await m.h.app.tasks.create({ title: "Sub one", parentId: p.task.id, scheduled: day("2026-10-04") });
		await m.h.app.tasks.create({ title: "Sub two", parentId: p.task.id, scheduled: day("2026-10-04") });
		await settle();
		const rects = stubBoardRects(m.root);
		const one = taskOf(m, "Sub one");
		const before = undoDepth(m);
		await dragTo(item(m.root, "Sub one"), rects.card("Sub one"), rects.columns["2026-10-05"]!);
		expect(taskOf(m, "Sub one").scheduled).toEqual(day("2026-10-04"));
		expect(undoDepth(m)).toBe(before);
		// Within the card: below Sub two.
		const two = rects.card("Sub two");
		await dragTo(item(m.root, "Sub one"), rects.card("Sub one"), { x: two.x, y: two.y + 15 });
		const subs = [...columnEl(m.root, "2026-10-04").querySelectorAll(".cp-board-item.is-sub .cp-board-title")].map((e) => e.textContent.trim());
		expect(subs).toEqual(["Sub two", "Sub one"]);
		expect(m.h.app.store.state.tasks.get(one.id)!.scheduled).toEqual(day("2026-10-04"));
		expect(undoDepth(m)).toBe(before + 1);
	});

	it("Escape cancels the drag", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		const rects = stubBoardRects(m.root);
		const before = undoDepth(m);
		await dragTo(item(m.root, "Tomorrow A"), rects.card("Tomorrow A"), rects.columns["2026-10-03"]!, false);
		expect(board(m.root).querySelector(".cp-board-ghost")).not.toBeNull();
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		await settle();
		expect(board(m.root).querySelector(".cp-board-ghost")).toBeNull();
		await releaseAt(item(m.root, "Tomorrow A"), rects.columns["2026-10-03"]!);
		expect(taskOf(m, "Tomorrow A").scheduled).toEqual(at("2026-10-02", "09:30"));
		expect(undoDepth(m)).toBe(before);
	});

	it("a short press is a click that opens the details", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		const el = item(m.root, "Tomorrow B");
		const down = (type: string, x: number, y: number) =>
			el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
		down("pointerdown", 100, 100);
		down("pointermove", 101, 101);
		down("pointerup", 101, 101);
		await click(el);
		expect(board(m.root).querySelector(".cp-board-ghost")).toBeNull();
		expect(m.root.querySelector<HTMLTextAreaElement>(".cp-tasks .cp-details-title")?.value).toBe("Tomorrow B");
	});

	it("under another sort a card can change day but is not placed", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		const a = taskOf(m, "Tomorrow A");
		const keyBefore = a.sortKey;
		// Same day, other sort: nothing happens.
		m.host.menus.length = 0;
		await click(m.root.querySelector('.cp-tasks [aria-label="View options"]'));
		const sort = m.host.menus.at(-1)!.flatMap((i) => (i === "separator" ? [] : [i])).find((i) => i.title === "Sort: by priority");
		expect(sort).toBeDefined();
		sort!.run();
		await settle();
		const r2 = stubBoardRects(m.root);
		await dragTo(item(m.root, "Tomorrow A"), r2.card("Tomorrow A"), r2.columns["2026-10-03"]!);
		expect(m.h.app.store.state.tasks.get(a.id)!.scheduled).toEqual(at("2026-10-03", "09:30"));
		expect(m.h.app.store.state.tasks.get(a.id)!.sortKey).toBe(keyBefore);
	});
});

describe("Alt+Arrow", () => {
	it("Alt+Right moves a card to the next day column, focus stays on it, and Alt+Left back", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		const a = taskOf(m, "Tomorrow A");
		item(m.root, "Tomorrow A").focus();
		await pressKey(item(m.root, "Tomorrow A"), "ArrowRight", { altKey: true });
		expect(m.h.app.store.state.tasks.get(a.id)!.scheduled).toEqual(at("2026-10-03", "09:30"));
		expect(cardTitles(m.root, "2026-10-03")).toEqual(["Tomorrow A"]);
		expect(document.activeElement).toBe(item(m.root, "Tomorrow A"));
		expect(board(m.root).querySelector('[role="status"]')!.textContent).toContain("Sat, Oct 3");
		await pressKey(document.activeElement!, "ArrowLeft", { altKey: true });
		expect(m.h.app.store.state.tasks.get(a.id)!.scheduled).toEqual(at("2026-10-02", "09:30"));
		expect(document.activeElement).toBe(item(m.root, "Tomorrow A"));
	});

	it("Alt+Down reorders one place and keeps focus; Alt+Left in Today does not enter Overdue", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		item(m.root, "Tomorrow A").focus();
		await pressKey(item(m.root, "Tomorrow A"), "ArrowDown", { altKey: true });
		expect(cardTitles(m.root, "2026-10-02")).toEqual(["Tomorrow B", "Tomorrow A"]);
		expect(document.activeElement).toBe(item(m.root, "Tomorrow A"));
		await click(sidebarItem(m.root, "Today"));
		await click(modeButton(m.root, "Board"));
		item(m.root, "Lunch").focus();
		const before = undoDepth(m);
		await pressKey(item(m.root, "Lunch"), "ArrowLeft", { altKey: true });
		expect(undoDepth(m)).toBe(before);
		expect(cardTitles(m.root, "overdue")).toEqual(["Late"]);
	});

	it("the view's Scope route sends the key to the focused card, and ignores a focus elsewhere", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		const a = taskOf(m, "Tomorrow A");
		const evt = () => new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, cancelable: true });
		const outside = document.createElement("button");
		document.body.appendChild(outside);
		outside.focus();
		expect(routeBoardMove(m.root, evt())).toBe(false);
		outside.remove();
		item(m.root, "Tomorrow A").focus();
		expect(BOARD_MOVE_EVENT).toBe("cp-board-move");
		expect(routeBoardMove(m.root, evt())).toBe(true);
		await settle();
		expect(m.h.app.store.state.tasks.get(a.id)!.scheduled).toEqual(at("2026-10-03", "09:30"));
		expect(document.activeElement).toBe(item(m.root, "Tomorrow A"));
	});
});

describe("read-only, DST gaps, sort and Alt+Arrow on the board", () => {
	const sortByPriority = async (m: AppMount) => {
		m.host.menus.length = 0;
		await click(m.root.querySelector('.cp-tasks [aria-label="View options"]'));
		m.host.menus.at(-1)!.flatMap((i) => (i === "separator" ? [] : [i])).find((i) => i.title === "Sort: by priority")!.run();
		await settle();
	};

	it("read-only: a drag and Alt+Arrow change nothing", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		await makeReadOnly(m.h);
		m.h.app.store.notifyStatus();
		await settle();
		const rects = stubBoardRects(m.root);
		const a = taskOf(m, "Tomorrow A");
		const place = vi.spyOn(m.h.app.tasks, "place");
		const update = vi.spyOn(m.h.app.tasks, "update");
		await dragTo(item(m.root, "Tomorrow A"), rects.card("Tomorrow A"), rects.columns["2026-10-03"]!, false);
		expect(board(m.root).querySelector(".cp-board-ghost")).toBeNull();
		await releaseAt(item(m.root, "Tomorrow A"), rects.columns["2026-10-03"]!);
		item(m.root, "Tomorrow A").focus();
		await pressKey(item(m.root, "Tomorrow A"), "ArrowRight", { altKey: true });
		await pressKey(item(m.root, "Tomorrow A"), "ArrowDown", { altKey: true });
		expect(place).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
		expect(m.h.app.store.state.tasks.get(a.id)).toBe(a);
	});

	it("a drop into a DST gap day shows the warning", async () => {
		const m = await mountApp();
		m.h.clock.set("2026-03-27T08:00:00Z");
		await m.rerender();
		await m.h.app.tasks.create({ title: "Spring", scheduled: at("2026-03-30", "02:30") });
		await settle();
		await openBoard(m, "Upcoming");
		const rects = stubBoardRects(m.root);
		await dragTo(item(m.root, "Spring"), rects.card("Spring"), rects.columns["2026-03-29"]!);
		expect(taskOf(m, "Spring").scheduled).toEqual(at("2026-03-29", "03:30"));
		expect(m.host.messages).toContain("Adjusted for daylight saving");
	});

	it("under another sort a same-column drag draws no drop line; another column is only highlighted", async () => {
		const m = await mountApp();
		await seed(m);
		await openBoard(m, "Upcoming");
		await sortByPriority(m);
		const rects = stubBoardRects(m.root);
		await dragTo(item(m.root, "Tomorrow A"), rects.card("Tomorrow A"), { x: 150, y: 50 + 60 + 50 }, false);
		expect(board(m.root).querySelector(".is-drop-before, .is-drop-end")).toBeNull();
		await dragTo(item(m.root, "Tomorrow A"), rects.card("Tomorrow A"), rects.columns["2026-10-03"]!, false);
		expect(columnEl(m.root, "2026-10-03").classList.contains("is-drop-target")).toBe(true);
		expect(board(m.root).querySelector(".is-drop-before, .is-drop-end")).toBeNull();
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		await settle();
	});

	it("Alt+Arrow that cannot move reports false so the Scope lets Obsidian's key run", async () => {
		const m = await mountApp();
		await seed(m);
		const evt = (key: string) => new KeyboardEvent("keydown", { key, altKey: true, cancelable: true });
		await openBoard(m, "Inbox");
		item(m.root, "Inbox thing").focus();
		expect(routeBoardMove(m.root, evt("ArrowRight"))).toBe(false);
		expect(routeBoardMove(m.root, evt("ArrowLeft"))).toBe(false);
		await click(sidebarItem(m.root, "Upcoming"));
		await click(modeButton(m.root, "Board"));
		item(m.root, "Tomorrow A").focus();
		// Moving left from the first day column, and a refused target, do not act either.
		expect(routeBoardMove(m.root, evt("ArrowLeft"))).toBe(false);
		expect(routeBoardMove(m.root, evt("ArrowRight"))).toBe(true);
		await settle();
		await click(sidebarItem(m.root, "Today"));
		await click(modeButton(m.root, "Board"));
		item(m.root, "Lunch").focus();
		expect(routeBoardMove(m.root, evt("ArrowRight"))).toBe(false);
		expect(routeBoardMove(m.root, evt("ArrowLeft"))).toBe(false);
	});

	it("dropping an Overdue card with a past deadline on Today moves both dates and keeps each time", async () => {
		const m = await mountApp();
		await seed(m);
		await m.h.app.tasks.create({ title: "Both", scheduled: at("2026-09-30", "09:00"), deadline: at("2026-09-29", "17:00") });
		await m.h.app.tasks.create({ title: "Future deadline", scheduled: day("2026-09-30"), deadline: day("2026-10-05") });
		await settle();
		await openBoard(m, "Today");
		const rects = stubBoardRects(m.root);
		await dragTo(item(m.root, "Both"), rects.card("Both"), { x: 450, y: 700 });
		expect(taskOf(m, "Both").scheduled).toEqual(at("2026-10-01", "09:00"));
		expect(taskOf(m, "Both").deadline).toEqual(at("2026-10-01", "17:00"));
		expect(cardTitles(m.root, "today")).toContain("Both");
		const r2 = stubBoardRects(m.root);
		await dragTo(item(m.root, "Future deadline"), r2.card("Future deadline"), { x: 450, y: 700 });
		expect(taskOf(m, "Future deadline").scheduled).toEqual(day("2026-10-01"));
		expect(taskOf(m, "Future deadline").deadline).toEqual(day("2026-10-05"));
	});
});
