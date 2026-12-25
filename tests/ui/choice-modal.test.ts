// @vitest-environment happy-dom
import type { App } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { choose, prompt } from "../../src/obsidian/modals";
import type { ButtonSpec } from "../../src/ui/host";
import { dialogs } from "../obsidian/fake-dialog";
import { click, settle } from "./app-helpers";

// The one question dialog (`choose`): plain buttons, or, when they say what they do, large options one above the other.

vi.mock("obsidian", async (importOriginal) => {
	const { FakeModal, FakeSetting } = await import("../obsidian/fake-dialog");
	return { ...(await importOriginal<Record<string, unknown>>()), Modal: FakeModal, Setting: FakeSetting };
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
