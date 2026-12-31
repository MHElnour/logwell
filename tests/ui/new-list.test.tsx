// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { paletteColor, type TagColor } from "../../src/domain/types";
import { buildNewListForm, ICON_SEARCH_LIMIT, pickListIcon } from "../../src/obsidian/modals";
import { LIST_ICONS } from "../../src/ui/icons";
import type { MenuSpec, NewListOptions, NewListValues } from "../../src/ui/host";
import { type AppMount, click, contextMenu, fill, keydown, menuItem, mountApp, mountNode, q as qIn, settle, sidebarItem } from "./app-helpers";
import { makeReadOnly } from "../app/harness";
import { dialogs } from "../obsidian/fake-dialog";

// The one-step "New list" dialog. The form is plain DOM (buildNewListForm), so it is tested
// without Obsidian's Modal; the sidebar test drives the real call through a scripted host.
// "Change icon" (pickListIcon) shares its search and grid and is opened here in a fake Modal.

const ICONS = vi.hoisted(() => ["lucide-book-open", "lucide-book", "lucide-briefcase", "lucide-home", ...Array.from({ length: 300 }, (_, i) => `lucide-zz-${i}`)]);

vi.mock("obsidian", async (importOriginal) => {
	const { FakeModal } = await import("../obsidian/fake-dialog");
	return {
		...(await importOriginal<Record<string, unknown>>()),
		Modal: FakeModal,
		setIcon: (el: HTMLElement, icon: string) => el.setAttribute("data-icon", icon),
		getIconIds: () => ICONS,
	};
});

function form(defaultColor: TagColor | null = null, result: string | null = null) {
	const container = mountNode(null);
	const onSubmit = vi.fn<(v: NewListValues) => Promise<string | null>>(async () => result);
	const onCancel = vi.fn();
	const setIcon = (el: HTMLElement, icon: string) => el.setAttribute("data-icon", icon);
	const f = buildNewListForm(container, { setIcon, iconIds: () => ICONS, defaultColor, onSubmit, onCancel });
	const q = <T extends HTMLElement>(sel: string) => qIn<T>(container, sel);
	const type = fill;
	const submit = () => q("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	const icons = () => [...container.querySelectorAll<HTMLButtonElement>(".cp-icon-choice")];
	const colors = () => [...container.querySelectorAll<HTMLButtonElement>(".cp-color-choice")];
	return { container, f, q, type, submit, icons, colors, onSubmit, onCancel };
}

describe("New list form", () => {
	it("has a name, a searchable icon grid and a color row of 8 colors plus default, as aria-pressed buttons", () => {
		const t = form();
		expect(t.q("input.cp-form-input").getAttribute("aria-label")).toBe("List name");
		expect(t.q("input.cp-icon-filter").getAttribute("aria-label")).toBe("Search icons");
		expect(t.colors().map((b) => b.getAttribute("aria-label"))).toEqual(["Default", "Red", "Orange", "Yellow", "Green", "Cyan", "Blue", "Purple", "Pink"]);
		expect(t.colors().map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", ...Array<string>(8).fill("false")]);
		// The groups are named by a visible label, not an aria-label.
		for (const g of t.container.querySelectorAll('[role="group"]')) {
			expect(g.hasAttribute("aria-label")).toBe(false);
			expect(t.container.querySelector(`#${g.getAttribute("aria-labelledby")}`)!.textContent).not.toBe("");
		}
	});

	it("creates with the name, the picked icon and the picked color", () => {
		const t = form();
		t.type(t.q("input.cp-form-input"), "  Study  ");
		t.type(t.q("input.cp-icon-filter"), "book");
		expect(t.icons().map((b) => b.getAttribute("data-icon"))).toEqual(["book-open", "book"]);
		t.icons()[0]!.click();
		expect(t.icons()[0]!.getAttribute("aria-pressed")).toBe("true");
		t.colors()[6]!.click();
		expect(t.colors().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "false", "false", "false", "true", "false", "false"]);
		t.submit();
		expect(t.onSubmit).toHaveBeenCalledWith({ name: "Study", icon: "book-open", color: "blue" });
	});

	it("without a pick the icon is none and the color is default", () => {
		const t = form();
		t.type(t.q("input.cp-form-input"), "Plain");
		t.submit();
		expect(t.onSubmit).toHaveBeenCalledWith({ name: "Plain", icon: null, color: null });
	});

	it("an empty name shows an inline error and does not submit", () => {
		const t = form();
		t.submit();
		expect(t.onSubmit).not.toHaveBeenCalled();
		expect(t.q(".cp-form-error").hidden).toBe(false);
		expect(t.q(".cp-form-error").getAttribute("role")).toBe("alert");
		expect(t.q("input.cp-form-input").getAttribute("aria-invalid")).toBe("true");
	});

	it("searches all icons, draws a bounded grid, and Cancel dismisses", () => {
		const t = form();
		t.type(t.q("input.cp-icon-filter"), "zz");
		expect(t.icons()).toHaveLength(ICON_SEARCH_LIMIT);
		t.type(t.q("input.cp-icon-filter"), "nothing-like-this");
		expect(t.icons()).toHaveLength(0);
		expect(t.container.textContent).toContain("No icons match.");
		[...t.container.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
		expect(t.onCancel).toHaveBeenCalled();
	});

	it("the grid has one tab stop and arrow keys, Home and End move inside it; pressing the chosen icon again clears it", () => {
		const t = form();
		t.type(t.q("input.cp-icon-filter"), "book");
		const [a, b] = t.icons();
		expect(a!.tabIndex).toBe(0);
		expect(b!.tabIndex).toBe(-1);
		a!.focus();
		a!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
		expect(document.activeElement).toBe(b);
		expect(b!.tabIndex).toBe(0);
		b!.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
		expect(document.activeElement).toBe(a);
		a!.click();
		a!.click();
		expect(a!.getAttribute("aria-pressed")).toBe("false");
		t.type(t.q("input.cp-form-input"), "X");
		t.submit();
		expect(t.onSubmit).toHaveBeenCalledWith({ name: "X", icon: null, color: null });
	});

	it("Enter in the icon search does not submit the form", () => {
		const t = form();
		const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
		t.q("input.cp-icon-filter").dispatchEvent(e);
		expect(e.defaultPrevented).toBe(true);
	});
});

describe("New list form: preselected color and inline errors", () => {
	it("preselects the given color; the Default swatch means no color", async () => {
		const t = form("green");
		expect(t.colors().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "false", "true", "false", "false", "false", "false"]);
		t.type(t.q("input.cp-form-input"), "A");
		t.submit();
		await settle();
		expect(t.onSubmit).toHaveBeenLastCalledWith({ name: "A", icon: null, color: "green" });
		t.colors()[0]!.click();
		t.submit();
		await settle();
		expect(t.onSubmit).toHaveBeenLastCalledWith({ name: "A", icon: null, color: null });
	});

	it("an error from the create call shows inline, keeps the typed values and does not dismiss", async () => {
		const t = form("red", "A list named Work already exists.");
		t.type(t.q("input.cp-form-input"), "Work");
		t.type(t.q("input.cp-icon-filter"), "book");
		t.icons()[0]!.click();
		t.submit();
		await settle();
		const error = t.q(".cp-form-error");
		expect(error.hidden).toBe(false);
		expect(error.textContent).toBe("A list named Work already exists.");
		expect(t.q<HTMLInputElement>("input.cp-form-input").value).toBe("Work");
		expect(t.q("input.cp-form-input").getAttribute("aria-invalid")).toBe("true");
		expect(t.icons()[0]!.getAttribute("aria-pressed")).toBe("true");
		expect(t.colors()[1]!.getAttribute("aria-pressed")).toBe("true");
		expect(t.onCancel).not.toHaveBeenCalled();
		// Typing clears the error.
		t.type(t.q("input.cp-form-input"), "Work 2");
		expect(error.hidden).toBe(true);
	});
});

describe("the sidebar's + uses the dialog", () => {
	/** A scripted dialog: each entry is what the user submits; `outcomes` collects the create results. */
	const scripted = async (...submits: (NewListValues | null)[]) => {
		const m = await mountApp();
		const outcomes: (string | null)[] = [];
		const opened: NewListOptions[] = [];
		const newList = vi.fn(async (opts: NewListOptions) => {
			opened.push(opts);
			for (const v of submits.splice(0)) {
				if (v === null) return;
				const r = await opts.create(v);
				outcomes.push(r);
				if (r === null) return;
			}
		});
		(m.host as unknown as { newList: typeof newList }).newList = newList;
		return { m, newList, outcomes, opened };
	};
	const plus = (m: AppMount) => m.root.querySelector<HTMLButtonElement>('.cp-sidebar [aria-label="New list"]');
	const listNamed = (m: AppMount, name: string) => [...m.h.app.store.state.categories.values()].find((c) => c.name === name);

	it("creates the list with its icon and color in one undo step", async () => {
		const { m, newList } = await scripted({ name: "Study", icon: "book-open", color: "purple" });
		const create = vi.spyOn(m.h.app.categories, "create");
		await click(plus(m));
		expect(newList).toHaveBeenCalledTimes(1);
		expect(create).toHaveBeenCalledWith("Study", "book-open", "purple");
		expect(listNamed(m, "Study")).toMatchObject({ icon: "book-open", color: "purple" });
		expect(m.root.querySelector(".cp-sidebar")!.textContent).toContain("Study");
		expect(await m.h.app.store.undo()).toBe("Create list");
		expect(listNamed(m, "Study")).toBeUndefined();
	});

	it("the dialog preselects the next palette color; Default (null) creates a list with no color", async () => {
		const { m, opened } = await scripted({ name: "Plain", icon: null, color: null }, null);
		const create = vi.spyOn(m.h.app.categories, "create");
		const next = paletteColor([...m.h.app.store.state.categories.values()].filter((c) => !c.isInbox).length);
		await click(plus(m));
		expect(opened[0]!.defaultColor).toBe(next);
		expect(create).toHaveBeenCalledWith("Plain", null, null);
		expect(listNamed(m, "Plain")!.color).toBeNull();
	});

	it("a duplicate name returns the message to the dialog, which stays open until a valid name", async () => {
		const { m, outcomes } = await scripted({ name: "Work", icon: null, color: "red" }, { name: "Work 2", icon: null, color: "red" });
		await m.h.app.categories.create("Work");
		await click(plus(m));
		expect(outcomes).toHaveLength(2);
		expect(outcomes[0]).toMatch(/already|exists/i);
		expect(outcomes[1]).toBeNull();
		expect(listNamed(m, "Work 2")).toBeDefined();
		// The error was shown inline, not as a notice.
		expect(m.host.messages).toEqual([]);
	});

	it("dismissing the dialog creates nothing", async () => {
		const { m } = await scripted(null);
		const before = m.h.app.store.state.categories.size;
		await click(plus(m));
		await settle();
		expect(m.h.app.store.state.categories.size).toBe(before);
	});
});

describe("the list menu's Move up and Move down", () => {
	const menuOf = (m: AppMount, name: string) => contextMenu(m, sidebarItem(m.root, name));
	const moves = (menu: MenuSpec) =>
		menu.flatMap((i) => (i !== "separator" && i.title.startsWith("Move ") ? [`${i.title}${i.disabled === true ? " (off)" : ""}`] : []));

	it("#129: the Inbox offers neither; the first list cannot move up and the last cannot move down", async () => {
		const m = await mountApp();
		await m.h.app.categories.create("A");
		await m.h.app.categories.create("B");
		await m.h.app.categories.create("C");
		await settle();
		expect(moves(await menuOf(m, "Inbox"))).toEqual([]);
		expect(moves(await menuOf(m, "A"))).toEqual(["Move up (off)", "Move down"]);
		expect(moves(await menuOf(m, "B"))).toEqual(["Move up", "Move down"]);
		expect(moves(await menuOf(m, "C"))).toEqual(["Move up", "Move down (off)"]);
	});

	it.each(["Move up", "Move down"])("in a read-only database %s shows why nothing moved", async (title) => {
		const m = await mountApp();
		await m.h.app.categories.create("A");
		await m.h.app.categories.create("B");
		await m.h.app.categories.create("C");
		await makeReadOnly(m.h);
		await settle();
		const order = () => m.h.app.categories.list().map((c) => c.name);
		const before = order();
		menuItem(await menuOf(m, "B"), title).run();
		await settle();
		expect(m.host.messages).toEqual([expect.stringContaining("read-only")]);
		expect(order()).toEqual(before);
	});
});

describe("Change icon", () => {
	/** Opens the picker; `answer` is what it has resolved so far ("open" while it has not). */
	async function open(current: string | null) {
		let answer: string | null | undefined = "open";
		void pickListIcon({} as never, current).then((v) => (answer = v));
		const modal = dialogs.last!;
		await settle();
		const q = <T extends HTMLElement>(sel: string) => qIn<T>(modal.contentEl, sel);
		const icons = () => [...modal.contentEl.querySelectorAll<HTMLButtonElement>(".cp-icon-choice")];
		const names = () => icons().map((b) => b.getAttribute("data-icon"));
		const pressed = () => icons().filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.getAttribute("data-icon"));
		const search = () => q<HTMLInputElement>("input.cp-icon-filter");
		const none = () => [...modal.contentEl.querySelectorAll("button")].find((b) => b.textContent === "None")!;
		return { modal, q, icons, names, pressed, search, none, answer: () => answer };
	}

	it("shows the usual icons, and the search field is named Search icons and has the focus", async () => {
		const t = await open(null);
		expect(t.names()).toEqual([...LIST_ICONS]);
		expect(t.search().getAttribute("aria-label")).toBe("Search icons");
		expect(document.activeElement).toBe(t.search());
		expect(t.pressed()).toEqual([]);
		t.modal.close();
	});

	it("searches every Lucide icon, draws a bounded grid and says when none match", async () => {
		const t = await open(null);
		fill(t.search(), "  ZZ ");
		expect(t.icons()).toHaveLength(ICON_SEARCH_LIMIT);
		fill(t.search(), "nothing-like-this");
		expect(t.icons()).toHaveLength(0);
		expect(t.q(".cp-icon-empty").textContent).toBe("No icons match.");
		fill(t.search(), "");
		expect(t.names()).toEqual([...LIST_ICONS]);
		t.modal.close();
	});

	it("answers at once when an icon is pressed", async () => {
		const t = await open("list");
		fill(t.search(), "book");
		t.icons()[1]!.click();
		await settle();
		expect(t.answer()).toBe("book");
		expect(t.modal.modalEl.isConnected).toBe(false);
	});

	it.each([
		["None", (t: Awaited<ReturnType<typeof open>>) => t.none().click(), null],
		["closing", (t: Awaited<ReturnType<typeof open>>) => t.modal.close(), undefined],
	])("answers for %s", async (_name, act, answer) => {
		const t = await open("home");
		act(t);
		await settle();
		expect(t.answer()).toBe(answer);
	});

	it("shows a chosen icon that is not a usual one first, marked as chosen, then the usual ones", async () => {
		const t = await open("book");
		expect(t.names()).toEqual(["book", ...LIST_ICONS]);
		expect(t.pressed()).toEqual(["book"]);
		expect(t.icons()[0]!.classList.contains("is-current")).toBe(true);
		expect(t.icons().map((b) => b.tabIndex)).toEqual([0, ...LIST_ICONS.map(() => -1)]);
		// With text the search result is in its own order, the chosen one marked where it is.
		fill(t.search(), "book");
		expect(t.names()).toEqual(["book-open", "book"]);
		expect(t.pressed()).toEqual(["book"]);
		t.modal.close();
	});

	it.each([
		["a usual icon", "home", ["home"]],
		["no icon", null, []],
		["an emoji", "\u{1F4E5}", []],
		["a name that is no icon", "gone-icon", []],
	])("keeps the usual order for %s", async (_name, current, pressed) => {
		const t = await open(current);
		expect(t.names()).toEqual([...LIST_ICONS]);
		expect(t.pressed()).toEqual(pressed);
		expect(t.icons().filter((b) => b.tabIndex === 0).map((b) => b.getAttribute("data-icon"))).toEqual([current !== null && pressed.length > 0 ? current : LIST_ICONS[0]]);
		t.modal.close();
	});

	it("moves with the arrow keys, Home and End inside one tab stop, and Enter in the search field answers nothing", async () => {
		const t = await open(null);
		const [a, b] = t.icons();
		a!.focus();
		keydown(a!, "ArrowRight");
		expect(document.activeElement).toBe(b);
		expect([a!.tabIndex, b!.tabIndex]).toEqual([-1, 0]);
		keydown(b!, "Home");
		expect(document.activeElement).toBe(a);
		keydown(a!, "End");
		expect(document.activeElement).toBe(t.icons().at(-1));
		const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
		t.search().dispatchEvent(enter);
		expect(enter.defaultPrevented).toBe(true);
		expect(t.answer()).toBe("open");
		t.modal.close();
	});
});
