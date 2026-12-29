// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { settle } from "./app-helpers";

// The wait every UI test shares.

describe("settle", () => {
	afterEach(() => vi.restoreAllMocks());

	/** Replaces the zero timer and the clock: `timer` gets what the timer should run and a way to let time pass. */
	function stalledTimers(timer: (run: () => void, pass: (ms: number) => void) => void): void {
		let time = 0;
		vi.spyOn(performance, "now").mockImplementation(() => time);
		vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
			timer(run, (ms) => (time += ms));
			return 0;
		}) as unknown as typeof setTimeout);
	}

	it("has run a zero timer, and one that it set, when it returns", async () => {
		let ran = 0;
		setTimeout(() => {
			ran++;
			setTimeout(() => ran++, 0);
		}, 0);

		await settle();

		expect(ran).toBe(2);
	});

	it("fails with a clear message when a zero timer never fires", async () => {
		stalledTimers((_run, pass) => setImmediate(() => pass(60_000)));

		await expect(settle()).rejects.toThrow("a zero timer did not fire");
	});

	it("waits for a timer that runs in the turn after a long stall", async () => {
		let ran = 0;
		stalledTimers((run, pass) =>
			setImmediate(() => {
				pass(60_000);
				setImmediate(() => {
					ran++;
					run();
				});
			}),
		);

		await settle();

		expect(ran).toBe(2);
	});
});
