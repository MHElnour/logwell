import { SourceMap } from "node:module";
import { percentile } from "../../tests/perf/measure";

// Turns what the profiler recorded into numbers (docs/development/performance.md, "Find a bottleneck"). Pure: recordings
// and texts in, numbers out. All times are in ms unless a name says otherwise.

// -- what the developer tools give ------------------------------------------------------------------------------------

export interface Frame {
	functionName: string;
	/** 0 for a function of the browser itself. */
	scriptId: string | number;
	url?: string;
	/** From 0, and left out when 0. */
	lineNumber?: number;
	columnNumber?: number;
}
interface SampleNode {
	id: number;
	parent?: number;
	callFrame: Frame;
}
export interface TraceEvent {
	name: string;
	ph: string;
	/** Microseconds, like `dur`. */
	ts: number;
	dur?: number;
	pid: number;
	tid: number;
	cat?: string;
	id?: string;
	id2?: { local?: string };
	args?: {
		data?: { startTime?: number; timeDeltas?: number[]; cpuProfile?: { nodes?: SampleNode[]; samples?: number[] } };
		beginData?: { stackTrace?: unknown[] };
	};
}
export interface FunctionCoverage {
	/** The first range is the whole function, the others are blocks inside it. Offsets count from the start of the script. */
	ranges: { startOffset: number; endOffset: number; count: number }[];
}
export interface HeapNode {
	callFrame: Frame;
	selfSize: number;
	children: HeapNode[];
}

// -- naming functions -------------------------------------------------------------------------------------------------

/** Whose code a function is. `measuring` is the harness itself. */
export type Owner = "own" | "library" | "obsidian" | "measuring";

export interface Place {
	name: string;
	/** File and line, such as "src/app/views.ts:120". */
	where: string;
	owner: Owner;
	/** Where the function starts in main.js, in characters; null when it is not in there. */
	offset: number | null;
}
/** Null for what has no file, such as a built-in function: its time counts for the function that called it. */
export type Resolve = (frame: Frame) => Place | null;

export interface Bundle {
	mainJs: string;
	/** The text of main.js.map, of the same build. */
	map: string;
	/** From `loadedBundle`. */
	scriptId: string;
	startLine: number;
}

const placeKey = (place: Place): string => `${place.name}|${place.where}|${place.offset ?? ""}`;

/** Names the functions of a profiling build by their source file and line. */
export function bundleResolver({ mainJs, map, scriptId, startLine }: Bundle): { resolve: Resolve; whereIs: (offset: number) => string } {
	const payload = JSON.parse(map) as ConstructorParameters<typeof SourceMap>[0];
	const sourceMap = new SourceMap(payload);
	const lineStarts = [0];
	for (let at = mainJs.indexOf("\n"); at >= 0; at = mainJs.indexOf("\n", at + 1)) lineStarts.push(at + 1);
	const sources = new Map<string, string[]>();
	const sourceLine = (source: string, line: number): string => {
		let lines = sources.get(source);
		if (lines === undefined) {
			lines = (payload.sourcesContent[payload.sources.indexOf(source)] ?? "").split("\n");
			sources.set(source, lines);
		}
		return lines[line] ?? "";
	};
	const origin = (line: number, column: number): { source: string; file: string; line: number } | null => {
		const entry = sourceMap.findEntry(line, column);
		if (!("originalSource" in entry)) return null;
		return { source: entry.originalSource, file: entry.originalSource.replace(/^(\.\.\/)+/, ""), line: entry.originalLine };
	};
	const cache = new Map<string, Place | null>();
	const place = (frame: Frame): Place | null => {
		const { functionName, url = "", lineNumber = 0, columnNumber = 0 } = frame;
		if (Number(frame.scriptId) === 0) return null;
		const name = functionName === "" ? "(anonymous)" : functionName;
		if (String(frame.scriptId) !== scriptId) {
			// The harness's own scripts have no address.
			if (url === "") return { name, where: "", owner: "measuring", offset: null };
			const file = url.replace(/^.*\//, "").replace(/\?.*$/, "");
			return { name, where: `${file}:${lineNumber + 1}`, owner: "obsidian", offset: null };
		}
		const line = lineNumber - startLine;
		const offset = (lineStarts[line] ?? 0) + columnNumber;
		const from = origin(line, columnNumber);
		if (from === null) return { name, where: "main.js", owner: "own", offset };
		const isLibrary = from.file.startsWith("node_modules/");
		return { name: isLibrary ? fullName(sourceLine(from.source, from.line), name) : name, where: `${from.file}:${from.line + 1}`, owner: isLibrary ? "library" : "own", offset };
	};
	return {
		resolve: (frame) => {
			const key = `${frame.scriptId}|${frame.lineNumber ?? 0}|${frame.columnNumber ?? 0}|${frame.functionName}`;
			let found = cache.get(key);
			if (found === undefined) {
				found = place(frame);
				cache.set(key, found);
			}
			return found;
		},
		whereIs: (offset) => {
			// The last line that starts at or before it.
			let line = 0;
			for (let end = lineStarts.length; end - line > 1; ) {
				const middle = (line + end) >> 1;
				if (lineStarts[middle]! <= offset) line = middle;
				else end = middle;
			}
			const from = origin(line, offset - (lineStarts[line] ?? 0));
			return from === null ? "main.js" : `${from.file}:${from.line + 1}`;
		},
	};
}

/** A library comes minified (a function called `q`), so its real name is read from the source line it starts on. */
function fullName(line: string, name: string): string {
	if (name.length > 2) return name;
	const m = /function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line) ?? /([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:function|\()/.exec(line);
	return m?.[1] ?? name;
}

// -- one recording ----------------------------------------------------------------------------------------------------

/** What the time went to. Together they are the whole window. */
export const PARTS = ["own", "library", "obsidian", "layout", "paint", "cleanup", "file", "waiting", "measuring", "unknown"] as const;
export type Part = (typeof PARTS)[number];

/** One path of calls, from the outermost to the function that ran, and the time that function spent itself. */
export interface Stack {
	places: Place[];
	ms: number;
	/** The part of `ms` that was style and layout which the function forced. */
	forcedMs: number;
}
/** What went on after the result was on screen. */
export interface After {
	/** How long the window was busy with anything but the measuring, in the `AFTER_MS` after the result. */
	busyMs: number;
	stacks: Map<string, Stack>;
}
export interface Analysis {
	windowMs: number;
	parts: Record<Part, number>;
	stacks: Map<string, Stack>;
	/** Stretches in which the window could not react, longer than `LONG_MS`. */
	long: { at: number; ms: number }[];
	/** How far apart the samples are: nine of ten come within this time of the one before. */
	sampleMs: number;
	after: After;
}

/**
 * A recording runs on for this long after the action (recordedPass), to show what the app still does then. The
 * measuring itself stops the recording only later.
 */
export const AFTER_MS = 200;
/** A longer stretch is what browsers call a long task. */
export const LONG_MS = 50;
/** A sample counts until the next one, but no longer than this: a longer gap means that no samples were taken. */
const MAX_SAMPLE_US = 5000;

const LAYOUT = new Set(["UpdateLayoutTree", "Layout"]);
const PAINT = new Set(["PrePaint", "Paint", "Layerize", "UpdateLayer", "Commit", "CompositeLayers"]);
const CLEANUP = new Set(["MinorGC", "MajorGC", "V8.GC_MC_INCREMENTAL"]);

interface Span {
	start: number;
	end: number;
	/** A script forced this layout. */
	forced: boolean;
}

/** The spans inside the window in order, those that overlap made one, so that nothing nested counts twice. */
function merged(spans: Span[], from: number, to: number): Span[] {
	const out: Span[] = [];
	for (const span of [...spans].sort((a, b) => a.start - b.start)) {
		const start = Math.max(span.start, from);
		const end = Math.min(span.end, to);
		if (end <= start) continue;
		const last = out.at(-1);
		if (last !== undefined && start < last.end) {
			last.end = Math.max(last.end, end);
			last.forced ||= span.forced;
		} else out.push({ start, end, forced: span.forced });
	}
	return out;
}

/** Which of the ordered spans holds a moment, asked for moments in order. */
function follow(spans: readonly Span[]): (t: number) => Span | undefined {
	let i = 0;
	return (t) => {
		while (i < spans.length && spans[i]!.end <= t) i++;
		const span = spans[i];
		return span !== undefined && span.start <= t ? span : undefined;
	};
}

/** The spans of the file operations: each has a begin and an end event with the same id. */
function fileSpans(events: readonly TraceEvent[], to: number): Span[] {
	const spans: Span[] = [];
	const open = new Map<string, number>();
	for (const e of events) {
		if (e.cat !== "node.fs.async") continue;
		const id = `${e.name}|${e.id2?.local ?? e.id ?? ""}`;
		const start = open.get(id);
		if (e.ph === "b") open.set(id, e.ts);
		else if (e.ph === "e" && start !== undefined) {
			spans.push({ start, end: e.ts, forced: false });
			open.delete(id);
		}
	}
	for (const start of open.values()) spans.push({ start, end: to, forced: false });
	return spans;
}

/** The script samples of the main thread, in order: when, and which node of the tree of calls ran. */
function samplesOf(events: readonly TraceEvent[], main: TraceEvent): { nodes: Map<number, SampleNode>; samples: { at: number; node: number }[] } {
	const nodes = new Map<number, SampleNode>();
	const samples: { at: number; node: number }[] = [];
	const profile = events.find((e) => e.name === "Profile" && e.pid === main.pid && e.tid === main.tid);
	let at = profile?.args?.data?.startTime ?? 0;
	for (const e of events) {
		// The chunks come from a thread of their own, with the id of their profile.
		if (profile === undefined || e.name !== "ProfileChunk" || e.pid !== profile.pid || e.id !== profile.id) continue;
		const data = e.args?.data;
		for (const node of data?.cpuProfile?.nodes ?? []) nodes.set(node.id, node);
		for (const [i, node] of (data?.cpuProfile?.samples ?? []).entries()) {
			at += data?.timeDeltas?.[i] ?? 0;
			samples.push({ at, node });
		}
	}
	return { nodes, samples: samples.sort((a, b) => a.at - b.at) };
}

export function analyzeRecording(unordered: readonly TraceEvent[], resolve: Resolve): Analysis {
	const events = [...unordered].sort((a, b) => a.ts - b.ts);
	const first = events.find((e) => e.name === "logwell:start");
	const last = events.filter((e) => e.name === "logwell:end").at(-1);
	if (first === undefined || last === undefined || last.ts <= first.ts) throw new Error("the recording does not hold the start and the end of the action");
	const main = events.filter((e) => e.pid === first.pid && e.tid === first.tid);
	const { nodes, samples } = samplesOf(events, first);

	const paths = new Map<number, Place[]>();
	/** The functions with a file that a node of the tree of calls stands for, outermost first. */
	const pathOf = (id: number): Place[] => {
		const known = paths.get(id);
		if (known !== undefined) return known;
		const node = nodes.get(id);
		const above = node?.parent === undefined ? [] : pathOf(node.parent);
		const place = node === undefined ? null : resolve(node.callFrame);
		const path = place === null ? above : [...above, place];
		paths.set(id, path);
		return path;
	};

	const spansOf = (is: (e: TraceEvent) => boolean): Span[] =>
		main.filter((e) => e.ph === "X" && is(e)).map((e) => ({ start: e.ts, end: e.ts + (e.dur ?? 0), forced: (e.args?.beginData?.stackTrace?.length ?? 0) > 0 }));
	const all = {
		tasks: spansOf((e) => e.name === "RunTask"),
		cleanup: spansOf((e) => CLEANUP.has(e.name)),
		layout: spansOf((e) => LAYOUT.has(e.name)),
		paint: spansOf((e) => PAINT.has(e.name)),
	};

	/** What the time between two moments went to. */
	const split = (from: number, to: number): Pick<Analysis, "parts" | "stacks"> & { tasks: Span[] } => {
		const [tasks, cleanup, layout, paint, files] = [all.tasks, all.cleanup, all.layout, all.paint, fileSpans(main, to)].map((spans) => merged(spans, from, to)) as [Span[], Span[], Span[], Span[], Span[]];
		const parts = Object.fromEntries(PARTS.map((part) => [part, 0])) as Record<Part, number>;
		const stacks = new Map<string, Stack>();
		const charge = (places: Place[], ms: number, forced: boolean): void => {
			parts[places.at(-1)!.owner] += ms;
			const key = places.map(placeKey).join("\n");
			const stack = stacks.get(key) ?? { places, ms: 0, forcedMs: 0 };
			stack.ms += ms;
			if (forced) stack.forcedMs += ms;
			stacks.set(key, stack);
		};

		const cuts = new Set([from, to]);
		for (const span of [tasks, cleanup, layout, paint, files].flat()) cuts.add(span.start).add(span.end);
		for (const { at } of samples) for (const cut of [at, at + MAX_SAMPLE_US]) if (cut > from && cut < to) cuts.add(cut);
		const moments = [...cuts].sort((a, b) => a - b);
		const [task, cleaning, layingOut, painting, onFile] = [follow(tasks), follow(cleanup), follow(layout), follow(paint), follow(files)];
		let next = 0;
		for (let i = 0; i + 1 < moments.length; i++) {
			const t = moments[i]!;
			const ms = (moments[i + 1]! - t) / 1000;
			while (next < samples.length && samples[next]!.at <= t) next++;
			const sample = samples[next - 1];
			const node = sample !== undefined && t < sample.at + MAX_SAMPLE_US ? sample.node : undefined;
			const places = node === undefined ? [] : pathOf(node);
			// What the harness forces by looking for the result, the browser would have done a moment later anyway.
			const script = places.at(-1);
			const layoutNow = layingOut(t);
			if (cleaning(t) !== undefined || (node !== undefined && nodes.get(node)?.callFrame.functionName === "(garbage collector)")) parts.cleanup += ms;
			else if (layoutNow !== undefined) {
				if (layoutNow.forced && script !== undefined && script.owner !== "measuring") charge(places, ms, true);
				else parts.layout += ms;
			} else if (painting(t) !== undefined) parts.paint += ms;
			else if (all.tasks.length > 0 && task(t) === undefined) parts[onFile(t) === undefined ? "waiting" : "file"] += ms;
			else if (script !== undefined) charge(places, ms, false);
			else parts.unknown += ms;
		}
		return { parts, stacks, tasks };
	};

	const gaps = samples.slice(1).map((s, i) => (s.at - samples[i]!.at) / 1000);
	const { parts, stacks, tasks } = split(first.ts, last.ts);
	const after = split(last.ts, last.ts + AFTER_MS * 1000);
	return {
		windowMs: (last.ts - first.ts) / 1000,
		parts,
		stacks,
		long: tasks.map((s) => ({ at: (s.start - first.ts) / 1000, ms: (s.end - s.start) / 1000 })).filter((s) => s.ms >= LONG_MS),
		sampleMs: percentile(gaps, 90),
		after: { busyMs: after.tasks.reduce((sum, s) => sum + (s.end - s.start) / 1000, 0) - after.parts.measuring, stacks: after.stacks },
	};
}

// -- all recordings of an action --------------------------------------------------------------------------------------

export interface FunctionTime {
	key: string;
	place: Place;
	/** Its own time, with the built-in functions it calls and the layout it forces. */
	self: number;
	/** With everything it calls. */
	total: number;
	forced: number;
}
export interface Combined extends Omit<Analysis, "stacks" | "after"> {
	recordings: number;
	/** How many the averages are made of. */
	used: number;
	functions: FunctionTime[];
	/** The function that was on top in enough of the recordings and has enough of the time, or null when there is none. */
	bottleneck: FunctionTime | null;
	/** The function with the most time of its own, and the path of calls that costs it the most. */
	top: { time: FunctionTime; path: Place[] } | null;
	/** How long the window was busy after the result, and the function with the most time of its own in it. */
	after: { busyMs: number; top: FunctionTime | null };
}

/** Named as the bottleneck: on top in this share of the recordings, 4 of 5. */
const ON_TOP = 0.8;
/** And with at least this share of the time: making a smaller one faster changes little. */
const MIN_SHARE = 0.1;

function functionTimes(stacks: Iterable<Stack>): FunctionTime[] {
	const times = new Map<string, FunctionTime>();
	for (const { places, ms, forcedMs } of stacks) {
		const keys = places.map(placeKey);
		for (const [i, place] of places.entries()) {
			if (place.owner === "measuring") continue;
			const key = keys[i]!;
			const time = times.get(key) ?? { key, place, self: 0, total: 0, forced: 0 };
			times.set(key, time);
			// A function that calls itself counts once.
			if (keys.indexOf(key) === i) time.total += ms;
			if (i === places.length - 1) {
				time.self += ms;
				time.forced += forcedMs;
			}
		}
	}
	return [...times.values()].sort((a, b) => b.self - a.self);
}

/** The stacks of several recordings as one, each with its average time. */
function averaged(all: readonly Map<string, Stack>[]): Map<string, Stack> {
	const stacks = new Map<string, Stack>();
	for (const [key, { places, ms, forcedMs }] of all.flatMap((one) => [...one])) {
		const stack = stacks.get(key) ?? { places, ms: 0, forcedMs: 0 };
		stack.ms += ms / all.length;
		stack.forcedMs += forcedMs / all.length;
		stacks.set(key, stack);
	}
	return stacks;
}

/** One answer from all recordings: averages without the fastest and the slowest one, and the function that is on top in most. */
export function combine(all: readonly Analysis[]): Combined {
	if (all.length === 0) throw new Error("there is no recording");
	const ordered = [...all].sort((a, b) => a.windowMs - b.windowMs);
	const used = ordered.length > 2 ? ordered.slice(1, -1) : ordered;
	const mean = (value: (a: Analysis) => number): number => used.reduce((sum, a) => sum + value(a), 0) / used.length;
	const stacks = averaged(used.map((a) => a.stacks));
	const functions = functionTimes(stacks.values());
	const onTop = new Map<string, number>();
	for (const analysis of all) {
		const top = functionTimes(analysis.stacks.values())[0];
		if (top !== undefined) onTop.set(top.key, (onTop.get(top.key) ?? 0) + 1);
	}
	const windowMs = mean((a) => a.windowMs);
	const bottleneck = functions.find((f) => f.self >= MIN_SHARE * windowMs && (onTop.get(f.key) ?? 0) >= Math.ceil(ON_TOP * all.length)) ?? null;
	const time = bottleneck ?? functions[0];
	const paths = [...stacks.values()].filter((s) => time !== undefined && placeKey(s.places.at(-1)!) === time.key).sort((a, b) => b.ms - a.ms);
	return {
		recordings: all.length,
		used: used.length,
		windowMs,
		parts: Object.fromEntries(PARTS.map((part) => [part, mean((a) => a.parts[part])])) as Record<Part, number>,
		functions,
		bottleneck,
		top: time === undefined || paths[0] === undefined ? null : { time, path: paths[0].places },
		// Of the recording in the middle: stretches of two recordings do not line up.
		long: ordered[Math.floor(ordered.length / 2)]!.long,
		sampleMs: mean((a) => a.sampleMs),
		after: { busyMs: mean((a) => a.after.busyMs), top: functionTimes(averaged(used.map((a) => a.after.stacks)).values())[0] ?? null },
	};
}

// -- counts and memory ------------------------------------------------------------------------------------------------

export interface Runs {
	runs: number;
	/** The block inside the function that ran most often, when one ran more often than the function. */
	busiest: { runs: number; offset: number } | null;
}

/** The two counts of `countedPass` for main.js, which starts after `start` characters of its script. */
export interface Counts {
	start: number;
	/** One range per function: its runs. */
	functions: FunctionCoverage[];
	/** With the blocks inside each function, but without the functions the engine leaves out then. */
	blocks: FunctionCoverage[];
}

/** How often the function at an offset of main.js ran. Null when it did not run in the repeat that was counted. */
export function runCounter({ start, functions, blocks }: Counts, mainJs: string): (offset: number) => Runs | null {
	const rangesOf = (counted: readonly FunctionCoverage[], offset: number): FunctionCoverage["ranges"] | null => {
		let found: FunctionCoverage["ranges"] | null = null;
		const at = offset + start;
		// The smallest function around it: a sample gives a function's bracket, a count the word before it.
		for (const { ranges } of counted) {
			const [whole] = ranges;
			if (whole === undefined || at < whole.startOffset || at >= whole.endOffset) continue;
			if (found === null || whole.endOffset - whole.startOffset < found[0]!.endOffset - found[0]!.startOffset) found = ranges;
		}
		// With more than its name in between, that is the function around the one that was not counted.
		return found === null || /[({]/.test(mainJs.slice(found[0]!.startOffset - start, offset)) ? null : found;
	};
	return (offset) => {
		const runs = rangesOf(functions, offset)?.[0]?.count;
		if (runs === undefined) return null;
		const [whole, ...inside] = rangesOf(blocks, offset) ?? [];
		const busiest = inside.reduce((most, block) => (most === undefined || block.count > most.count ? block : most), whole);
		return { runs, busiest: busiest === undefined || busiest === whole ? null : { runs: busiest.count, offset: busiest.startOffset - start } };
	};
}

/** The bytes each function created in one repeat, most first. */
export function garbageByFunction(heads: readonly HeapNode[], resolve: Resolve): { place: Place; bytes: number }[] {
	const found = new Map<string, { place: Place; bytes: number }>();
	const walk = (node: HeapNode, caller: Place | null): void => {
		const place = resolve(node.callFrame) ?? caller;
		if (place !== null && place.owner !== "measuring") {
			const entry = found.get(placeKey(place)) ?? { place, bytes: 0 };
			entry.bytes += node.selfSize / heads.length;
			found.set(placeKey(place), entry);
		}
		for (const child of node.children) walk(child, place);
	};
	for (const head of heads) walk(head, null);
	return [...found.values()].filter((f) => f.bytes > 0).sort((a, b) => b.bytes - a.bytes);
}
