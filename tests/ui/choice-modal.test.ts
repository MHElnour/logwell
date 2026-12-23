// @vitest-environment happy-dom
import type { App } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { choose } from "../../src/obsidian/modals";
import type { ButtonSpec } from "../../src/ui/host";
import { click, obsidianElement, settle } from "./app-helpers";

// The one question dialog (`choose`): plain buttons, or, when they say what they do, large options one above the other.

interface Dialog {
	modalEl: HTMLElement;
	title: string;
	close(): void;
}
const open = vi.hoisted((): { last: Dialog | null } => ({ last: null }));
vi.mock("obsidian", async (importOriginal) => {
	class FakeModal {
		readonly modalEl = obsidianElement();
		readonly contentEl = this.modalEl.createDiv();
		title = "";
		constructor(readonly app: unknown) {}
		setTitle(title: string): void {
			this.title = title;
		}
		open(): void {
			open.last = this;
			document.body.appendChild(this.modalEl);
			(this as unknown as { onOpen(): void }).onOpen();
		}
		close(): void {
			(this as unknown as { onClose(): void }).onClose();
			this.modalEl.remove();
		}
	}
	class FakeSetting {
		private readonly row: HTMLElement;
		constructor(parent: HTMLElement) {
			this.row = (parent as ReturnType<typeof obsidianElement>).createDiv({ cls: "setting-item" });
		}
		addButton(cb: (b: unknown) => void): this {
			const button = this.row.appendChild(document.createElement("button"));
			const spec = {
				setButtonText: (t: string) => ((button.textContent = t), spec),
				setCta: () => (button.classList.add("mod-cta"), spec),
				setDestructive: () => (button.classList.add("mod-warning"), spec),
				onClick: (fn: () => void) => (button.addEventListener("click", fn), spec),
			};
			cb(spec);
			return this;
		}
	}
	return { ...(await importOriginal<Record<string, unknown>>()), Modal: FakeModal, Setting: FakeSetting };
});

afterEach(() => open.last?.modalEl.remove());

async function ask(message: string, buttons: ButtonSpec<string>[]) {
	const answer = choose({} as App, "Move it?", message, buttons);
	await settle();
	const dialog = open.last!;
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
			["Move to trash", "mod-warning", "setting-item"],
			["Cancel", "", "setting-item"],
		]);
		expect(dialog.modalEl.className).toBe("");
		await click(button("Move"));
		await expect(answer).resolves.toBe("yes");
	});
});
