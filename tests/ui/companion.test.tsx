// @vitest-environment happy-dom
import { render } from "preact";
import { describe, expect, it } from "vitest";
import type { CheckpointSettings } from "../../src/app/settings";
import { PinnedPanel } from "../../src/ui/PinnedTasks";
import type { AppHarness } from "../app/harness";
import { click, mountApp, mountNode, settle, text, U1Host } from "./app-helpers";

// The companion on the panel of pinned tasks: the button that chooses it, and its visit.

class CompanionHost extends U1Host {
	redraw: () => void = () => undefined;
	override async savePins(pins: CheckpointSettings["pinnedTasks"]) {
		await super.savePins(pins);
		this.redraw();
	}
	override async saveCompanion(companion: CheckpointSettings["companion"]) {
		await super.saveCompanion(companion);
		this.redraw();
	}
}

async function mount() {
	const m = await mountApp({}, { host: (h: AppHarness) => new CompanionHost(h) });
	const node = () => <PinnedPanel host={m.host} onOpenTask={() => undefined} />;
	const panel = mountNode(node());
	m.host.redraw = () => render(node(), panel);
	await settle();
	return { ...m, panel };
}

type Mounted = Awaited<ReturnType<typeof mount>>;

const button = (m: Mounted) => m.panel.querySelector<HTMLButtonElement>('button[aria-label="Companion"]')!;
const options = (m: Mounted) => [...m.panel.querySelectorAll<HTMLElement>('[role="option"]')];
const option = (m: Mounted, label: string) => options(m).find((o) => text(o) === label)!;

describe("the companion button", () => {
	it("is in the header with no pins, and opens a card that ticks the chosen one", async () => {
		const m = await mount();
		expect(button(m).closest(".cp-pins-head")).not.toBeNull();
		expect(button(m).querySelector(".cp-icon")?.getAttribute("data-icon")).toBe("smile");
		await click(button(m));
		expect(options(m).map((o) => [text(o), o.getAttribute("aria-selected")])).toEqual([
			["Stub", "true"],
			["Acorn", "false"],
			["Drop", "false"],
			["Newt", "false"],
			["None", "false"],
		]);
		expect(options(m).map((o) => o.querySelectorAll("svg.cp-art").length)).toEqual([1, 1, 1, 1, 0]);
	});

	it("saves a pick and closes the card", async () => {
		const m = await mount();
		await click(button(m));
		await click(option(m, "Newt"));
		expect(m.host.companion).toBe("newt");
		expect(options(m)).toEqual([]);
		await click(button(m));
		expect(option(m, "Newt").getAttribute("aria-selected")).toBe("true");
	});

	it("shows the error of a save that failed", async () => {
		const m = await mount();
		m.host.saveCompanion = async () => {
			throw new Error("The disk is full.");
		};
		await click(button(m));
		await click(option(m, "Drop"));
		expect(m.host.messages).toEqual(["The disk is full."]);
	});
});
