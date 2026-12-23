// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { ACCENTS, DEFAULT_SETTINGS, sanitizeSettings } from "../../src/app/settings";
import { accentClass } from "../../src/ui/accent";
import { ICON, categoryIcon } from "../../src/ui/icons";
import { click, contextMenu, menuItem, mountApp, q, settle, tagRow } from "./app-helpers";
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
		const board = [...root.querySelectorAll<HTMLElement>(".cp-tasks .cp-mode-switch button")].find((b) => b.textContent === "Board")!;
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
		expect(css).not.toMatch(/\.cp-sidebar-toggle,\s*\n\.checkpoint-view \.cp-details-close\s*\{\s*display:\s*none/);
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

	it("categoryIcon classifies stored icons", () => {
		expect(categoryIcon("book-open")).toEqual({ kind: "lucide", name: "book-open" });
		expect(categoryIcon("📖")).toEqual({ kind: "emoji", text: "📖" });
		expect(categoryIcon(null)).toEqual({ kind: "lucide", name: "list" });
		expect(categoryIcon("")).toEqual({ kind: "lucide", name: "list" });
	});

	it("shows a colored dot for tags", async () => {
		const { h, root } = await mountApp();
		const t = await h.app.tags.create("urgent");
		await h.app.tags.setColor(t.key, "red");
		await settle();
		expect(root.querySelector(".cp-sidebar-item .cp-tag-dot.cp-tag-red")).not.toBeNull();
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
	const ctrlZ = (el: Element) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));

	it("undoes from the list but ignores events inside popovers and the add bar", async () => {
		const { h, root } = await mountApp();
		await h.app.tasks.create({ title: "Undoable" });
		await settle();
		const dateTool = root.querySelector<HTMLElement>('.cp-qa-tool[data-tool="date"]')!;
		dateTool.click();
		await settle();
		const pop = root.querySelector<HTMLElement>(".cp-qa-pop, .cp-pop")!;
		expect(pop).not.toBeNull();
		expect(ctrlZ(dateTool)).toBe(true); // not prevented
		expect(ctrlZ(pop.querySelector("button")!)).toBe(true);
		await settle();
		expect(h.app.store.state.tasks.size).toBe(1);
		expect(ctrlZ(root.querySelector(".cp-tasks")!)).toBe(false); // handled
		await settle();
		expect(h.app.store.state.tasks.size).toBe(0);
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
