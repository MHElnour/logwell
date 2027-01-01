// @vitest-environment happy-dom
// The field of a short list, which stands in place of a system dropdown: it shows the chosen value and opens the list in
// a card beside it.
import { useState } from "preact/hooks";
import { describe, expect, it } from "vitest";
import { ChoiceField } from "../../src/ui/ChoiceField";
import { OptionList } from "../../src/ui/OptionList";
import { click, labelledBy, mountNode, openChoice, pointer, pressFocused, pressKey, q, qa, settle, text } from "./app-helpers";

const OPTIONS = [
	{ id: "inbox", label: "Inbox" },
	{ id: "work", label: "Work" },
];

async function mount(opts: { disabled?: boolean } = {}) {
	const picks: string[] = [];
	function Line() {
		const [value, setValue] = useState("work");
		return (
			<div>
				<span id="line-label">List</span>
				<ChoiceField
					host={{ setIcon: () => undefined }}
					labelledBy="line-label"
					options={OPTIONS}
					value={value}
					disabled={opts.disabled}
					onPick={(id) => {
						picks.push(id);
						setValue(id);
					}}
				/>
				<button type="button" class="after">
					Next
				</button>
			</div>
		);
	}
	const root = mountNode(<Line />);
	await settle();
	const field = q<HTMLButtonElement>(root, '[aria-haspopup="dialog"]');
	const card = () => root.querySelector<HTMLElement>('[role="dialog"]');
	return { root, field, card, picks };
}

describe("the field of a short list", () => {
	it("is named by its label and the chosen value", async () => {
		const { field, card } = await mount();
		expect(labelledBy(field)).toBe("List Work");
		expect(card()).toBeNull();
	});

	it.each([
		// Enter and Space are a click on a button.
		["a click, Enter or Space", (field: HTMLElement) => click(field)],
		["the down arrow", async (field: HTMLElement) => void (await pressKey(field, "ArrowDown"))],
	])("%s opens the list with the focus on the chosen option", async (_way, open) => {
		const { field, card } = await mount();
		expect(field.tagName).toBe("BUTTON");
		field.focus();
		await open(field);
		await settle();
		expect(labelledBy(card()!)).toBe("List");
		expect(qa(card()!, '[role="option"]').map(text)).toEqual(["Inbox", "Work"]);
		expect(text(document.activeElement)).toBe("Work");
		expect(document.activeElement!.getAttribute("aria-selected")).toBe("true");
	});

	it("a pick shows the value, closes the card and gives the field the focus back", async () => {
		const { field, card, picks } = await mount();
		await openChoice(field);
		await pressFocused("ArrowUp");
		await click(document.activeElement);
		await settle();
		expect(picks).toEqual(["inbox"]);
		expect(card()).toBeNull();
		expect(labelledBy(field)).toBe("List Inbox");
		expect(document.activeElement).toBe(field);
	});

	it("Escape closes the card without a pick and gives the field the focus back", async () => {
		const { field, card, picks } = await mount();
		await openChoice(field);
		const escape = await pressFocused("Escape");
		await settle();
		expect(escape.defaultPrevented).toBe(true);
		expect(card()).toBeNull();
		expect(picks).toEqual([]);
		expect(document.activeElement).toBe(field);
	});

	it("a press outside closes the card", async () => {
		const { root, field, card } = await mount();
		await openChoice(field);
		q(root, ".after").dispatchEvent(pointer("mousedown", 0, 0));
		await new Promise((resolve) => window.setTimeout(resolve, 0));
		await settle();
		expect(card()).toBeNull();
	});

	it("a disabled field opens nothing", async () => {
		const { field, card } = await mount({ disabled: true });
		expect(field.disabled).toBe(true);
		// A browser tells a disabled button nothing of a click or a key.
		field.click();
		await settle();
		expect(card()).toBeNull();
	});
});

describe("a short list with several picks", () => {
	const THREE = [...OPTIONS, { id: "home", label: "Home" }];

	async function mountList(start: string[], autoFocus?: boolean) {
		const picks: string[] = [];
		function List() {
			const [value, setValue] = useState(start);
			return (
				<div>
					<span id="lists-label">Lists</span>
					<OptionList
						options={THREE}
						value={value}
						labelledBy="lists-label"
						host={{ setIcon: () => undefined }}
						autoFocus={autoFocus}
						onPick={(id) => {
							picks.push(id);
							setValue(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
						}}
					/>
				</div>
			);
		}
		const root = mountNode(<List />);
		await settle();
		const options = () => qa<HTMLButtonElement>(root, '[role="option"]');
		const chosen = () => options().filter((o) => o.getAttribute("aria-selected") === "true").map((o) => text(o));
		const stops = () => options().filter((o) => o.tabIndex === 0).map((o) => text(o));
		return { root, picks, options, chosen, stops };
	}

	it("says that it takes several picks, and each pick ticks or unticks one", async () => {
		const { root, options, chosen, picks } = await mountList(["work"]);
		expect(q(root, '[role="listbox"]').getAttribute("aria-multiselectable")).toBe("true");
		expect(chosen()).toEqual(["Work"]);
		await click(options()[2]);
		expect(chosen()).toEqual(["Work", "Home"]);
		await click(options()[1]);
		expect(chosen()).toEqual(["Home"]);
		expect(picks).toEqual(["home", "work"]);
	});

	it.each([
		["nothing picked: the first option", [], "Inbox"],
		["one picked: that one", ["work"], "Work"],
		["several picked: the first of them in the list", ["home", "work"], "Work"],
		["a pick that is no option any more: the first option", ["gone"], "Inbox"],
	])("has one Tab stop, with %s", async (_case, start, stop) => {
		const { stops } = await mountList(start);
		expect(stops()).toEqual([stop]);
	});

	it("opens with the focus on the Tab stop when asked to", async () => {
		await mountList(["home", "work"], true);
		expect(text(document.activeElement)).toBe("Work");
	});

	it("moves the focus with the arrows, Home and End without picking", async () => {
		const { options, picks } = await mountList([]);
		options()[0]!.focus();
		for (const [key, at] of [["ArrowDown", "Work"], ["End", "Home"], ["ArrowUp", "Work"], ["Home", "Inbox"]] as const) {
			await pressFocused(key);
			expect(text(document.activeElement)).toBe(at);
		}
		expect(picks).toEqual([]);
	});

	it("a list of one pick does not say it takes several", async () => {
		const { field } = await mount();
		const options = await openChoice(field);
		expect(options[0]!.parentElement!.hasAttribute("aria-multiselectable")).toBe(false);
	});
});
