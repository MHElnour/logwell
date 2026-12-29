// @vitest-environment happy-dom
import { type App, Scope } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { choose, pick, prompt } from "../../src/obsidian/modals";
import type { ButtonSpec } from "../../src/ui/host";
import { dialogs } from "../obsidian/fake-dialog";
import { click, keydown, settle } from "./app-helpers";

// The one question dialog (`choose`): plain buttons, or, when they say what they do, large options one above the other.

vi.mock("obsidian", async (importOriginal) => {
	const { FakeModal, FakeSetting } = await import("../obsidian/fake-dialog");
	/** Obsidian's picker: Enter calls `selectSuggestion` with the marked item, also while the key repeats. */
	class FakeFuzzySuggestModal extends FakeModal {
		setPlaceholder = () => undefined;
		onOpen() {}
		onClose() {}
		selectSuggestion(item: unknown): void {
			this.close();
			(this as unknown as { onChooseItem(item: unknown): void }).onChooseItem(item);
		}
	}
	return { ...(await importOriginal<Record<string, unknown>>()), Modal: FakeModal, Setting: FakeSetting, FuzzySuggestModal: FakeFuzzySuggestModal };
});

afterEach(() => dialogs.last?.modalEl.remove());

async function ask(message: string, buttons: ButtonSpec<string>[], accent = "") {
	const answer = choose({} as App, "Move it?", message, buttons, "Cancel", undefined, accent);
	await settle();
	const dialog = dialogs.last!;
	const all = () => [...dialog.modalEl.querySelectorAll("button")];
	return { answer, dialog, all, button: (text: string) => all().find((b) => b.textContent.startsWith(text))! };
}
const OPTIONS: ButtonSpec<string>[] = [
	{ label: "Only this date", value: "only", description: "Not possible: the next one is on Oct 9.", disabled: true },
	{ label: "This and all later dates", value: "later", description: "Repeats every Fri." },
];

describe("a question whose buttons say what they do", () => {
	it("#13: shows each option with its line, one that is off with its reason, and starts on the first that is on", async () => {
		const { answer, dialog, all, button } = await ask("", OPTIONS);
		expect(dialog.title).toBe("Move it?");
		expect(dialog.modalEl.querySelector("p")).toBeNull();
		expect(all().map((b) => b.textContent)).toEqual(["Only this date Not possible: the next one is on Oct 9.", "This and all later dates Repeats every Fri.", "Cancel"]);
		expect(all().map((b) => b.getAttribute("aria-disabled"))).toEqual(["true", null, null]);
		// Not the `disabled` attribute: Tab reaches the option, so a screen reader reads the reason.
		expect(all().some((b) => b.disabled)).toBe(false);
		expect(document.activeElement).toBe(button("This and all"));
		await click(button("Only this"));
		expect(dialog.modalEl.isConnected).toBe(true);
		await click(button("This and all"));
		await expect(answer).resolves.toBe("later");
	});

	it.each<[string, (d: Awaited<ReturnType<typeof ask>>) => unknown]>([
		["Cancel", (d) => click(d.button("Cancel"))],
		["closing the dialog, as Escape does", (d) => d.dialog.close()],
	])("#13: %s answers null", async (_name, end) => {
		const d = await ask("", OPTIONS);
		await end(d);
		await expect(d.answer).resolves.toBeNull();
	});

	it("#13: buttons without a line stay plain buttons in one row, with the message above", async () => {
		const { answer, dialog, all, button } = await ask("Move it to Trash?", [{ label: "Move to trash", value: "yes", warning: true }]);
		expect(dialog.modalEl.querySelector("p")?.textContent).toBe("Move it to Trash?");
		expect(all().map((b) => [b.textContent, b.className, b.parentElement!.className])).toEqual([
			["Move to trash", "mod-destructive", "setting-item"],
			["Cancel", "", "setting-item"],
		]);
		expect(dialog.modalEl.classList.contains("checkpoint-choice")).toBe(false);
		expect(dialog.modalEl.classList.contains("checkpoint-icon-picker")).toBe(true);
		await click(button("Move"));
		await expect(answer).resolves.toBe("yes");
	});

	it.each<[string, ButtonSpec<string>[]]>(
		[
			["plain buttons", [{ label: "Move to trash", value: "yes", warning: true }]],
			["large options", OPTIONS],
		],
	)("#247: %s carry .checkpoint-icon-picker and the Logwell accent class", async (_name, buttons) => {
		const d = await ask("Pick one.", buttons, "cp-accent-green");
		expect(d.dialog.modalEl.classList.contains("checkpoint-icon-picker")).toBe(true);
		expect(d.dialog.modalEl.classList.contains("cp-accent-green")).toBe(true);
		d.dialog.close();
		await expect(d.answer).resolves.toBeNull();
	});

	it("#247: prompt carries .checkpoint-icon-picker, .checkpoint-prompt and the Logwell accent class", async () => {
		const answer = prompt({} as App, "Create database", [{ key: "name", label: "Name", value: "Logwell" }], "Create", "cp-accent-purple");
		await settle();
		const dialog = dialogs.last!;
		expect(dialog.modalEl.classList.contains("checkpoint-icon-picker")).toBe(true);
		expect(dialog.modalEl.classList.contains("checkpoint-prompt")).toBe(true);
		expect(dialog.modalEl.classList.contains("cp-accent-purple")).toBe(true);
		const submit = [...dialog.modalEl.querySelectorAll("button")].find((b) => b.textContent === "Create")!;
		await click(submit);
		await expect(answer).resolves.toEqual({ name: "Logwell" });
	});
});

describe("Enter held since before a dialog opened", () => {
	it("#4: presses none of its buttons; the next press does", async () => {
		const { dialog, button } = await ask("", OPTIONS);
		expect(document.activeElement).toBe(button("This and all"));
		// Preventing the key is what stops the click a browser makes of it.
		expect(keydown(document.activeElement!, "Enter", { repeat: true }).defaultPrevented).toBe(true);
		expect(dialog.modalEl.isConnected).toBe(true);
		expect(keydown(document.activeElement!, "Enter").defaultPrevented).toBe(false);
	});

	it("#4: goes on on the button it was pressed on, and submits a field once", async () => {
		void prompt({} as App, "Rename", [{ key: "name", label: "Name", value: "Work" }]);
		await settle();
		const { modalEl } = dialogs.last!;
		for (const [el, goesOn] of [[modalEl.querySelector("button")!, true], [modalEl.querySelector("input")!, false]] as const) {
			expect(keydown(el, "Enter").defaultPrevented).toBe(false);
			expect(keydown(el, "Enter", { repeat: true }).defaultPrevented).toBe(!goesOn);
		}
	});

	it("#4: chooses no item of a picker; the next press does", async () => {
		const picked = pick({} as App, ["Budget.md"], (path) => path, "Choose a note to link");
		const dialog = dialogs.last! as unknown as { modalEl: HTMLElement; selectSuggestion(item: string, e: KeyboardEvent): void };
		dialog.selectSuggestion("Budget.md", new KeyboardEvent("keydown", { key: "Enter", repeat: true }));
		expect(dialog.modalEl.isConnected).toBe(true);
		dialog.selectSuggestion("Budget.md", new KeyboardEvent("keydown", { key: "Enter" }));
		await expect(picked).resolves.toBe("Budget.md");
	});
});

describe("Escape while text is composed in a dialog", () => {
	/** An open dialog in Obsidian's key scopes; `escape` presses the key and tells whether the dialog took it. */
	async function openWith(open: (app: App) => Promise<unknown>) {
		const scopes: Scope[] = [];
		const app = { keymap: { pushScope: (s: Scope) => scopes.push(s), popScope: (s: Scope) => scopes.splice(0, scopes.length, ...scopes.filter((x) => x !== s)) } };
		void open(app as unknown as App);
		await settle();
		const dialog = dialogs.last! as unknown as { modalEl: HTMLElement; scope: Scope; close(): void };
		const scope = new Scope();
		// Obsidian's own handler: it closes the dialog without asking.
		scope.register([], "Escape", () => (dialog.close(), false));
		dialog.scope = scope;
		const field = dialog.modalEl.querySelector("input") ?? dialog.modalEl.appendChild(document.createElement("input"));
		const send = (type: string) => field.dispatchEvent(new Event(type, { bubbles: true }));
		const press = (key: string) => ((scopes.at(-1) ?? scope) as unknown as { press(e: KeyboardEvent): unknown }).press(new KeyboardEvent("keydown", { key }));
		return { dialog, scopes, send, press };
	}

	it.each<[string, (app: App) => Promise<unknown>]>([
		["a dialog with fields", (app) => prompt(app, "Rename", [{ key: "name", label: "Name", value: "Work" }])],
		["a picker", (app) => pick(app, ["Budget.md"], (path) => path, "Choose a note to link")],
	])("#4: only cancels the composition in %s; the next Escape closes it", async (_name, open) => {
		const { dialog, scopes, send, press } = await openWith(open);
		send("compositionstart");
		expect([press("Escape"), dialog.modalEl.isConnected]).toEqual([undefined, true]);
		send("compositionend");
		expect([scopes, press("Escape"), dialog.modalEl.isConnected]).toEqual([[], false, false]);
	});

	it.each(["the focus goes elsewhere", "the dialog closes"])("#4: holds the key no longer once %s", async (end) => {
		const { dialog, scopes, send } = await openWith((app) => prompt(app, "Rename", [{ key: "name", label: "Name", value: "Work" }]));
		send("compositionstart");
		expect(scopes).toHaveLength(1);
		if (end === "the dialog closes") dialog.close();
		else send("focusout");
		expect(scopes).toEqual([]);
	});
});
