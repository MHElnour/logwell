// @vitest-environment happy-dom
import { render } from "preact";
import { describe, expect, it, vi } from "vitest";
import { PIN_LIMIT_TEXT } from "../../src/app/pins";
import { NO_DATABASE_TEXT } from "../../src/ui/DashboardBlock";
import { NO_PINS_TEXT, PinnedPanel } from "../../src/ui/PinnedTasks";
import { TOGGLE_COMPLETE_EVENT } from "../../src/ui/rowItem";
import { LINGER_MS } from "../../src/ui/useLingering";
import type { CheckpointSettings } from "../../src/app/settings";
import type { AppHarness } from "../app/harness";
import { rule } from "../domain/recurrence-fixtures";
import {
	click,
	contextMenu,
	fakeTimers,
	keydown,
	menuItem,
	mountApp,
	mountNode,
	pressKey,
	settle,
	sidebarItem,
	taskOf,
	text,
	U1Host,
} from "./app-helpers";

// The panel of pinned tasks. Pins are made from the task menu of the app, which shares its host with the panel; the
// panel is drawn again after each save, as the session event of the plugin draws it.

class PinHost extends U1Host {
	redraw: () => void = () => undefined;
	/** What `choose` answers; null cancels. */
	answer: unknown = null;
	override async savePins(pins: CheckpointSettings["pinnedTasks"]) {
		await super.savePins(pins);
		this.redraw();
	}
	override async choose<T>(): Promise<T | null> {
		return this.answer as T | null;
	}
}

const TITLES = ["One", "Two", "Three", "Four", "Five", "Six"];

async function mount(titles: string[] = TITLES) {
	const m = await mountApp({}, { host: (h: AppHarness) => new PinHost(h) });
	for (const title of titles) await m.h.app.tasks.create({ title });
	await click(sidebarItem(m.root, "Inbox"));
	const opened: string[] = [];
	const onOpenTask = (id: string) => void opened.push(id);
	const node = () => <PinnedPanel host={m.host} onOpenTask={onOpenTask} />;
	const panel = mountNode(node());
	m.host.redraw = () => render(node(), panel);
	await settle();
	return { ...m, panel, opened };
}

type Mounted = Awaited<ReturnType<typeof mount>>;

const rows = (el: ParentNode) => [...el.querySelectorAll<HTMLElement>(".cp-task-row")];
const titles = (m: Mounted) => rows(m.panel).map((r) => text(r.querySelector(".cp-task-title")));
const count = (m: Mounted) => text(m.panel.querySelector(".cp-group-count"));
const panelRow = (m: Mounted, title: string) => rows(m.panel).find((r) => text(r.querySelector(".cp-task-title")).endsWith(title))!;
const appRow = (m: Mounted, title: string) => rows(m.root).find((r) => text(r.querySelector(".cp-task-title")).endsWith(title))!;
const storedTitles = (m: Mounted) => m.host.pins.map((p) => m.h.app.store.state.tasks.get(p.id)?.title ?? "gone");

/** Picks `item` in the menu of a row. */
async function pick(m: Mounted, row: HTMLElement, item: string): Promise<void> {
	menuItem(await contextMenu(m, row), item).run();
	await settle();
}

async function pinAll(m: Mounted, ...names: string[]): Promise<void> {
	for (const name of names) await pick(m, appRow(m, name), "Pin");
}

const pinEntries = async (m: Mounted, title: string) =>
	(await contextMenu(m, appRow(m, title))).flatMap((i) => (i !== "separator" && (i.title === "Pin" || i.title === "Unpin") ? [[i.title, i.icon]] : []));

describe("the pinned tasks panel", () => {
	it("with no pins says how to pin, and counts none", async () => {
		const m = await mount();
		expect(text(m.panel)).toContain(NO_PINS_TEXT);
		expect(NO_PINS_TEXT).toBe("Pin up to 5 tasks from a task's menu.");
		expect([count(m), rows(m.panel).length]).toEqual(["0 of 5", 0]);
	});

	it("without an open database says only that", () => {
		const panel = mountNode(<PinnedPanel host={null} onOpenTask={() => undefined} />);
		expect(text(panel)).toBe(NO_DATABASE_TEXT);
	});

	it("shows what is pinned from the task menu, in the order it was pinned, with the list name", async () => {
		const m = await mount();
		await pinAll(m, "Three", "One");
		expect(titles(m)).toEqual(["Three", "One"]);
		expect(count(m)).toBe("2 of 5");
		expect(text(panelRow(m, "One").querySelector(".cp-meta-list"))).toBe("Inbox");
		expect(text(m.panel)).not.toContain(NO_PINS_TEXT);
		expect(m.host.pins.map((p) => p.at)).toEqual([m.h.clock.now().toISOString(), m.h.clock.now().toISOString()]);
	});

	it("offers Pin for an open task, Unpin for a pinned one, and neither for a completed one", async () => {
		const m = await mount(["One", "Two"]);
		expect(await pinEntries(m, "One")).toEqual([["Pin", "pin"]]);
		await pinAll(m, "One");
		expect(await pinEntries(m, "One")).toEqual([["Unpin", "pin-off"]]);
		await m.h.app.tasks.complete(taskOf(m, "Two").id);
		await settle();
		// Its row is still there for the check animation.
		expect(appRow(m, "Two").classList.contains("is-completed")).toBe(true);
		expect(await pinEntries(m, "Two")).toEqual([]);
	});

	it("pins a subtask, which names its parent", async () => {
		const m = await mount(["One"]);
		await m.h.app.tasks.create({ title: "Small part", parentId: taskOf(m, "One").id });
		await settle();
		await pinAll(m, "Small part");
		expect(titles(m)).toEqual(["One › Small part"]);
	});

	it("refuses a sixth pin with a notice, and saves nothing", async () => {
		const m = await mount();
		await pinAll(m, ...TITLES.slice(0, 5));
		const saved = m.host.pins;
		await pinAll(m, "Six");
		expect(m.host.messages).toEqual([PIN_LIMIT_TEXT]);
		expect(PIN_LIMIT_TEXT).toBe("You can pin up to 5 tasks. Unpin one first.");
		expect(m.host.pins).toBe(saved);
		expect(count(m)).toBe("5 of 5");
	});

	it("unpins from the menu of its own row", async () => {
		const m = await mount();
		await pinAll(m, "One", "Two");
		await pick(m, panelRow(m, "One"), "Unpin");
		expect(titles(m)).toEqual(["Two"]);
		expect(storedTitles(m)).toEqual(["Two"]);
	});

	it("shows the error of a save that failed", async () => {
		const m = await mount();
		m.host.savePins = async () => {
			throw new Error("The disk is full.");
		};
		await pinAll(m, "One");
		expect(m.host.messages).toEqual(["The disk is full."]);
		expect(rows(m.panel)).toEqual([]);
	});

	it("a completed row plays its check before it goes; Undo brings it back, without a save", async () => {
		const m = await mount();
		await pinAll(m, "One", "Two", "Three");
		const saved = m.host.pins;
		fakeTimers();
		await click(panelRow(m, "Two").querySelector(".cp-task-checkbox"));
		expect(taskOf(m, "Two").status).toBe("completed");
		expect(titles(m)).toEqual(["One", "Two", "Three"]);
		expect(panelRow(m, "Two").classList.contains("is-just-completed")).toBe(true);
		expect(count(m)).toBe("2 of 5");
		await vi.advanceTimersByTimeAsync(LINGER_MS);
		await settle();
		expect(titles(m)).toEqual(["One", "Three"]);
		expect(m.host.pins).toBe(saved);
		await m.h.app.store.undo();
		await settle();
		expect(titles(m)).toEqual(["One", "Two", "Three"]);
	});

	it("a completed task is dropped from the list at the next pin", async () => {
		const m = await mount();
		await pinAll(m, "One", "Two");
		await m.h.app.tasks.complete(taskOf(m, "One").id);
		await settle();
		await pinAll(m, "Three");
		expect(storedTitles(m)).toEqual(["Two", "Three"]);
	});

	it("a deleted task goes, and Restore brings it back", async () => {
		const m = await mount();
		await pinAll(m, "One", "Two");
		const entry = await m.h.app.tasks.delete(taskOf(m, "One").id);
		await settle();
		expect([titles(m), count(m)]).toEqual([["Two"], "1 of 5"]);
		await m.h.app.tasks.restore(entry.batchId);
		await settle();
		expect([titles(m), count(m)]).toEqual([["One", "Two"], "2 of 5"]);
	});

	it("a repeating task stays after its date is completed", async () => {
		const m = await mount(["One"]);
		await m.h.app.tasks.create({ title: "Water the plants", repeat: { rule: rule() } });
		await settle();
		await pinAll(m, "Water the plants");
		const before = taskOf(m, "Water the plants").scheduled;
		await click(panelRow(m, "Water the plants").querySelector(".cp-task-checkbox"));
		await new Promise((r) => setTimeout(r, LINGER_MS + 50));
		await settle();
		const after = taskOf(m, "Water the plants");
		expect(after.status).toBe("open");
		expect(after.scheduled).not.toEqual(before);
		expect([titles(m), count(m)]).toEqual([["Water the plants"], "1 of 5"]);
	});

	it("opens a task on a click or Enter on its row, and the checkbox opens nothing", async () => {
		const m = await mount();
		await pinAll(m, "One", "Two");
		await click(panelRow(m, "One"));
		await pressKey(panelRow(m, "Two"), "Enter");
		await click(panelRow(m, "One").querySelector(".cp-task-checkbox"));
		expect(m.opened).toEqual([m.host.pins[0]!.id, m.host.pins[1]!.id]);
	});

	it("takes the row menu and the completion key from the keyboard", async () => {
		const m = await mount();
		await pinAll(m, "One", "Two");
		panelRow(m, "One").focus();
		await pressKey(panelRow(m, "One"), "ContextMenu");
		expect(menuItem(m.host.menus.at(-1), "Unpin")).toBeDefined();
		m.host.dismissMenu();
		// What the key scope of the view sends for Cmd/Ctrl+Enter.
		panelRow(m, "One").dispatchEvent(new CustomEvent(TOGGLE_COMPLETE_EVENT));
		await settle();
		expect(taskOf(m, "One").status).toBe("completed");
	});

	it("moves between rows with the arrows, and on to the next row when the focused one leaves", async () => {
		const m = await mount();
		await pinAll(m, "One", "Two", "Three");
		panelRow(m, "One").focus();
		keydown(panelRow(m, "One"), "ArrowDown");
		expect(document.activeElement).toBe(panelRow(m, "Two"));
		await pick(m, panelRow(m, "Two"), "Unpin");
		expect(document.activeElement).toBe(panelRow(m, "Three"));
		await pick(m, panelRow(m, "Three"), "Unpin");
		expect(document.activeElement).toBe(panelRow(m, "One"));
	});
});
