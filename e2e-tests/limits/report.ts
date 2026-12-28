import { AFTER_MS, analyzeRecording, bundleResolver, type Bundle, combine, type Combined, type Counts, type FunctionTime, garbageByFunction, type HeapNode, LONG_MS, type Part, PARTS, type Place, runCounter, type Runs, type TraceEvent } from "./analyze";
import { LIMITS, summarize } from "./classify";
import { PLANTED, plantedAsOwn } from "./self-test";

// Writes report.md of the profiler (docs/development/performance.md, "Find a bottleneck"). Pure: what a run left behind
// in, text out.

/** What a run in Obsidian leaves in run.json. The recordings are files of their own, which Chrome can open. */
export interface Run {
	/** Date, data, computer and versions, as one line. */
	about: string;
	/** From `loadedBundle`. */
	scriptId: string;
	startLine: number;
	measured: Measured[];
}
export interface Measured {
	id: string;
	name: string;
	limit: keyof typeof LIMITS;
	/** The times of the plain pass, and of the recorded one. */
	plain: number[];
	recorded: number[];
	/** The names of the recordings, one per recorded time. */
	recordings: string[];
	/** Null when that pass was not made. */
	counts: Counts | null;
	memory: HeapNode[] | null;
}

/** Cleanup of memory from this share of the time on is looked into without being asked. */
export const CLEANUP_SHARE = 0.15;
/** Less would show as 0.0 ms. */
const SHOWN_MS = 0.05;
/** Less work than this after the result is not worth a line. */
const BUSY_AFTER_MS = 10;
/** From this share on an action is waiting more than working, so no function is to blame. */
const MOSTLY = 0.5;
/** From this share of a function's own time on, the answer says that it is layout. */
const LAYOUT_SHARE = 0.5;
/** Less forced layout than this is not worth telling. */
const FORCED_MS = 1;
const ROWS = 10;

const PART_NAME: Record<Part, string> = {
	own: "Our code",
	library: "Libraries",
	obsidian: "Obsidian's code",
	layout: "Style and layout",
	paint: "Painting",
	cleanup: "Memory cleanup",
	file: "Waiting for the file",
	waiting: "Other waiting",
	measuring: "The measuring itself",
	unknown: "Unknown",
};

const ms = (value: number): string => `${value >= 10 ? Math.round(value).toLocaleString("en-US") : value.toFixed(1)} ms`;
const percent = (part: number, whole: number): string => `${Math.round((100 * part) / whole)}%`;
const count = (n: number): string => n.toLocaleString("en-US");
const times = (n: number): string => (n === 1 ? "once" : `${count(n)} times`);
const called = (place: Place): string => `\`${place.name}\`${place.where === "" ? "" : ` (${place.where})`}`;

function table(head: string[], rows: string[][]): string[] {
	return [`| ${head.join(" | ")} |`, `| ${head.map((_, i) => (i === 0 ? "---" : "---:")).join(" | ")} |`, ...rows.map((row) => `| ${row.join(" | ")} |`)];
}

export interface Findings {
	name: string;
	limit: keyof typeof LIMITS;
	plain: number[];
	recorded: number[];
	result: Combined;
	/** How often a function ran; null when it is not known. */
	runsOf: (place: Place) => Runs | null;
	whereIs: (offset: number) => string;
	garbage: { place: Place; bytes: number }[] | null;
}

/** The first lines: how long it takes, and what the time goes to. */
export function answer({ name, limit, plain, result, runsOf }: Findings): string {
	const p75 = Math.round(summarize(plain)?.p75 ?? 0);
	const { pass, broke } = LIMITS[limit];
	const verdict = p75 <= pass ? `within the ${count(pass)} ms limit` : p75 <= broke ? `over the ${count(pass)} ms limit` : `far over the ${count(pass)} ms limit, and past the ${count(broke)} ms from which it counts as broke`;
	const time = `${name} takes ${count(p75)} ms, ${verdict}.`;
	const { parts, windowMs, bottleneck } = result;
	if (parts.file + parts.waiting > MOSTLY * windowMs) {
		const waits = `${percent(parts.file + parts.waiting, windowMs)} of it is waiting, not work: ${percent(parts.file, windowMs)} for the file, ${percent(parts.waiting, windowMs)} for anything else.`;
		return `${time} ${waits}`;
	}
	const [largest] = PARTS.filter((part) => part !== "unknown").sort((a, b) => parts[b] - parts[a]);
	if (bottleneck === null) return `${time} The time is spread out: no single function stands out. The largest part is ${PART_NAME[largest!].toLowerCase()}, ${percent(parts[largest!], windowMs)}.`;
	const runs = runsOf(bottleneck.place);
	const ran = runs === null ? "" : ` and runs ${times(runs.runs)}`;
	const caller = bottleneck.place.owner === "own" ? undefined : result.top?.path.filter((place) => place.owner === "own").at(-1);
	const from = caller === undefined ? "" : ` Our code calls it from ${called(caller)}.`;
	// The first function that asks for a size gets the layout of all that changed before it.
	const layout =
		bottleneck.forced < LAYOUT_SHARE * bottleneck.self
			? ""
			: ` Of its ${ms(bottleneck.self)}, ${ms(bottleneck.forced)} is layout: the function is where the browser had to lay out the page, because it asks for a size. The size and the styles of the page may be the cause as much as the function.`;
	return `${time} ${percent(parts.own, windowMs)} of it is our code. ${called(bottleneck.place)} takes ${percent(bottleneck.self, windowMs)}, ${ms(bottleneck.self)} while recorded,${ran === "" ? " more than any other function" : ran}.${from}${layout}`;
}

/** What the app still does once the result is there, which no time of the action holds. */
function afterwards({ after }: Combined): string[] {
	if (after.busyMs < BUSY_AFTER_MS) return [];
	const most = after.top === null || after.top.self < SHOWN_MS ? " No function ran in it: it was work of the browser itself, such as layout, painting or memory cleanup." : ` The function with the most time in it is ${called(after.top.place)}, ${ms(after.top.self)}.`;
	return [`- After the result was there, the window was busy for ${ms(after.busyMs)} of the next ${AFTER_MS} ms. No time here holds that.${most}`];
}

/** The path of calls, one per line. Libraries call themselves over and over, so a run of their calls is one line. */
function pathLines(path: readonly Place[]): string[] {
	const lines: string[] = [];
	let hidden: string[] = [];
	const flush = (): void => {
		const names = [...new Set(hidden.map((where) => /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(where)?.[1] ?? where))];
		if (hidden.length > 0) lines.push(`(${count(hidden.length)} ${hidden.length === 1 ? "call" : "calls"} inside ${names.join(" and ")})`);
		hidden = [];
	};
	for (const [i, place] of path.entries()) {
		if (place.owner === "measuring") continue;
		if (place.owner === "library" && i < path.length - 1) hidden.push(place.where);
		else {
			flush();
			lines.push(called(place));
		}
	}
	return lines.map((line, i) => `${i + 1}. ${line}`);
}

/** The report of one measured action. */
export function report(findings: Findings, about: string): string {
	const { name, plain, recorded, result, runsOf, whereIs, garbage } = findings;
	const { parts, windowMs, functions, top } = result;
	const share = (part: number): string => percent(part, windowMs);
	const functionRows = (list: FunctionTime[], value: (f: FunctionTime) => number): string[][] =>
		list.slice(0, ROWS).map((f) => {
			const runs = runsOf(f.place);
			const busiest = runs?.busiest ? `${count(runs.busiest.runs)} at ${whereIs(runs.busiest.offset).replace(/^.*:/, "line ")}` : "";
			return [called(f.place), ms(value(f)), share(value(f)), runs === null ? "?" : count(runs.runs), busiest];
		});
	const columns = ["Function", "Time", "Share", "Runs", "Its busiest block"];
	const calm = summarize(plain)!;
	const slowed = summarize(recorded)!;
	const slower = Math.round(100 * (slowed.p50 / calm.p50 - 1));
	const forcedInTable = functions.filter((f) => f.place.owner === "own" || f.place.owner === "library").reduce((sum, f) => sum + f.forced, 0);
	const forced = functions.filter((f) => f.forced >= SHOWN_MS).sort((a, b) => b.forced - a.forced);
	const totals = functions.filter((f) => f.place.owner !== "library").sort((a, b) => b.total - a.total);
	return [
		`# ${name}`,
		"",
		answer(findings),
		"",
		about,
		"",
		"## Where the time goes",
		"",
		...table(["Part", "Time", "Share"], [...PARTS].sort((a, b) => parts[b] - parts[a]).map((part) => [PART_NAME[part], ms(parts[part]), share(parts[part])])),
		"",
		`- The real time is ${ms(calm.p50)} at p50, ${ms(calm.p75)} at p75 and ${ms(calm.p90)} at p90, measured ${times(plain.length)} with nothing recorded. The limit is for p75.`,
		`- All other times here were recorded. Recording made it ${Math.abs(slower)}% ${slower < 0 ? "faster" : "slower"} (${ms(slowed.p50)} at p50).`,
		`- The parts add up to ${ms(windowMs)}, the average of ${result.used} of ${count(result.recordings)} recordings${result.used < result.recordings ? " (without the fastest and the slowest)" : ""}. One sample came about every ${result.sampleMs.toFixed(1)} ms.`,
		`- Layout that a function forces counts as time of that function.${forcedInTable < FORCED_MS ? "" : ` In this table it is ${ms(forcedInTable)} of "${PART_NAME.own}" and "${PART_NAME.library}" together.`} The clock runs on for two frames after the result is there, and what is left of them is other waiting.`,
		...afterwards(result),
		"",
		"## Functions",
		"",
		"Runs, and those of the busiest block, were counted in repeats of their own. A question mark means that the function is not in the plugin, or did not run in the counted repeat. The engine merges some short functions into the one that calls them, and their time then counts for the caller.",
		"",
		"The most time of their own, with built-in functions they call and layout they force:",
		"",
		...table(columns, functionRows(functions, (f) => f.self)),
		"",
		"The most time with everything they call, libraries left out:",
		"",
		...table(columns, functionRows(totals, (f) => f.total)),
		"",
		...(top === null ? ["## The way to the top function", "", "No function was seen running."] : [`## The way to \`${top.time.place.name}\``, "", ...pathLines(top.path)]),
		"",
		"## Forced layout, garbage and long stretches",
		"",
		...(forced.length === 0 ? ["No function forced layout."] : ["Layout forced by a function:", "", ...table(["Function", "Time", "Share"], forced.slice(0, ROWS).map((f) => [called(f.place), ms(f.forced), share(f.forced)]))]),
		"",
		...(garbage === null
			? [`Garbage by function was not recorded: cleanup is ${share(parts.cleanup)} of the time. Add \`--memory\` to record it.`]
			: ["Memory that functions create in one go, thrown away or not:", "", ...table(["Function", "Memory"], garbage.slice(0, ROWS).map((g) => [called(g.place), `${count(Math.round(g.bytes / 1024))} KB`]))]),
		"",
		result.long.length === 0
			? `The window was never busy for ${LONG_MS} ms or more at once.`
			: `The window could not react for ${result.long.map((s) => `${ms(s.ms)} (from ${ms(s.at)} on)`).join(", ")}, in the middle recording.`,
		"",
	].join("\n");
}

type Files = Pick<Bundle, "mainJs" | "map"> & {
	/** The events of a recording, by its name. */
	recording: (name: string) => TraceEvent[];
};

/** From what a run left behind to its report. `ok` is false when the self-test missed a planted problem. */
export function reportOf(run: Run, { mainJs, map, recording }: Files, selfTest: boolean): { text: string; ok: boolean } {
	const bundle = bundleResolver({ mainJs, map, scriptId: run.scriptId, startLine: run.startLine });
	const resolve = selfTest ? plantedAsOwn(bundle.resolve) : bundle.resolve;
	const findings = run.measured.map((m): Findings => {
		const runs = m.counts === null ? null : runCounter(m.counts, mainJs);
		return {
			...m,
			result: combine(m.recordings.map((name) => analyzeRecording(recording(name), resolve))),
			runsOf: (place) => (runs === null || place.offset === null ? null : runs(place.offset)),
			whereIs: bundle.whereIs,
			garbage: m.memory === null ? null : garbageByFunction(m.memory, resolve),
		};
	});
	if (!selfTest) return { text: findings.map((f) => report(f, run.about)).join("\n"), ok: true };
	const missed = PLANTED.filter((planted) => {
		const at = run.measured.findIndex((m) => m.id === planted.id);
		return at < 0 || !planted.found(findings[at]!.result);
	});
	const verdict = missed.length === 0 ? `The profiler found all ${PLANTED.length} planted problems.` : `THE PROFILER IS WRONG. It did not find: ${missed.map((planted) => planted.name).join(", ")}.`;
	return { text: ["# Self-test", "", verdict, "", ...findings.map((f) => report(f, run.about).replace(/^#/gm, "##"))].join("\n"), ok: missed.length === 0 };
}
