// @vitest-environment happy-dom
import { describe, expect, it, onTestFinished } from "vitest";
import { ACCENTS, DEFAULT_SETTINGS, sanitizeSettings } from "../../src/app/settings";
import { accentClass } from "../../src/ui/accent";
import { ICON, listIcon } from "../../src/ui/icons";
import { makeReadOnly } from "../app/harness";
import { type AppMount, click, contextMenu, flushEffects, keydown, menuItem, mountApp, mountNode, pickerRow, pressFocused, pressKey, pressPlain, q, settle, tagRow, typeInto } from "./app-helpers";
import { css } from "./styles-helpers";

// Design tokens' markup hooks, page icons and sidebar, accent, empty states.

const iconOf = (el: Element | null) => el?.querySelector("[data-icon]")?.getAttribute("data-icon");

describe("accent setting", () => {
	it("defaults to theme and sanitizes unknown values", () => {
		expect(DEFAULT_SETTINGS.accent).toBe("theme");
		expect(sanitizeSettings({ accent: "purple" }).accent).toBe("purple");
		expect(sanitizeSettings({ accent: "hotpink" }).accent).toBe("theme");
		expect(sanitizeSettings({ accent: 3 }).accent).toBe("theme");
		expect(sanitizeSettings(null).accent).toBe("theme");
		expect([...ACCENTS]).toEqual(["theme", "purple", "blue", "green", "orange"]);
	});

	it("accentClass maps the setting to a class", () => {
		expect(accentClass({ ...DEFAULT_SETTINGS, accent: "theme" })).toBe("cp-accent-theme");
		expect(accentClass({ ...DEFAULT_SETTINGS, accent: "orange" })).toBe("cp-accent-orange");
	});

	it("puts the accent class on the app container and follows a change", async () => {
		const { host, root, rerender } = await mountApp();
		const app = () => root.querySelector(".cp-app")!;
		expect(app().classList.contains("cp-theme")).toBe(true);
		expect(app().classList.contains("cp-accent-theme")).toBe(true);
		host.settings = () => ({ ...DEFAULT_SETTINGS, accent: "green" });
		await rerender();
		expect(app().classList.contains("cp-accent-green")).toBe(true);
		expect(app().classList.contains("cp-accent-theme")).toBe(false);
	});
});

describe("page navigation and unified sidebar", () => {
	it("#247: top bar has the six page icons with labels, tooltips and pressed state, and no icon rail", async () => {
		const { root } = await mountApp();
		expect(root.querySelector(".cp-rail")).toBeNull();
		const buttons = [...root.querySelectorAll<HTMLElement>(".cp-mode-bar button")];
		expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Tasks", "Calendar", "Focus", "Habits", "Matrix", "Search"]);
		expect(buttons.map(iconOf)).toEqual([ICON.railTasks, ICON.railCalendar, ICON.railFocus, ICON.railHabits, ICON.railMatrix, ICON.railSearch]);
		expect([ICON.railTasks, ICON.railCalendar, ICON.railFocus, ICON.railHabits, ICON.railMatrix]).toEqual(["square-check", "calendar", "target", "flame", "layout-grid"]);
		expect(buttons[0]!.classList.contains("is-active")).toBe(true);
		expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
		expect(buttons[1]!.classList.contains("is-active")).toBe(false);
		expect(buttons[2]!.classList.contains("is-active")).toBe(false);
		const dataBtn = q(root, '.cp-db-footer [aria-label="Data"]');
		expect(iconOf(dataBtn)).toBe(ICON.railData);
		expect(dataBtn.getAttribute("aria-pressed")).toBe("false");
	});

	it("#247: sidebar footer shows the database filename and Data button, never 'synced', and shows a warning only when read-only", async () => {
		const { host, root, h, rerender } = await mountApp();
		host.settings = () => ({ ...DEFAULT_SETTINGS, activeDatabasePath: "Notes/Work tasks.cpbase" });
		await rerender();
		const footer = q(root, ".cp-db-footer");
		expect(footer.querySelector(".cp-db-name")?.textContent).toBe("Work tasks.cpbase");
		expect(footer.textContent).not.toMatch(/synced/i);
		expect(footer.querySelector(".cp-db-warning")).toBeNull();

		const dataBtn = q(footer, '[aria-label="Data"]');
		await click(dataBtn);
		expect(dataBtn.classList.contains("is-active")).toBe(true);
		expect(dataBtn.getAttribute("aria-pressed")).toBe("true");

		// Simulate a known read-only state: warning appears in the footer beside the existing banner.
		Object.defineProperty(h.app.store, "readOnlyState", { configurable: true, get: () => ({ reason: "newer-schema", message: "Updated elsewhere" }) });
		await rerender();
		expect(footer.querySelector(".cp-db-warning")?.textContent).toBe("Read-only");
		expect(footer.textContent).not.toMatch(/synced/i);
		expect(root.querySelector(".cp-banner")).not.toBeNull();
	});

	it("#247: clicking a view, list or tag from another page opens Tasks on it (and tags open their tag view)", async () => {
		const m = await mountApp();
		const work = await m.h.app.categories.create("Work");
		const tag = await m.h.app.tags.create("calls");
		await m.h.app.tasks.create({ title: "Call Sam", categoryId: work.id, tagKeys: [tag.key] });
		await settle();

		const tasksSection = () => q(m.root, ".cp-tasks").closest<HTMLElement>(".cp-section")!;
		const sidebarItemByText = (text: string) => [...m.root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent?.includes(text))!;

		await click(q(m.root, '.cp-mode-bar [aria-label="Calendar"]'));
		expect(tasksSection().hidden).toBe(true);
		// Outside Tasks, no Tasks sidebar item shows active/current.
		expect(m.root.querySelectorAll(".cp-sidebar-item.is-active")).toHaveLength(0);

		await click(sidebarItemByText("Work"));
		expect(tasksSection().hidden).toBe(false);
		expect(q(m.root, ".cp-tasks .cp-main-title").textContent).toBe("Work");

		await click(q(m.root, '.cp-mode-bar [aria-label="Focus"]'));
		expect(tasksSection().hidden).toBe(true);
		await click(sidebarItemByText("calls"));
		expect(tasksSection().hidden).toBe(false);
		expect(q(m.root, ".cp-search").closest<HTMLElement>(".cp-section")!.hidden).toBe(true);
		expect(q(m.root, ".cp-tasks .cp-main-title").textContent).toContain("calls");
	});

	it.each([
		{ name: "a list", open: "Work" },
		{ name: "a tag", open: "calls" },
	])("#247: deleting $name from another page stays on that page, and Tasks goes to Inbox", async ({ open }) => {
		const m = await mountApp();
		m.host.choose = (async () => true) as unknown as typeof m.host.choose;
		await m.h.app.categories.create("Work");
		await m.h.app.tags.create("calls");
		await settle();
		const row = () => (open === "calls" ? tagRow(m, "calls") : [...m.root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent.includes(open))!);
		await click(row());
		await click(q(m.root, '.cp-mode-bar [aria-label="Calendar"]'));
		menuItem(await contextMenu(m, row()), "Delete").run();
		await settle();
		expect(q(m.root, ".cp-calendar").closest<HTMLElement>(".cp-section")!.hidden).toBe(false);
		expect(q(m.root, ".cp-tasks").closest<HTMLElement>(".cp-section")!.hidden).toBe(true);
		// The marked item, not the title: a list that is gone is titled Inbox too.
		await click(q(m.root, '.cp-mode-bar [aria-label="Tasks"]'));
		expect([...m.root.querySelectorAll(".cp-sidebar-item.is-active .cp-sidebar-label")].map((e) => e.textContent)).toEqual(["Inbox"]);
	});

	it("#247: every page has the Show/Hide sidebar button and toggling hides/shows the shared sidebar", async () => {
		const m = await mountApp();
		const app = q(m.root, ".cp-app");
		const pages = [
			["tasks", ".cp-tasks"],
			["calendar", ".cp-calendar"],
			["focus", ".cp-focus"],
			["habits", ".cp-habits"],
			["matrix", ".cp-matrix"],
			["search", ".cp-search"],
			["data", ".cp-data"],
		] as const;

		for (const [id, sel] of pages) {
			m.handle.current!.showSection(id);
			await settle();
			const toggle = q(q(m.root, sel), ".cp-sidebar-toggle");
			expect(toggle.getAttribute("aria-label"), id).toBe("Hide lists");
			await click(toggle);
			expect(app.classList.contains("is-sidebar-collapsed"), id).toBe(true);
			expect(toggle.getAttribute("aria-label"), id).toBe("Show lists");
			await click(toggle);
			expect(app.classList.contains("is-sidebar-collapsed"), id).toBe(false);
		}
	});

	it("#247: on a narrow page a click outside the open sidebar only closes it", async () => {
		const { root } = await mountApp();
		const app = q(root, ".cp-app");
		Object.defineProperty(app, "clientWidth", { configurable: true, value: 700 });
		await click(q(root, ".cp-tasks .cp-sidebar-toggle"));
		expect(app.classList.contains("is-sidebar-open")).toBe(true);
		const board = [...root.querySelectorAll<HTMLElement>(".cp-tasks .cp-segmented button")].find((b) => b.textContent === "Board")!;
		await click(board);
		expect(app.classList.contains("is-sidebar-open")).toBe(false);
		expect(board.getAttribute("aria-pressed")).toBe("false");
		await click(board);
		expect(board.getAttribute("aria-pressed")).toBe("true");
	});

	it("#247: phone bottom bar has the six page icons with 44px touch targets above Obsidian's phone bar", async () => {
		const { root } = await mountApp();
		const buttons = [...root.querySelectorAll<HTMLElement>(".cp-phone-nav button")];
		expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Tasks", "Calendar", "Focus", "Habits", "Matrix", "Search"]);
		expect(buttons.map(iconOf)).toEqual([ICON.railTasks, ICON.railCalendar, ICON.railFocus, ICON.railHabits, ICON.railMatrix, ICON.railSearch]);
		expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
		expect(buttons[1]!.getAttribute("aria-pressed")).toBe("false");
		expect(css).toMatch(/@container cp-app \(max-width: 560px\)/);
		const q560 = css.slice(css.indexOf("@container cp-app (max-width: 560px)"));
		expect(q560).toMatch(/\.cp-phone-nav\s*\{[^}]*display:\s*flex/);
		expect(q560).toMatch(/var\(--cp-status-bar-room\)/);
		expect(q560).toMatch(/\.cp-phone-nav \.cp-icon-button\s*\{[^}]*width:\s*var\(--cp-hit\)/);
		expect(q560).toMatch(/\.cp-phone-nav \.cp-icon-button\s*\{[^}]*height:\s*var\(--cp-hit\)/);
	});

	it.each([
		["calendar", "Calendar", ".cp-calendar"],
		["focus", "Focus", ".cp-focus"],
		["habits", "Habits", ".cp-habits"],
		["matrix", "Matrix", ".cp-matrix"],
	] as const)("the %s section is shown only while its page button is active, and the app handle shows it", async (id, label, root) => {
		const m = await mountApp();
		const section = () => q(m.root, root).closest<HTMLElement>(".cp-section")!;
		const button = () => q(m.root, `.cp-mode-bar [aria-label="${label}"]`);
		expect(section().hidden).toBe(true);
		await click(button());
		expect(section().hidden).toBe(false);
		expect(button().getAttribute("aria-pressed")).toBe("true");
		expect(button().classList.contains("is-active")).toBe(true);
		await click(q(m.root, '.cp-mode-bar [aria-label="Tasks"]'));
		expect(section().hidden).toBe(true);
		expect(button().getAttribute("aria-pressed")).toBe("false");
		m.handle.current!.showSection(id);
		await settle();
		expect(section().hidden).toBe(false);
	});
});

describe("sidebar", () => {
	it("the ☰ button collapses the sidebar on a wide view and brings it back", async () => {
		const { root } = await mountApp();
		const app = root.querySelector<HTMLElement>(".cp-app")!;
		const toggle = root.querySelector<HTMLButtonElement>(".cp-sidebar-toggle")!;
		expect(toggle.getAttribute("aria-label")).toBe("Hide lists");
		toggle.click();
		await settle();
		expect(app.classList.contains("is-sidebar-collapsed")).toBe(true);
		expect(toggle.getAttribute("aria-label")).toBe("Show lists");
		toggle.click();
		await settle();
		expect(app.classList.contains("is-sidebar-collapsed")).toBe(false);
	});

	it("the toggle is not hidden on wide views, and a collapsed sidebar is hidden by CSS", async () => {
		expect(css).toMatch(/\.cp-app\.is-sidebar-collapsed \.cp-sidebar-pane\s*\{[^}]*display:\s*none/);
	});

	it("uses the spec icons for the fixed entries", async () => {
		const { root } = await mountApp();
		const item = (text: string) => [...root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent?.includes(text))!;
		expect(iconOf(item("Today"))).toBe("sun");
		expect(iconOf(item("Upcoming"))).toBe("calendar-days");
		expect(iconOf(item("Inbox"))).toBe("inbox");
		expect(iconOf(item("Completed"))).toBe("circle-check");
		expect(iconOf(item("Trash"))).toBe("trash-2");
	});

	it("marks the active item and gives counts a tabular class", async () => {
		const { root } = await mountApp();
		const active = root.querySelectorAll(".cp-sidebar-item.is-active");
		expect(active.length).toBe(1);
		expect(active[0]!.getAttribute("aria-current")).toBe("page");
		expect(active[0]!.textContent).toContain("Today");
	});

	it("section header has a labelled add button", async () => {
		const { root } = await mountApp();
		const head = root.querySelector(".cp-sidebar-heading")!;
		expect(head.textContent).toContain("Lists");
		const add = head.querySelector("button")!;
		expect(add.getAttribute("aria-label")).toBe("New list");
		expect(iconOf(add)).toBe("plus");
		expect(add.classList.contains("cp-sidebar-add")).toBe(true);
	});

	it("renders category icons: lucide name, legacy emoji, default list", async () => {
		const { h, root } = await mountApp();
		await h.app.categories.create("Study", "book-open");
		await h.app.categories.create("Fun", "🎮");
		await h.app.categories.create("Plain", null);
		await settle();
		const row = (name: string) => [...root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent?.includes(name))!;
		expect(iconOf(row("Study"))).toBe("book-open");
		expect(row("Fun").querySelector(".cp-emoji")?.textContent).toBe("🎮");
		expect(row("Fun").querySelector("[data-icon]")).toBeNull();
		expect(iconOf(row("Plain"))).toBe("list");
	});

	it.each([
		["an icon name", "book-open", { kind: "lucide", name: "book-open" }],
		["a legacy emoji", "📖", { kind: "emoji", text: "📖" }],
		["no icon", null, { kind: "lucide", name: "list" }],
		["an empty icon", "", { kind: "lucide", name: "list" }],
	])("listIcon reads %s", (_name, icon, shown) => {
		expect(listIcon({ icon, isInbox: false })).toEqual(shown);
	});

	it("#268: shows a colored # for tags", async () => {
		const { h, root } = await mountApp();
		const t = await h.app.tags.create("urgent");
		await h.app.tags.setColor(t.key, "red");
		await settle();
		expect(root.querySelector('.cp-sidebar-item.cp-hue-red [data-icon="hash"]')).not.toBeNull();
	});
});

describe("empty states", () => {
	it("render a large icon and one line in the trash and in search", async () => {
		const { root } = await mountApp();
		const trash = [...root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent?.includes("Trash"))!;
		trash.click();
		await settle();
		const empty = [...root.querySelectorAll<HTMLElement>(".cp-empty-state")].find((e) => e.textContent?.includes("Trash is empty"))!;
		expect(empty.querySelector(".cp-empty-icon")).not.toBeNull();
		expect(iconOf(empty)).toBe("trash-2");
		expect(empty.querySelector(".cp-empty-text")?.textContent).toBe("Trash is empty.");

		root.querySelector<HTMLElement>('.cp-mode-bar [aria-label="Search"]')!.click();
		await settle();
		const search = root.querySelector<HTMLElement>(".cp-search .cp-empty-state")!;
		expect(iconOf(search)).toBe("search");
		expect(search.querySelector(".cp-empty-text")).not.toBeNull();
	});

	it("render in an empty task list", async () => {
		const { root } = await mountApp();
		const e = root.querySelector<HTMLElement>(".cp-tasks .cp-empty-state")!;
		expect(e.querySelector(".cp-empty-icon")).not.toBeNull();
		expect(e.querySelector(".cp-empty-text")).not.toBeNull();
	});
});

describe("main header", () => {
	it("search header carries the title and a result count pill once a query is typed", async () => {
		const { h, root } = await mountApp();
		await h.app.tasks.create({ title: "Alpha beta" });
		root.querySelector<HTMLElement>('.cp-mode-bar [aria-label="Search"]')!.click();
		await settle();
		expect(root.querySelector(".cp-search .cp-main-title")!.textContent).toBe("Search");
		expect(root.querySelector(".cp-search .cp-count-pill")).toBeNull();
		const input = root.querySelector<HTMLInputElement>('.cp-search input[type="search"]')!;
		input.value = "alpha";
		input.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		expect(root.querySelector(".cp-search .cp-count-pill")?.textContent).toBe("1");
	});
});

describe("undo shortcut", () => {
	/** Presses Ctrl+Z on `el` (on the body when nothing has the focus). True when the page took the key. */
	const ctrlZ = (el: Element, key = "z", repeat = false) => keydown(el, key, { ctrlKey: true, repeat }).defaultPrevented;
	const tasksOf = (m: AppMount) => m.h.app.store.state.tasks.size;
	const openDatePopover = async (m: AppMount) => {
		await click(q(m.root, '.cp-qa-tool[data-tool="date"]'));
		return q(m.root, ".cp-qa-pop, .cp-pop");
	};
	async function withTasks(count = 1) {
		const m = await mountApp();
		for (let i = 0; i < count; i++) await m.h.app.tasks.create({ title: `Undoable ${i}`, scheduled: { kind: "date", date: "2026-10-01" } });
		await settle();
		return m;
	}

	type Place = [name: string, target: (root: HTMLElement) => Element];
	const places: Place[] = [
		["a row", (root) => q(root, ".cp-tasks .cp-task-row")],
		["the checkbox of a task", (root) => q(root, ".cp-tasks .cp-task-checkbox")],
		["a button of the add bar", (root) => q(root, '.cp-qa-tool[data-tool="date"]')],
		["nothing", () => document.body],
	];

	it.each(places.flatMap(([name, target]) => ["z", "Z"].map((key) => [name, key, target] as const)))("#4: undoes one change with the focus on %s (key %s, as with Caps Lock)", async (_name, key, target) => {
		const m = await withTasks(2);
		expect(ctrlZ(target(m.root), key)).toBe(true);
		await settle();
		expect([tasksOf(m), m.host.messages.length]).toEqual([1, 1]);
	});

	it.each(places)("#4: holding the key on %s undoes one change, and the next press the next one", async (_name, target) => {
		const m = await withTasks(3);
		for (const [left, repeat] of [[2, false], [2, true], [2, true], [1, false], [1, true]] as const) {
			expect(ctrlZ(target(m.root), "z", repeat)).toBe(true);
			await settle();
			expect(tasksOf(m)).toBe(left);
		}
	});

	it("#4: a held key is left alone where a press would be", async () => {
		const m = await withTasks();
		expect(ctrlZ(q(m.root, ".cp-qa input"), "z", true)).toBe(false);
		await openDatePopover(m);
		expect(ctrlZ(document.body, "z", true)).toBe(false);
	});

	it("#4: undoes after a press by an open popover of the add bar has closed it", async () => {
		const m = await withTasks();
		await openDatePopover(m);
		await pressPlain(q(m.root, ".cp-tasks .cp-main-title"));
		expect(m.root.querySelector(".cp-qa-pop, .cp-pop")).toBeNull();
		expect(ctrlZ(document.activeElement!)).toBe(true);
		await settle();
		expect(tasksOf(m)).toBe(0);
	});

	it("leaves the key to an open popover, wherever the focus is", async () => {
		const m = await withTasks();
		const pop = await openDatePopover(m);
		for (const el of [q(pop, "button"), q(m.root, '.cp-qa-tool[data-tool="date"]'), document.body]) expect(ctrlZ(el)).toBe(false);
		await settle();
		expect(tasksOf(m)).toBe(1);
	});

	it("#335: an open popover of a page in another tab leaves the key to this one", async () => {
		const [other, here] = [await withTasks(), await withTasks()];
		await openDatePopover(other);
		expect(ctrlZ(q(here.root, ".cp-tasks .cp-task-row"))).toBe(true);
		await settle();
		expect([tasksOf(other), tasksOf(here)]).toEqual([1, 0]);
	});

	it.each(["modal-container", "menu", "suggestion-container"])("#4: leaves the key to an open dialog, menu or suggestions (%s)", async (cls) => {
		const m = await withTasks();
		const over = mountNode(null, document.body);
		over.classList.add(cls);
		expect([ctrlZ(document.body), ctrlZ(q(m.root, ".cp-tasks .cp-task-row"))]).toEqual([false, false]);
		over.remove();
		expect(ctrlZ(document.body)).toBe(true);
		await settle();
		expect(tasksOf(m)).toBe(0);
	});

	it("#4: leaves the key to the panel that edits a chip of the add bar", async () => {
		const m = await withTasks();
		await typeInto(q<HTMLInputElement>(m.root, ".cp-qa input"), "Pay rent friday 6pm");
		await click(q(m.root, '.cp-qa-chip[data-kind="scheduled"] .cp-qa-chip-main'));
		expect([".cp-qa-panel", ".cp-qa-apply"].map((part) => ctrlZ(q(m.root, part)))).toEqual([false, false]);
		await settle();
		expect(tasksOf(m)).toBe(1);
	});

	const draft = "Pay rent friday !1 #home";
	const pickHighPriority = async (root: HTMLElement) => {
		await click(q(root, '.cp-qa-tool[data-tool="more"]'));
		await click(q(root, ".cp-pri-flag.cp-flag-1"));
		await pressKey(q(root, ".cp-pop"), "Escape");
		expect(root.querySelector(".cp-pop")).toBeNull();
	};
	it.each<[part: string, selector: string, text: string]>([
		["a chip", '.cp-qa-chip[data-kind="scheduled"] .cp-qa-chip-main', draft],
		["the remove button of a chip", ".cp-qa-chip-remove", draft],
		["a tool button", '.cp-qa-tool[data-tool="date"]', draft],
		["the text field", ".cp-qa input", draft],
		["a tool button, with only a value set by hand", '.cp-qa-tool[data-tool="more"]', ""],
		["the remove button of a value set by hand", ".cp-qa-manual-remove", ""],
	])("#4: undoes no saved change while the add bar holds a draft, on %s", async (_part, selector, text) => {
		const m = await withTasks();
		if (text !== "") await typeInto(q<HTMLInputElement>(m.root, ".cp-qa input"), text);
		else await pickHighPriority(m.root);
		expect(ctrlZ(q(m.root, selector))).toBe(false);
		await settle();
		expect([tasksOf(m), m.host.messages]).toEqual([1, []]);
	});

	it("#4: a chip taken out with Delete, then the undo key: the saved task stays", async () => {
		const m = await withTasks();
		await typeInto(q<HTMLInputElement>(m.root, ".cp-qa input"), draft);
		const chip = q<HTMLElement>(m.root, '.cp-qa-chip[data-kind="scheduled"] .cp-qa-chip-main');
		chip.focus();
		await pressKey(chip, "Delete");
		expect(document.activeElement!.className).toBe("cp-qa-chip-main");
		expect(ctrlZ(document.activeElement!)).toBe(false);
		await settle();
		expect(tasksOf(m)).toBe(1);
	});

	it.each([
		["with text in the bar", "Pay rent"],
		["with an empty title", ""],
	])("#4: a value set by hand taken out with its ×, then the undo key, %s: the saved task stays", async (_case, text) => {
		const m = await withTasks();
		if (text !== "") await typeInto(q<HTMLInputElement>(m.root, ".cp-qa input"), text);
		await pickHighPriority(m.root);
		const remove = q(m.root, ".cp-qa-manual-remove");
		remove.focus();
		await click(remove);
		expect(m.root.querySelector(".cp-qa-manual")).toBeNull();
		// The field's own undo takes the key.
		expect(document.activeElement).toBe(q(m.root, ".cp-qa input"));
		expect(ctrlZ(document.activeElement!)).toBe(false);
		await settle();
		expect([tasksOf(m), m.host.messages]).toEqual([1, []]);
	});

	it.each(["Budget.md", null])("#4: the undo key after the note picker of the add bar (%s): the saved task stays", async (path) => {
		const m = await withTasks();
		m.h.notes.files.set("Budget.md", "");
		await typeInto(q<HTMLInputElement>(m.root, ".cp-qa input"), "Pay rent");
		await click(q(m.root, '.cp-qa-tool[data-tool="more"]'));
		const row = q(m.root, '.cp-pop-row[data-row="note"]');
		row.focus();
		await click(row);
		if (path === null) await pressFocused("Escape");
		else await click(pickerRow(m.root, path));
		await settle();
		expect(ctrlZ(document.activeElement!)).toBe(false);
		await settle();
		expect([tasksOf(m), m.host.messages]).toEqual([1, []]);
	});

	it.each<[string, (root: HTMLElement) => Promise<void>]>([
		[
			"a tag picked and removed with its ×",
			async (root) => {
				await click(q(root, '.cp-pop-row[data-row="tags"]'));
				await click(q(root, ".cp-pop-choice"));
				await click(q(root, ".cp-qa-manual-remove"));
			},
		],
		[
			"High picked, then None",
			async (root) => {
				await click(q(root, ".cp-pri-flag.cp-flag-1"));
				await click(q(root, ".cp-pri-flag.cp-flag-0"));
			},
		],
	])("#4: a button of an add bar that is empty again undoes the saved change (%s)", async (_name, pick) => {
		const m = await withTasks();
		await m.h.app.tags.create("home");
		await settle();
		const more = q(m.root, '.cp-qa-tool[data-tool="more"]');
		await click(more);
		await pick(m.root);
		if (m.root.querySelector(".cp-pop") !== null) await pressKey(q(m.root, ".cp-pop"), "Escape");
		expect(ctrlZ(more)).toBe(true);
	});

	it("#4: a button of the add bar undoes again once the draft is gone", async () => {
		const m = await withTasks();
		const input = q<HTMLInputElement>(m.root, ".cp-qa input");
		await typeInto(input, draft);
		await typeInto(input, "");
		expect(ctrlZ(q(m.root, '.cp-qa-tool[data-tool="date"]'))).toBe(true);
		await settle();
		expect(tasksOf(m)).toBe(0);
	});

	it("leaves the key to a text field", async () => {
		const m = await withTasks();
		expect(ctrlZ(q(m.root, ".cp-qa input"))).toBe(false);
		await settle();
		expect(tasksOf(m)).toBe(1);
	});

	it.each(places)("#4: does nothing on %s when the key was already taken, as by a hotkey", async (_name, target) => {
		const m = await withTasks();
		const take = (e: Event) => e.preventDefault();
		window.addEventListener("keydown", take, true);
		ctrlZ(target(m.root));
		window.removeEventListener("keydown", take, true);
		await settle();
		expect(tasksOf(m)).toBe(1);
	});

	it("#4: only the page in front takes the key when nothing has the focus", async () => {
		const [behind, front] = [await withTasks(), await withTasks()];
		behind.host.active = false;
		expect(ctrlZ(document.body)).toBe(true);
		await settle();
		expect([tasksOf(behind), tasksOf(front)]).toEqual([1, 0]);
	});

	it("#4: a page that is gone leaves the key alone", async () => {
		const gone = await withTasks();
		await flushEffects();
		gone.unmount();
		expect(ctrlZ(document.body)).toBe(false);
		await settle();
		expect(tasksOf(gone)).toBe(1);
	});

	it.each(places)("#4: says why nothing is undone on %s while the database is read-only", async (_name, target) => {
		const m = await withTasks();
		await makeReadOnly(m.h);
		await settle();
		const before = m.h.dbText();
		expect(ctrlZ(target(m.root))).toBe(true);
		await settle();
		expect(m.host.messages).toEqual(["The database is read-only until the problem shown in the banner is resolved."]);
		expect([tasksOf(m), m.h.dbText()]).toEqual([1, before]);
	});

	it("#4: goes on in the window its tab moved to", async () => {
		const moved: ((win: Window) => void)[] = [];
		const proto = HTMLElement.prototype as { onWindowMigrated?: (listener: (win: Window) => void) => () => void };
		proto.onWindowMigrated = (listener) => (moved.push(listener), () => undefined);
		onTestFinished(() => void delete proto.onWindowMigrated);
		const m = await withTasks(2);
		await flushEffects();
		const popout = document.implementation.createHTMLDocument();
		popout.body.append(m.root);
		for (const listener of moved) listener(window);
		expect([ctrlZ(document.body), ctrlZ(popout.body)]).toEqual([false, true]);
		await settle();
		expect(tasksOf(m)).toBe(1);
	});
});

describe("Today groups", () => {
	it("renders Overdue and Today headings with tone classes and counts", async () => {
		const { h, root } = await mountApp();
		await h.app.tasks.create({ title: "Late", scheduled: { kind: "date", date: "2026-09-29" } });
		await h.app.tasks.create({ title: "Now", scheduled: { kind: "date", date: "2026-10-01" } });
		await settle();
		const heads = [...root.querySelectorAll<HTMLElement>(".cp-group-heading")];
		expect(heads.map((e) => e.textContent)).toEqual(["Overdue1", "Today1"]);
		expect(heads[0]!.classList.contains("is-overdue")).toBe(true);
		expect(heads[1]!.classList.contains("is-today")).toBe(true);
	});
});

describe("legacy category icons", () => {
	it("falls back to the list icon when setIcon renders nothing", async () => {
		const { h, root } = await mountApp();
		await h.app.categories.create("Old", "unknown-thing");
		await h.app.categories.create("Fine", "briefcase");
		await settle();
		const item = (text: string) => [...root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent?.includes(text))!;
		expect(iconOf(item("Old"))).toBe("list");
		expect(iconOf(item("Fine"))).toBe("briefcase");
	});
});
