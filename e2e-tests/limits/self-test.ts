import type { Combined, Resolve } from "./analyze";

// Problems planted in the window to check the profiler itself (`npm run profile -- --self-test`). Each one has a known
// answer. If one is not found, the profiler is wrong, whatever it says about Logwell.

const PLANTED_FILE = "logwell-self-test.js";
const PLANTED_MS = 100;

/**
 * Plain JavaScript for the window, a string for the same reason as RENDERER_SRC. Install it before every repeat with
 * another `n`, so that the engine does not know the code: after a few runs it merges `busyLoop` into the function that
 * calls it, and the samples then name only that one.
 */
export const plantedSrc = (n: number): string => `
// Copy ${n}
const planted = {
	busyLoop() {
		const end = performance.now() + ${PLANTED_MS};
		let x = 0;
		while (performance.now() < end) x += Math.sqrt(x + 1);
		return x;
	},
	forceLayout() {
		const box = document.body.appendChild(document.createElement("div"));
		let height = 0;
		for (let i = 0; i < 200; i++) {
			box.appendChild(document.createElement("p")).textContent = "Row " + i;
			box.style.width = 200 + (i % 50) + "px";
			height += box.offsetHeight;
		}
		box.remove();
		return height;
	},
	waitIdle() {
		return new Promise((resolve) => setTimeout(resolve, ${PLANTED_MS}));
	},
};
window.__limits.planted = async (name) => {
	const t0 = window.__limits.startClock();
	await planted[name]();
	return window.__limits.stopClock(t0);
};
return true;
//# sourceURL=${PLANTED_FILE}
`;

export interface Planted {
	/** The planted function. */
	id: string;
	name: string;
	/** Whether the profiler found it. */
	found: (result: Combined) => boolean;
}

const share = (part: number, whole: number): number => part / whole;

export const PLANTED: readonly Planted[] = [
	{
		id: "busyLoop",
		name: "A function that is busy for 100 ms",
		found: (r) => r.bottleneck?.place.name === "busyLoop" && share(r.bottleneck.self, PLANTED_MS) > 0.8 && share(r.parts.own, r.windowMs) > 0.9,
	},
	{
		id: "forceLayout",
		name: "Layout forced in a loop",
		found: (r) => r.bottleneck?.place.name === "forceLayout" && share(r.bottleneck.forced, r.windowMs) > 0.5,
	},
	{
		id: "waitIdle",
		name: "A wait of 100 ms",
		found: (r) => share(r.parts.waiting, r.windowMs) > 0.9 && share(r.parts.waiting, PLANTED_MS) > 0.9,
	},
];

/** The planted functions stand in for ours, so that the whole way to the answer is checked. */
export const plantedAsOwn =
	(resolve: Resolve): Resolve =>
	(frame) => {
		const place = resolve(frame);
		return place?.where.startsWith(PLANTED_FILE) ? { ...place, owner: "own" } : place;
	};
