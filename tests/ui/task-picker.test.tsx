// @vitest-environment happy-dom
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../src/domain/types";
import { FocusSection } from "../../src/ui/FocusSection";
import { TaskPicker } from "../../src/ui/TaskPicker";
import { type AppHarness, appHarness } from "../app/harness";
import { U1Host, click, keydown, labelledBy, mountNode, pickerField, pickerRow, pickerTexts, pressFocused, pressKey, q, qa, seedTasks, settle, taskId, typeInto } from "./app-helpers";
import { type FakeLayout, fakeLayout } from "./virtual-layout";

// The picker that finds a task: a field over the open tasks. It is mounted in a line with a button, as in the Focus on
// card. The long lists run over the fake layout of virtual-layout.ts: rows 34 px in a 280 px scroller.

const ROW = 34;
const VIEW = 280;
let layout: FakeLayout | null = null;
afterEach(() => {
	layout?.restore();
	layout = null;
	vi.restoreAllMocks();
});
const layOut = () =>
	(layout = fakeLayout({
		viewport: (el) => (el.classList.contains("cp-pop-body") ? VIEW : undefined),
		height: (el) => (el.classList.contains("cp-opt") ? ROW : undefined),
	}));

type PickerProps = Parameters<typeof TaskPicker>[0];

/** The picker, open in a line of its own, over the tasks `setUp` made. */
async function open(setUp: (h: AppHarness) => Promise<Partial<PickerProps> | void> | Partial<PickerProps> | void) {
	const h = await appHarness();
	const props = (await setUp(h)) ?? {};
	const onPick = vi.fn();
	const root = mountNode(null);
	const draw = (isOpen: boolean) =>
		render(
			<div>
				<button type="button" aria-haspopup="dialog">
					Open
				</button>
				{isOpen && <TaskPicker host={new U1Host(h)} title="Find a task" chosen={null} onPick={onPick} onClose={() => draw(false)} {...props} />}
			</div>,
			root,
		);
	draw(true);
	await settle();
	return { h, root, onPick, button: q(root, "button"), isOpen: () => root.querySelector(".cp-pop") !== null };
}
const add = async (h: AppHarness, title: string, more: Partial<Parameters<AppHarness["app"]["tasks"]["create"]>[0]> = {}) => (await h.app.tasks.create({ title, ...more })).task;
const marked = (root: ParentNode) => q(root, ".cp-opt.is-marked");
/** The pointer over an element, moved by `px`. */
const moveOver = async (el: Element, px = 1) => {
	for (const type of ["mouseover", "mousemove"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, movementX: px }));
	await settle();
};
const markedText = (root: ParentNode) => q(marked(root), ".cp-opt-label").textContent;

describe("the rows", () => {
	it("#4: are the open tasks by title, a subtask with its parent, each with its list, and none that is completed or in Trash", async () => {
		const { root } = await open(async (h) => {
			const work = await h.app.categories.create("Work");
			const report = await add(h, "Quarterly report", { categoryId: work.id });
			await add(h, "Collect the numbers", { parentId: report.id });
			await add(h, "Buy milk");
			await add(h, "Call the bank", { categoryId: work.id });
			await add(h, "Call the bank");
			await h.app.tasks.complete((await add(h, "Water the plants")).id);
			await h.app.tasks.delete((await add(h, "Clean the garage")).id);
		});
		const rows = qa(root, ".cp-opt").map((el) => [q(el, ".cp-opt-label").textContent, q(el, ".cp-opt-hint").textContent]);
		expect(rows).toEqual([
			["Buy milk", "Inbox"],
			["Call the bank", "Work"],
			["Call the bank", "Inbox"],
			["Quarterly report › Collect the numbers", "Work"],
			["Quarterly report", "Work"],
		]);
		expect(qa(root, ".cp-opt .cp-list-dot").length).toBe(5);
		expect([labelledBy(q(root, ".cp-pop")), pickerField(root).placeholder]).toEqual(["Find a task", "Find a task"]);
	});

	it("#4: the choice of no task comes first, and only while nothing is typed", async () => {
		const { root } = await open(async (h) => {
			for (const title of ["Call the bank", "Buy milk", "Notes of a call"]) await add(h, title);
			return { none: "No task" };
		});
		expect(pickerTexts(root)).toEqual(["No task", "Buy milk", "Call the bank", "Notes of a call"]);
		expect(q(root, '[aria-selected="true"] .cp-opt-label').textContent).toBe("No task");
		await typeInto(pickerField(root), "no");
		expect(pickerTexts(root)).toEqual(["Notes of a call"]);
		await typeInto(pickerField(root), " ");
		expect(pickerTexts(root)).toEqual(["No task", "Buy milk", "Call the bank", "Notes of a call"]);
	});

	it("#4: a search finds titles only, those that start with it first, and marks the letters that matched", async () => {
		const { root } = await open(async (h) => {
			const parent = await add(h, "Bank papers");
			await add(h, "Sign them", { parentId: parent.id });
			await add(h, "Call the bank");
			await add(h, "Bring an umbrella to work");
		});
		await typeInto(pickerField(root), "ban");
		expect(pickerTexts(root)).toEqual(["Bank papers", "Call the bank", "Bring an umbrella to work"]);
		expect(qa(root, ".cp-opt").map((el) => qa(el, ".cp-picker-match").map((b) => b.textContent).join("|"))).toEqual(["Ban", "ban", "B|an"]);
		await typeInto(pickerField(root), "zebra");
		expect(q(root, ".cp-pop-body").textContent).toBe("Nothing found.");
		expect(pickerField(root).getAttribute("aria-expanded")).toBe("false");
		expect((await pressFocused("Enter")).defaultPrevented).toBe(true);
	});

	it("#4: a parent of a few letters never gives way, a longer one does", async () => {
		const { root } = await open(async (h) => {
			for (const title of ["Taxes", "Garden shed"]) await add(h, "Sign them", { parentId: (await add(h, title)).id });
		});
		expect(qa(root, ".cp-picker-parent").map((el) => [el.textContent, el.classList.contains("is-short")])).toEqual([["Taxes", true], ["Garden shed", false]]);
	});

	it("#351: the parent, the arrow after it and the title are the parts of the label", async () => {
		const { root } = await open(async (h) => {
			await add(h, "Sign them", { parentId: (await add(h, "Taxes")).id });
		});
		const label = qa(root, ".cp-opt-label").find((el) => el.title === "Taxes › Sign them")!;
		expect([...label.children].map((el) => [el.textContent, el.className])).toEqual([
			["Taxes", "cp-parent-prefix cp-picker-parent is-short"],
			[" › ", "cp-parent-prefix"],
			["Sign them", "cp-picker-text"],
		]);
	});

	it("#4: a full title can be read in the tooltip", async () => {
		const { root } = await open(async (h) => {
			await add(h, "Sign them", { parentId: (await add(h, "Bank papers")).id });
		});
		expect(qa(root, ".cp-opt-label").map((el) => el.title)).toEqual(["Bank papers", "Bank papers › Sign them"]);
	});
});

describe("keys and presses", () => {
	const three = async (h: AppHarness) => {
		for (const title of ["Annual budget", "Buy milk", "Call the bank"]) await add(h, title);
		return { none: "No task" };
	};
	const idOf = (h: AppHarness, title: string) => [...h.app.store.state.tasks.values()].find((t) => t.title === title)!.id;

	it("#4: the focus stays in the field while Up and Down move the marked row, not past the ends, and Enter picks it", async () => {
		const { h, root, onPick, button, isOpen } = await open(three);
		const field = pickerField(root);
		expect([document.activeElement, markedText(root)]).toEqual([field, "No task"]);
		await pressFocused("ArrowUp");
		expect(markedText(root)).toBe("No task");
		for (let i = 0; i < 5; i++) await pressFocused("ArrowDown");
		expect(markedText(root)).toBe("Call the bank");
		await pressFocused("ArrowUp");
		expect([document.activeElement, markedText(root)]).toEqual([field, "Buy milk"]);
		expect(field.getAttribute("aria-activedescendant")).toBe(marked(root).id);
		expect(field.getAttribute("aria-controls")).toBe(q(root, '[role="listbox"]').id);
		await pressFocused("Enter");
		expect(onPick.mock.calls).toEqual([[idOf(h, "Buy milk")]]);
		expect([isOpen(), document.activeElement]).toEqual([false, button]);
	});

	it("#4: a new letter marks the first row that matches", async () => {
		const { root } = await open(three);
		for (let i = 0; i < 3; i++) await pressFocused("ArrowDown");
		await typeInto(pickerField(root), "b");
		expect(markedText(root)).toBe("Buy milk");
	});

	it("#4: a click picks", async () => {
		const { root, onPick, isOpen } = await open(three);
		await click(pickerRow(root, null));
		expect([onPick.mock.calls, isOpen()]).toEqual([[[null]], false]);
	});

	it("#4: only a press in the field may move the focus, so that keys always work and a text can be selected", async () => {
		const { root } = await open(three);
		const isStopped = (selector: string) => {
			const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
			q(root, selector).dispatchEvent(press);
			return press.defaultPrevented;
		};
		for (const part of [".cp-opt", ".cp-opt-label", ".cp-pop-body", ".cp-picker-head", ".cp-details-field .cp-icon", ".cp-pop"]) expect(isStopped(part), part).toBe(true);
		expect(isStopped("input")).toBe(false);
		await typeInto(pickerField(root), "zebra");
		expect(isStopped(".cp-pop-empty")).toBe(true);
	});

	it("#4: the pointer marks the row it moves over, the only one marked, and Enter picks it", async () => {
		const { h, root, onPick } = await open(three);
		await moveOver(pickerRow(root, idOf(h, "Call the bank")));
		expect(qa(root, ".is-marked").map((el) => q(el, ".cp-opt-label").textContent)).toEqual(["Call the bank"]);
		expect(pickerField(root).getAttribute("aria-activedescendant")).toBe(marked(root).id);
		await pressFocused("ArrowUp");
		expect(markedText(root)).toBe("Buy milk");
		await moveOver(pickerRow(root, idOf(h, "Annual budget")));
		await pressFocused("Enter");
		expect(onPick.mock.calls).toEqual([[idOf(h, "Annual budget")]]);
	});

	it("#4: rows that move under a resting pointer, with the keys or a new letter, leave the mark where it is", async () => {
		const { h, root } = await open(three);
		const row = () => pickerRow(root, idOf(h, "Call the bank"));
		await moveOver(row());
		await pressFocused("ArrowUp");
		// What a browser reports when the content moves and the pointer does not.
		await moveOver(row(), 0);
		expect(markedText(root)).toBe("Buy milk");
		await typeInto(pickerField(root), "b");
		await moveOver(row(), 0);
		expect(markedText(root)).toBe("Buy milk");
	});

	it("#4: a row marked with the pointer does not scroll the list, one marked with the keys comes into view", async () => {
		const { h, root } = await open(three);
		const scrolled = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
		await moveOver(pickerRow(root, idOf(h, "Buy milk")));
		expect([markedText(root), scrolled.mock.calls.length]).toEqual(["Buy milk", 0]);
		await pressFocused("ArrowDown");
		expect(scrolled.mock.contexts).toEqual([marked(root)]);
	});

	it("#4: the button has the focus before the pick is told, so that a dialog can give it back there", async () => {
		const seen: unknown[] = [];
		const { root, button } = await open(async (h) => ({ ...(await three(h)), onPick: () => void seen.push(document.activeElement) }));
		await click(pickerRow(root, null));
		expect(seen).toEqual([button]);
	});

	it.each<[string, (field: HTMLElement) => Promise<unknown>]>([
		["Escape", (field) => pressKey(field, "Escape")],
		[
			"a press outside",
			async () => {
				document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
				await new Promise((r) => setTimeout(r, 0));
				await settle();
			},
		],
	])("#4: %s closes it without a pick, and the button gets the focus", async (_name, act) => {
		const { root, onPick, button, isOpen } = await open(three);
		await act(pickerField(root));
		expect([onPick.mock.calls, isOpen(), document.activeElement]).toEqual([[], false, button]);
	});

	it.each(["Enter", "ArrowDown", "Escape"])("#4: %s while an input method composes does nothing here", async (key) => {
		const { root, onPick, isOpen } = await open(three);
		const e = keydown(pickerField(root), key, { isComposing: true });
		await settle();
		expect([onPick.mock.calls, isOpen(), markedText(root), e.defaultPrevented]).toEqual([[], true, "No task", false]);
	});

	it("#4: a task completed or deleted while it is open is not picked", async () => {
		for (const gone of ["complete", "delete"] as const) {
			const { h, root, onPick, isOpen } = await open(three);
			const id = idOf(h, "Buy milk");
			await h.app.tasks[gone](id);
			await click(pickerRow(root, id));
			expect([onPick.mock.calls, isOpen()], gone).toEqual([[], false]);
		}
	});
});

describe("many tasks", () => {
	const title = (i: number) => ({ title: `Task ${String(i).padStart(4, "0")}` });
	const long = (more: Partial<PickerProps> = {}) => {
		layOut();
		return open((h) => {
			seedTasks(h, 5000, title);
			return more;
		});
	};
	const body = (root: ParentNode) => q(root, ".cp-pop-body");
	const inView = (root: ParentNode) => {
		const row = marked(root).getBoundingClientRect();
		const view = body(root).getBoundingClientRect();
		return row.top >= view.top && row.bottom <= view.bottom;
	};
	const NEAR = Math.ceil((VIEW + 2 * 600) / ROW) + 2;

	it("#4: only the rows near the view are drawn, also after a scroll, and they tell their place", async () => {
		const { root } = await long();
		expect(qa(root, ".cp-opt").length).toBeLessThanOrEqual(NEAR);
		await layout!.scrollTo(body(root), 80_000);
		const rows = qa(root, ".cp-opt");
		expect(rows.length).toBeLessThanOrEqual(NEAR + 1);
		expect(layout!.contentHeight(body(root))).toBe(5000 * ROW);
		const middle = rows[rows.length >> 1]!;
		expect(middle.getAttribute("aria-setsize")).toBe("5000");
		expect(`Task ${String(Number(middle.getAttribute("aria-posinset")) - 1).padStart(4, "0")}`).toBe(q(middle, ".cp-opt-label").textContent);
	});

	it("#4: the chosen task is marked and in view when it opens, and the keys go on from there past the drawn rows", async () => {
		const { root, onPick } = await long({ chosen: taskId(3001) });
		expect([markedText(root), marked(root).getAttribute("aria-selected"), inView(root)]).toEqual(["Task 3000", "true", true]);
		for (let i = 0; i < 60; i++) await pressFocused("ArrowDown");
		expect([markedText(root), inView(root)]).toEqual(["Task 3060", true]);
		await layout!.scrollTo(body(root), 0);
		expect(markedText(root)).toBe("Task 3060");
		await pressFocused("ArrowUp");
		expect([markedText(root), inView(root)]).toEqual(["Task 3059", true]);
		await pressFocused("Enter");
		expect(onPick.mock.calls).toEqual([[taskId(3060)]]);
	});

	it("#4: a search goes back to the top, and to a plain list when little is left", async () => {
		const { root } = await long({ chosen: taskId(3001) });
		await typeInto(pickerField(root), "task 12");
		expect([body(root).scrollTop, markedText(root), inView(root)]).toEqual([0, "Task 1200", true]);
		await typeInto(pickerField(root), "task 123");
		expect(pickerTexts(root).slice(0, 2)).toEqual(["Task 1230", "Task 1231"]);
		expect([body(root).scrollTop, inView(root)]).toEqual([0, true]);
	});
});

describe("the Focus page", () => {
	/** The Focus page alone; `redraw` draws it with the state as it is now. */
	async function focusPage(count: number) {
		const h = await appHarness();
		seedTasks(h, count);
		const host = new U1Host(h);
		const root = mountNode(null);
		const redraw = async (visible = true) => {
			render(<FocusSection host={host} state={h.app.store.state} ctx={h.app.queryContext()} visible={visible} />, root);
			await settle();
		};
		await redraw();
		return { h, root, redraw };
	}

	it("#4: draws nothing per task and has no select", async () => {
		const few = await focusPage(5);
		const many = await focusPage(5000);
		expect(many.root.querySelectorAll("*").length).toBe(few.root.querySelectorAll("*").length);
		expect(many.root.querySelector("select")).toBeNull();
	});

	it("#4: a task change reads and sorts no tasks for the card, shown or hidden; only opening the picker does, once", async () => {
		const { h, root, redraw } = await focusPage(500);
		let reads = 0;
		const values = Object.getOwnPropertyDescriptor(Map.prototype, "values")!.value as (this: Map<unknown, unknown>) => MapIterator<unknown>;
		vi.spyOn(Map.prototype, "values").mockImplementation(function (this: Map<unknown, unknown>) {
			if (this === h.app.store.state.tasks) reads++;
			return values.call(this);
		});
		const sort = vi.spyOn(Array.prototype, "sort");
		const bigSorts = () => sort.mock.contexts.filter((a) => (a as unknown[]).length >= 500).length;
		const change = async (visible: boolean) => {
			const { data } = h.store;
			const task: Task = { ...data.tasks.get(taskId(1))!, title: `Call the bank ${visible}` };
			h.store.commit({ ...data, tasks: new Map(data.tasks).set(task.id, task) }, [{ c: "tasks", id: task.id, v: task }]);
			reads = 0;
			sort.mockClear();
			await redraw(visible);
			return [reads, bigSorts()];
		};
		expect([await change(true), await change(false)]).toEqual([[0, 0], [0, 0]]);
		await redraw();
		reads = 0;
		sort.mockClear();
		await click(q(root, ".cp-focus-task-button"));
		expect([reads, bigSorts()]).toEqual([1, 1]);
		expect(await change(true)).toEqual([0, 0]);
	});
});
