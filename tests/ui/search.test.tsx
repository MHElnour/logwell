// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type AppMount, byLabel, choose, click, day, fakeTimers, filterCard, filterPill, labelledBy, mountApp, openChoice, popDay, pressFocused, pressKey, q, qa, settle, text, typeInto } from "./app-helpers";
import { input as habitInput } from "./habits-helpers";

// Search's "Also search description notes" reads linked notes only while Search is shown: when the query or
// the toggle changes, when the set of tasks with notes or their paths changes, when a linked note changes
// in the vault (that note only), and once when Search is shown again. Results never use an earlier query's matches.


/** Past the 300 ms typing delay and the scan that follows it. */
const afterDelay = async () => {
	await vi.advanceTimersByTimeAsync(350);
	await settle();
};

const resultTitles = (m: AppMount) => [...m.root.querySelectorAll(".cp-search .cp-task-row")].map((r) => r.textContent ?? "");
const searchBox = (m: AppMount) => m.root.querySelector<HTMLInputElement>('.cp-search-box input[type="search"]')!;

const type = (m: AppMount, text: string) => typeInto(searchBox(m), text);

async function openSearch(m: AppMount) {
	await click(m.root.querySelector('.cp-mode-bar [aria-label="Search"]'));
}
async function openTasks(m: AppMount) {
	await click(m.root.querySelector('.cp-mode-bar [aria-label="Tasks"]'));
}

/** Makes every note read wait until it is released, so a scan can be held half way. Reads are still recorded in `reads`. */
function holdReads(m: AppMount) {
	const notes = m.h.notes;
	const waiting: (() => void)[] = [];
	let holding = true;
	notes.read = async (path: string) => {
		notes.reads.push(path);
		if (holding) await new Promise<void>((resolve) => waiting.push(resolve));
		return notes.files.get(path) ?? null;
	};
	return {
		get waiting() {
			return waiting.length;
		},
		/** Lets the oldest waiting read finish. */
		async releaseOne() {
			waiting.shift()?.();
			await settle();
		},
		/** Lets every read finish, also the ones that start after a release. */
		async releaseAll() {
			holding = false;
			for (const r of waiting.splice(0)) r();
			await settle();
		},
	};
}

const sleep = async (ms: number) => {
	await vi.advanceTimersByTimeAsync(ms);
	await settle();
};

/** Alpha links a.md (has the needle), Beta links b.md (does not), Gamma has no note. Search is open with the toggle on. */
async function setup() {
	const m = await mountApp();
	m.h.notes.files.set("a.md", "text with the needle inside");
	m.h.notes.files.set("b.md", "other stuff");
	m.h.notes.files.set("c.md", "another needle");
	const alpha = (await m.h.app.tasks.create({ title: "Alpha", notePath: "a.md" })).task;
	const beta = (await m.h.app.tasks.create({ title: "Beta", notePath: "b.md" })).task;
	const gamma = (await m.h.app.tasks.create({ title: "Gamma" })).task;
	await openSearch(m);
	const toggle = m.root.querySelector<HTMLInputElement>('.cp-search-box input[type="checkbox"]')!;
	toggle.checked = true;
	toggle.dispatchEvent(new Event("change", { bubbles: true }));
	await settle();
	await type(m, "needle");
	await afterDelay();
	expect(resultTitles(m)).toEqual([expect.stringContaining("Alpha")]);
	m.h.notes.reads.length = 0;
	return { m, alpha, beta, gamma };
}

describe("#16: Search note reads", () => {
	beforeEach(fakeTimers);

	it("a habit check-in, a list rename and a title edit read no note", async () => {
		const { m, alpha, gamma } = await setup();
		const cat = await m.h.app.categories.create("Home");
		const habit = await m.h.app.habits.create(habitInput({ name: "Walk" }));
		await m.h.app.habits.add(habit.id, "2026-10-01", 5);
		await m.h.app.categories.update(cat.id, { name: "House" });
		await m.h.app.tasks.update(gamma.id, { title: "Gamma 2" });
		await m.h.app.tasks.update(alpha.id, { title: "Alpha 2" });
		await afterDelay();
		expect(m.h.notes.reads).toEqual([]);
		expect(resultTitles(m)).toEqual([expect.stringContaining("Alpha 2")]);
	});

	it("a task that gets another note path causes one full scan of the new set, and no scan after an unrelated commit", async () => {
		const { m, beta, gamma } = await setup();
		await m.h.app.tasks.linkNote(beta.id, "c.md");
		await afterDelay();
		expect([...m.h.notes.reads].sort()).toEqual(["a.md", "c.md"]);
		expect(resultTitles(m).some((t) => t.includes("Beta"))).toBe(true);
		m.h.notes.reads.length = 0;
		await m.h.app.tasks.update(gamma.id, { title: "Gamma 2" });
		await afterDelay();
		expect(m.h.notes.reads).toEqual([]);
	});

	it("a change of a linked note reads exactly that note and updates the match", async () => {
		const { m } = await setup();
		m.h.notes.files.set("b.md", "now with the needle");
		m.host.noteEvents.emit("note", "b.md");
		await settle();
		expect(m.h.notes.reads).toEqual(["b.md"]);
		expect(resultTitles(m).some((t) => t.includes("Beta"))).toBe(true);

		m.h.notes.files.set("a.md", "gone");
		m.host.noteEvents.emit("note", "a.md");
		await settle();
		expect(m.h.notes.reads).toEqual(["b.md", "a.md"]);
		expect(resultTitles(m).some((t) => t.includes("Alpha"))).toBe(false);
	});

	it("a change of a note no task links, or of the database file, reads nothing; a linked one reads exactly that note", async () => {
		const { m, gamma } = await setup();
		m.host.noteEvents.emit("note", "elsewhere.md");
		m.host.noteEvents.emit("note", "tasks.cpbase");
		await settle();
		expect(m.h.notes.reads).toEqual([]);
		m.host.noteEvents.emit("note", "a.md");
		await settle();
		expect(m.h.notes.reads).toEqual(["a.md"]);
		await m.h.app.tasks.update(gamma.id, { title: "Gamma 2" });
		await afterDelay();
		expect(m.h.notes.reads).toEqual(["a.md"]);
	});

	it("while another page is shown nothing is read; coming back does one scan", async () => {
		const { m, gamma } = await setup();
		await openTasks(m);
		await m.h.app.tasks.update(gamma.id, { title: "Gamma 2" });
		m.host.noteEvents.emit("note", "a.md");
		await m.h.app.tasks.linkNote(gamma.id, "c.md");
		await afterDelay();
		expect(m.h.notes.reads).toEqual([]);
		await openSearch(m);
		await afterDelay();
		expect([...m.h.notes.reads].sort()).toEqual(["a.md", "b.md", "c.md"]);
		m.h.notes.reads.length = 0;
		await openTasks(m);
		await openSearch(m);
		await afterDelay();
		expect(m.h.notes.reads.length).toBe(3);
	});

	it("a new query never shows the matches of the old one", async () => {
		const { m } = await setup();
		await type(m, "other");
		// Before the scan of the new query finishes, the old query's note matches are gone.
		expect(resultTitles(m)).toEqual([]);
		await afterDelay();
		expect(resultTitles(m)).toEqual([expect.stringContaining("Beta")]);
	});

	it("a note event before the scan starts changes nothing; a burst during the scan does not restart it, and the note is read once afterwards", async () => {
		const { m } = await setup();
		const held = holdReads(m);
		await type(m, "stuff");
		m.host.noteEvents.emit("note", "b.md");
		await sleep(100);
		// The scan has not started; it reads that note anyway.
		expect(m.h.notes.reads).toEqual([]);
		await sleep(300);
		await settle();
		expect(m.h.notes.reads).toEqual(["a.md"]);
		for (let i = 0; i < 10; i++) m.host.noteEvents.emit("note", "b.md");
		await sleep(400);
		await settle();
		// A restarted scan would have read a.md again.
		expect(m.h.notes.reads).toEqual(["a.md"]);
		await held.releaseOne();
		expect(m.h.notes.reads).toEqual(["a.md", "b.md"]);
		await held.releaseOne();
		// The scan is done; the note that changed meanwhile is read again, once.
		expect(m.h.notes.reads).toEqual(["a.md", "b.md", "b.md"]);
		await held.releaseAll();
		expect(m.h.notes.reads).toEqual(["a.md", "b.md", "b.md"]);
		expect(resultTitles(m)).toEqual([expect.stringContaining("Beta")]);
	});

	it("leaving Search or closing the app with a scan in flight stops the reads and shows nothing from it", async () => {
		const { m } = await setup();
		const held = holdReads(m);
		await type(m, "stuff");
		await sleep(350);
		expect(m.h.notes.reads).toEqual(["a.md"]);
		await openTasks(m);
		await held.releaseAll();
		await sleep(50);
		expect(m.h.notes.reads).toEqual(["a.md"]);
		expect(resultTitles(m).some((t) => t.includes("Beta"))).toBe(false);

		await openSearch(m);
		await sleep(350);
		await settle();
		expect(m.h.notes.reads.length).toBeGreaterThan(1);
		const held2 = holdReads(m);
		await type(m, "needle");
		await sleep(350);
		const before = m.h.notes.reads.length;
		m.unmount();
		await held2.releaseAll();
		await sleep(50);
		expect(m.h.notes.reads.length).toBe(before);
	});

	it("a newer scan stops an older one, whose result is never shown", async () => {
		const { m } = await setup();
		const held = holdReads(m);
		await type(m, "stuff");
		await sleep(350);
		expect(m.h.notes.reads).toEqual(["a.md"]);
		await type(m, "needle");
		await held.releaseOne();
		// The older scan stops after the read in flight: b.md is not read, and Beta is not shown.
		expect(m.h.notes.reads).toEqual(["a.md"]);
		expect(resultTitles(m).some((t) => t.includes("Beta"))).toBe(false);
		await sleep(350);
		expect(m.h.notes.reads).toEqual(["a.md", "a.md"]);
		await held.releaseAll();
		expect(m.h.notes.reads).toEqual(["a.md", "a.md", "b.md"]);
		expect(resultTitles(m)).toEqual([expect.stringContaining("Alpha")]);
	});

	it("a renamed note: its old path is read once, the new path is read by the full scan", async () => {
		const { m } = await setup();
		m.h.notes.files.delete("b.md");
		m.h.notes.files.set("d.md", "moved, with the needle");
		m.host.noteEvents.emit("note", "b.md");
		m.host.noteEvents.emit("note", "d.md");
		await m.h.app.noteRenames.rewriteNotePaths("b.md", "d.md", false);
		await afterDelay();
		expect(m.h.notes.reads).toContain("d.md");
		expect(resultTitles(m).some((t) => t.includes("Beta"))).toBe(true);
	});

	it("a read error is reported once per scan", async () => {
		const { m } = await setup();
		m.h.notes.read = async () => {
			throw new Error("disk gone");
		};
		await type(m, "stuff");
		await afterDelay();
		expect(m.host.messages.filter((x) => x === "disk gone")).toHaveLength(1);
	});
});

describe("#247: Search layout and result rows", () => {
	it("places the description notes toggle and then the filter pills under the search input", async () => {
		const m = await mountApp();
		await openSearch(m);
		const controls = qa(m.root, ".cp-search-box input, .cp-search-box button");
		expect(controls.map((c) => c.getAttribute("aria-label") ?? labelledBy(c) ?? c.parentElement!.textContent)).toEqual([
			"Search tasks, lists and habits",
			"Also search description notes",
			"Lists, off",
			"Date, off",
			"Status, off",
			"Note, off",
			"Priority, off",
			"Matrix, off",
			"Sort by, off",
		]);
	});

	it("#247: renders found lists and habits as quiet rows with their icon and color, keeps Archived outside the button, and clicking still opens them", async () => {
		const m = await mountApp();
		await m.h.app.categories.create("Reading list", "book-open", "blue");
		const habit = await m.h.app.habits.create(habitInput({ name: "Read nightly", icon: "moon", color: "purple" }));
		await m.h.app.habits.archive(habit.id);
		await settle();
		await openSearch(m);
		await type(m, "read");

		const listRow = m.root.querySelector<HTMLButtonElement>(".cp-search-categories .cp-search-row")!;
		expect(listRow.classList.contains("cp-link-button")).toBe(false);
		expect(listRow.classList.contains("cp-hue-blue")).toBe(true);
		expect(listRow.querySelector(".cp-search-row-icon [data-icon]")?.getAttribute("data-icon")).toBe("book-open");

		const habitRow = m.root.querySelector<HTMLButtonElement>(".cp-search-habits .cp-search-row")!;
		expect(habitRow.classList.contains("cp-link-button")).toBe(false);
		expect(habitRow.classList.contains("cp-hue-purple")).toBe(true);
		expect(habitRow.querySelector(".cp-search-row-icon [data-icon]")?.getAttribute("data-icon")).toBe("moon");
		expect(habitRow.querySelector(".cp-search-tag")).toBeNull();
		expect(habitRow.parentElement!.querySelector(".cp-search-tag")?.textContent).toBe("Archived");

		await click(habitRow);
		expect(m.root.querySelector(".cp-habit-detail h3")?.textContent).toBe("Read nightly");

		await openSearch(m);
		await click(m.root.querySelector(".cp-search-categories .cp-search-row"));
		expect(m.root.querySelector(".cp-tasks .cp-main-title")?.textContent).toBe("Reading list");
	});

	it("the Completed group of mixed results says how many there are and shows them all, with no Show more", async () => {
		const m = await mountApp();
		await m.h.app.tasks.create({ title: "Pack boxes" });
		for (let i = 0; i < 25; i++) await m.h.app.tasks.complete((await m.h.app.tasks.create({ title: `Pack ${i}` })).task.id);
		await settle();
		await openSearch(m);
		await type(m, "pack");

		const group = () => m.root.querySelector(".cp-search .cp-completed-group")!;
		expect(group().querySelector(".cp-completed-toggle")!.textContent).toBe("Completed · 25");
		await click(group().querySelector(".cp-completed-toggle"));
		expect(group().querySelectorAll(".cp-task-row")).toHaveLength(25);
		expect(group().querySelector(".cp-completed-more")).toBeNull();
	});
});

/**
 * Search with "pay" typed and four tasks that each kind of filter tells apart; today is Thursday, October 1, 2026.
 * "Pay fee" is completed.
 */
async function setupFilters() {
	const m = await mountApp();
	const { tasks, tags, categories } = m.h.app;
	const home = await categories.create("Home");
	await tags.create("money");
	await tags.create("phone");
	await tasks.create({ title: "Pay tax", deadline: day("2026-10-20"), important: true });
	await tasks.create({ title: "Pay bill", priority: 3, tagKeys: ["money", "phone"], scheduled: day("2026-10-01"), urgent: true });
	await tasks.create({ title: "Pay rent", categoryId: home.id, priority: 1, tagKeys: ["money"], scheduled: day("2026-09-28"), urgent: true, important: true, notePath: "rent.md" });
	await tasks.complete((await tasks.create({ title: "Pay fee" })).task.id);
	await settle();
	await openSearch(m);
	await type(m, "pay");
	return m;
}

const ALL_OPEN = ["Pay bill", "Pay rent", "Pay tax"];
/** The titles of the results that are drawn: the open ones, or the completed ones when there is no other. */
const found = (m: AppMount) => qa(m.root, ".cp-search .cp-task-row .cp-task-title").map((t) => text(t));
const pillName = (m: AppMount, name: string) => labelledBy(filterPill(m.root, name));
const options = () => qa(document.body, ".cp-filter-bar [role=option]");
const option = (label: string) => options().find((o) => text(o) === label)!;
const selected = () => options().filter((o) => o.getAttribute("aria-selected") === "true").map((o) => text(o));

describe("Search filters", () => {
	it.each([
		["a list", "Lists", "Home", ["Pay rent"], "Lists, 1 selected"],
		["a tag", "Tags", "#phone", ["Pay bill"], "Tags, 1 selected"],
		["overdue", "Date", "Overdue", ["Pay rent"], "Date, Overdue"],
		["today", "Date", "Today", ["Pay bill"], "Date, Today"],
		["the next seven days", "Date", "Next 7 days", ["Pay bill"], "Date, Next 7 days"],
		["no date", "Date", "No date", ["Pay fee"], "Date, No date"],
		["open tasks", "Status", "Open", ALL_OPEN, "Status, Open"],
		["completed tasks", "Status", "Completed", ["Pay fee"], "Status, Completed"],
		["a description note", "Note", "Has a note", ["Pay rent"], "Note, Has a note"],
		["no description note", "Note", "No note", ["Pay bill", "Pay tax"], "Note, No note"],
		["a priority", "Priority", "High", ["Pay rent"], "Priority, 1 selected"],
		["a matrix quadrant", "Matrix", "Urgent, not important", ["Pay bill"], "Matrix, 1 selected"],
	])("narrows the results to %s through its pill", async (_kind, pill, label, titles, name) => {
		const m = await setupFilters();
		expect(found(m)).toEqual(ALL_OPEN);
		await choose(filterPill(m.root, pill), label);
		expect(found(m)).toEqual(titles);
		expect(pillName(m, pill)).toBe(name);
	});

	it("#381: names each pill without an aria-label, which Obsidian would show as a tooltip", async () => {
		const m = await setupFilters();
		expect(qa(m.root, ".cp-filter-bar .cp-filter-pill-main[aria-label]")).toEqual([]);
		expect(pillName(m, "Status")).toBe("Status, off");
		// The name's text stands inside the button only, so that it is read once.
		const pill = filterPill(m.root, "Status");
		const outside = pill.parentElement!.cloneNode(true) as HTMLElement;
		outside.querySelector("button")!.remove();
		expect(outside.textContent).not.toContain("Status, off");
	});

	it("sorts by priority through the Sort by pill", async () => {
		const m = await setupFilters();
		await choose(filterPill(m.root, "Sort by"), "Priority");
		expect(found(m)).toEqual(["Pay rent", "Pay bill", "Pay tax"]);
		expect(pillName(m, "Sort by")).toBe("Sort by, Priority");
	});

	it.each([
		["Lists", "Lists", ["Inbox", "Home"]],
		["Tags", "Tags", ["#money", "#phone"]],
		["Priority", "Priority", ["High", "Low"]],
		["Matrix", "Matrix", ["Important, not urgent", "Urgent, not important"]],
	])("keeps the card of %s open while picks tick and untick", async (pill, title, [one, two]) => {
		const m = await setupFilters();
		await openChoice(filterPill(m.root, pill));
		expect(labelledBy(filterCard(m.root)!)).toBe(title);
		expect(q(filterCard(m.root)!, "[role=listbox]").getAttribute("aria-multiselectable")).toBe("true");
		await click(option(one!));
		await click(option(two!));
		expect(selected()).toEqual([one, two]);
		expect(pillName(m, pill)).toBe(`${pill}, 2 selected`);
		await click(option(one!));
		await click(option(two!));
		expect(selected()).toEqual([]);
		expect(pillName(m, pill)).toBe(`${pill}, off`);
		expect(found(m)).toEqual(ALL_OPEN);
	});

	it.each([
		["Status", "Status", "Open"],
		["Note", "Description note", "No note"],
		["Sort by", "Sort by", "Priority"],
		["Date", "Date", "Today"],
	])("closes the card of %s on a pick and gives the focus back to the pill", async (pill, title, label) => {
		const m = await setupFilters();
		await openChoice(filterPill(m.root, pill));
		expect(labelledBy(filterCard(m.root)!)).toBe(title);
		option(label).focus();
		await click(option(label));
		expect(filterCard(m.root)).toBeNull();
		expect(document.activeElement).toBe(filterPill(m.root, pill));
	});

	it.each(["Lists", "Tags", "Date", "Status", "Note", "Priority", "Matrix", "Sort by"])(
		"opens %s with the down arrow, with no system control in its card, and Escape gives the focus back to the pill",
		async (name) => {
			const m = await setupFilters();
			const pill = filterPill(m.root, name);
			pill.focus();
			await pressKey(pill, "ArrowDown");
			const card = filterCard(m.root)!;
			expect(pill.getAttribute("aria-expanded")).toBe("true");
			expect(document.activeElement!.getAttribute("role")).toBe("option");
			expect(card.contains(document.activeElement)).toBe(true);
			expect(q(m.root, ".cp-search-box").querySelector('select, input[type="date"]')).toBeNull();
			await pressFocused("Escape");
			expect(filterCard(m.root)).toBeNull();
			expect(document.activeElement).toBe(pill);
		},
	);

	it("closes a card with a second click on its pill", async () => {
		const m = await setupFilters();
		await click(filterPill(m.root, "Lists"));
		await click(filterPill(m.root, "Lists"));
		expect(filterCard(m.root)).toBeNull();
	});

	it("narrows the results to the tasks without a priority with None, and unticks it again", async () => {
		const m = await setupFilters();
		await openChoice(filterPill(m.root, "Priority"));
		await click(option("None"));
		expect(found(m)).toEqual(["Pay tax"]);
		expect(pillName(m, "Priority")).toBe("Priority, 1 selected");
		await click(option("None"));
		expect(selected()).toEqual([]);
		expect(pillName(m, "Priority")).toBe("Priority, off");
		expect(found(m)).toEqual(ALL_OPEN);
	});

	it("matches any or all of the picked tags, as the switch in the Tags card says", async () => {
		const m = await setupFilters();
		await openChoice(filterPill(m.root, "Tags"));
		await click(option("#money"));
		await click(option("#phone"));
		expect(found(m)).toEqual(["Pay bill", "Pay rent"]);
		const match = (label: string) => qa(filterCard(m.root)!, ".cp-segmented button").find((b) => text(b) === label)!;
		expect(labelledBy(match("All").parentElement!)).toBe("Tag match");
		await click(match("All"));
		expect(match("All").getAttribute("aria-pressed")).toBe("true");
		expect(found(m)).toEqual(["Pay bill"]);
		await click(match("Any"));
		expect(found(m)).toEqual(["Pay bill", "Pay rent"]);
	});

	it("draws no Tags pill while there are no tags", async () => {
		const m = await mountApp();
		await openSearch(m);
		expect(filterPill(m.root, "Tags")).toBeUndefined();
	});

	it("resets every filter with Clear, keeps the sort and moves the focus to the first pill", async () => {
		const m = await setupFilters();
		const clear = () => byLabel(m.root, "Clear filters");
		expect(clear()).toBeNull();
		await choose(filterPill(m.root, "Sort by"), "Priority");
		// The sort is no filter.
		expect(clear()).toBeNull();
		await choose(filterPill(m.root, "Lists"), "Home");
		await choose(filterPill(m.root, "Status"), "Open");
		expect(text(clear())).toBe("Clear");
		// Above the search field in the page's order, as on the screen.
		expect(clear()!.compareDocumentPosition(searchBox(m)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		clear()!.focus();
		await click(clear());
		expect(clear()).toBeNull();
		expect(pillName(m, "Lists")).toBe("Lists, off");
		expect(pillName(m, "Status")).toBe("Status, off");
		expect(pillName(m, "Sort by")).toBe("Sort by, Priority");
		expect(found(m)).toEqual(["Pay rent", "Pay bill", "Pay tax"]);
		expect(document.activeElement).toBe(filterPill(m.root, "Lists"));
	});
});

describe("Search date range", () => {
	/** The date card on its range face, opened through the pill. */
	async function openRange(m: AppMount) {
		await choose(filterPill(m.root, "Date"), "Date range");
		return filterCard(m.root)!;
	}
	const end = (m: AppMount, name: "From" | "To") => qa(filterCard(m.root)!, ".cp-segmented button").find((b) => text(b).startsWith(`${name}:`))!;
	const ends = (m: AppMount) => qa(filterCard(m.root)!, ".cp-segmented button").map((b) => `${text(b)}${b.getAttribute("aria-pressed") === "true" ? " (set now)" : ""}`);
	const pickDay = (m: AppMount, date: string) => click(popDay(filterCard(m.root)!, date));
	const line = (m: AppMount) => q<HTMLInputElement>(filterCard(m.root)!, '[aria-label^="Type a date"]');
	const button = (m: AppMount, label: string) => qa(filterCard(m.root)!, "button").find((b) => text(b) === label)!;

	it("opens on today with the focus on it, From first, and the card stays open for the To", async () => {
		const m = await setupFilters();
		await openRange(m);
		expect(document.activeElement).toBe(popDay(filterCard(m.root)!, "2026-10-01"));
		expect(ends(m)).toEqual(["From: any (set now)", "To: any"]);
		expect(line(m).getAttribute("aria-label")).toBe("Type a date: From");
		expect(labelledBy(end(m, "From").parentElement!)).toBe("Which day");
		await pickDay(m, "2026-09-28");
		expect(ends(m)).toEqual(["From: Sep 28", "To: any (set now)"]);
		expect(line(m).getAttribute("aria-label")).toBe("Type a date: To");
		expect(document.activeElement).toBe(popDay(filterCard(m.root)!, "2026-09-28"));
	});

	it.each([
		["a From alone", [["From", "2026-10-01"]], ["Pay bill", "Pay tax"], "Date, From Thu, Oct 1"],
		["a To alone", [["To", "2026-09-28"]], ["Pay rent"], "Date, Until Mon, Sep 28"],
		["both ends", [["From", "2026-09-28"], ["To", "2026-10-01"]], ["Pay bill", "Pay rent"], "Date, Mon, Sep 28 – Thu, Oct 1"],
		["no end yet", [], ALL_OPEN, "Date, Date range"],
	] as const)("narrows the results to the range with %s", async (_case, picks, titles, name) => {
		const m = await setupFilters();
		await openRange(m);
		for (const [which, date] of picks) {
			await click(end(m, which));
			await pickDay(m, date);
		}
		expect(found(m)).toEqual(titles);
		expect(pillName(m, "Date")).toBe(name);
		await click(button(m, "OK"));
		expect(filterCard(m.root)).toBeNull();
		expect(document.activeElement).toBe(filterPill(m.root, "Date"));
		expect(pillName(m, "Date")).toBe(name);
	});

	it.each([
		["a date", "Oct 20", null, "Date, From Tue, Oct 20"],
		["a word for a day", "tomorrow", null, "Date, From Fri, Oct 2"],
		["a text that is no date", "soon", "This is not a date.", "Date, Date range"],
		["a date with a time", "Oct 20 5pm", "This date has no time.", "Date, Date range"],
	])("sets an end from %s typed in its line, and Enter closes only a good one", async (_case, typed, problem, name) => {
		const m = await setupFilters();
		await openRange(m);
		line(m).focus();
		await typeInto(line(m), typed);
		expect(pillName(m, "Date")).toBe(name);
		expect(line(m).getAttribute("aria-invalid")).toBe(String(problem !== null));
		expect(line(m).title).toBe(problem ?? "");
		await pressKey(line(m), "Enter");
		expect(filterCard(m.root) === null).toBe(problem === null);
	});

	it("empties an end when its line is emptied, and both with Clear", async () => {
		const m = await setupFilters();
		await openRange(m);
		await pickDay(m, "2026-09-28");
		await pickDay(m, "2026-10-01");
		await click(end(m, "From"));
		expect(line(m).value).toBe("Mon, Sep 28, 2026");
		await typeInto(line(m), "");
		expect(ends(m)).toEqual(["From: any (set now)", "To: Oct 1"]);
		await click(button(m, "Clear"));
		expect(ends(m)).toEqual(["From: any (set now)", "To: any"]);
		expect(found(m)).toEqual(ALL_OPEN);
		expect(filterCard(m.root)).not.toBeNull();
	});

	it("keeps From and To through a pick of Today and then Date range again", async () => {
		const m = await setupFilters();
		await openRange(m);
		await pickDay(m, "2026-09-28");
		await pickDay(m, "2026-10-01");
		await click(button(m, "Date range"));
		await click(option("Today"));
		expect(pillName(m, "Date")).toBe("Date, Today");
		await openRange(m);
		expect(ends(m).map((e) => e.replace(" (set now)", ""))).toEqual(["From: Sep 28", "To: Oct 1"]);
		expect(found(m)).toEqual(["Pay bill", "Pay rent"]);
	});

	it("sends a letter typed on a day of the month to the date line", async () => {
		const m = await setupFilters();
		await openRange(m);
		await pressFocused("t");
		expect(document.activeElement).toBe(line(m));
	});

	it("goes back to the choices with the focus on Date range, and opens on the range again", async () => {
		const m = await setupFilters();
		await openRange(m);
		await pickDay(m, "2026-09-28");
		const back = button(m, "Date range");
		back.focus();
		await click(back);
		expect(text(document.activeElement)).toBe("Date range");
		expect(selected()).toEqual(["Date range"]);
		await pressFocused("Escape");
		await click(filterPill(m.root, "Date"));
		expect(ends(m)).toEqual(["From: Sep 28", "To: any (set now)"]);
	});
});
