import { Session } from "node:inspector";
import { Script } from "node:vm";
import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { NOTE_TEXT, type Repeat } from "../../e2e-tests/limits/actions";
import { analyzeRecording, type Analysis, bundleResolver, combine, type Frame, garbageByFunction, type HeapNode, type Owner, type Place, type Resolve, runCounter, type TraceEvent } from "../../e2e-tests/limits/analyze";
import type { LIMITS, Took } from "../../e2e-tests/limits/classify";
import { countedPass, type ScriptCoverage } from "../../e2e-tests/limits/record";
import { answer, type Findings, type Overview, overviewOf, report, reportOf, type Timed } from "../../e2e-tests/limits/report";
import { PLANTED } from "../../e2e-tests/limits/self-test";
import { fakeTickTickSrc } from "../../e2e-tests/limits/sync-fake";
import { parseBlockQuery } from "../../src/parsing/blockQuery";

// The profiler's numbers (docs/development/performance.md, "Find a bottleneck"), checked on small recordings written by
// hand, each with a known answer. The run in Obsidian is local only (`npm run profile -- --self-test`).

const OWNERS: Record<string, Owner> = { own: "own", lib: "library", obs: "obsidian", harness: "measuring" };
/** A function called "own.work" is ours, "lib.render" a library's. A name without a dot is built into the browser. */
const resolve: Resolve = (frame) => {
	const [owner = "", name] = frame.functionName.split(".");
	return name === undefined ? null : { name, where: `${owner}.ts:1`, owner: OWNERS[owner]!, offset: null };
};

const MAIN = { pid: 1, tid: 1 };
const span = (name: string, start: number, end: number, extra: Partial<TraceEvent> = {}): TraceEvent => ({ ...MAIN, name, ph: "X", ts: start * 1000, dur: (end - start) * 1000, ...extra });
const mark = (name: string, at: number): TraceEvent => ({ ...MAIN, name, ph: "I", ts: at * 1000 });
const between = (start: number, end: number): TraceEvent[] => [mark("logwell:start", start), mark("logwell:end", end)];
const forced = { args: { beginData: { stackTrace: [{}] } } };

/** The stack that runs in each stretch ("own.a > lib.b"), with a sample every ms, as the developer tools give it. */
function samples(...stretches: [from: number, to: number, stack: string][]): TraceEvent[] {
	const ids = new Map<string, number>([["", 1]]);
	const nodes: { id: number; parent?: number; callFrame: Frame }[] = [{ id: 1, callFrame: { functionName: "(root)", scriptId: 0 } }];
	const taken: number[] = [];
	const timeDeltas: number[] = [];
	let at = 0;
	for (const [from, to, stack] of stretches) {
		let path = "";
		for (const functionName of stack.split(" > ")) {
			const parent = ids.get(path)!;
			path += `>${functionName}`;
			if (ids.has(path)) continue;
			ids.set(path, nodes.length + 1);
			nodes.push({ id: nodes.length + 1, parent, callFrame: { functionName, scriptId: 1 } });
		}
		for (let t = from; t < to; t++) {
			taken.push(ids.get(path)!);
			timeDeltas.push((t - at) * 1000);
			at = t;
		}
	}
	return [
		{ ...MAIN, name: "Profile", ph: "P", ts: 0, id: "0x1", args: { data: { startTime: 0 } } },
		{ pid: 1, tid: 9, name: "ProfileChunk", ph: "P", ts: 1, id: "0x1", args: { data: { cpuProfile: { nodes, samples: taken }, timeDeltas } } },
	];
}

const analyze = (...events: TraceEvent[]): Analysis => analyzeRecording(events, resolve);
/** The parts that took any time, in whole ms. */
const partsOf = (a: Analysis): Record<string, number> => Object.fromEntries(Object.entries(a.parts).filter(([, v]) => v > 0).map(([k, v]) => [k, Math.round(v)]));
const functionsOf = (a: Analysis): Record<string, { self: number; total: number; forced: number }> =>
	Object.fromEntries(combine([a]).functions.map((f) => [f.place.name, { self: Math.round(f.self), total: Math.round(f.total), forced: Math.round(f.forced) }]));

describe("one recording", () => {
	it("a script is split by whose code runs, and a function's total holds what it calls", () => {
		const a = analyze(...between(0, 60), span("RunTask", 0, 60), ...samples([0, 10, "own.page"], [10, 40, "own.page > lib.render"], [40, 60, "obs.app"]));
		expect(partsOf(a)).toEqual({ own: 10, library: 30, obsidian: 20 });
		expect(functionsOf(a)).toEqual({ render: { self: 30, total: 30, forced: 0 }, app: { self: 20, total: 20, forced: 0 }, page: { self: 10, total: 40, forced: 0 } });
	});

	it("nested events count once", () => {
		const a = analyze(...between(0, 100), span("RunTask", 0, 100), span("RunTask", 10, 60), span("Layout", 10, 50), span("UpdateLayoutTree", 20, 30), span("Layout", 25, 28), span("PrePaint", 50, 90), span("Paint", 60, 70));
		expect(partsOf(a)).toEqual({ layout: 40, paint: 40, unknown: 20 });
	});

	it("layout that a function forces is time of that function", () => {
		const a = analyze(...between(0, 50), span("RunTask", 0, 50), span("UpdateLayoutTree", 10, 15, forced), span("Layout", 15, 40, forced), ...samples([0, 10, "own.page"], [10, 40, "own.page > own.measure > getClientRects"], [40, 50, "own.page"]));
		expect(partsOf(a)).toEqual({ own: 50 });
		expect(functionsOf(a)).toEqual({ measure: { self: 30, total: 30, forced: 30 }, page: { self: 20, total: 50, forced: 0 } });
	});

	it("layout the browser does by itself, or that the harness forces, is no function's", () => {
		const a = analyze(...between(0, 50), span("RunTask", 0, 50), span("Layout", 10, 20), span("Layout", 30, 50, forced), ...samples([0, 30, "own.page"], [30, 50, "harness.look"]));
		expect(partsOf(a)).toEqual({ own: 20, layout: 30 });
	});

	it("memory cleanup inside a script is cleanup, whether an event or only a sample tells of it", () => {
		const a = analyze(...between(0, 40), span("RunTask", 0, 40), span("MinorGC", 10, 15), ...samples([0, 30, "own.page"], [30, 34, "own.page > (garbage collector)"], [34, 40, "own.page"]));
		expect(partsOf(a)).toEqual({ own: 31, cleanup: 9 });
		expect(functionsOf(a)).toEqual({ page: { self: 31, total: 31, forced: 0 } });
	});

	it("time between tasks is waiting, for the file while a file operation runs", () => {
		const io = (name: string, id: string, ph: string, at: number): TraceEvent => ({ ...MAIN, cat: "node.fs.async", name, ph, id2: { local: id }, ts: at * 1000 });
		const a = analyze(
			...between(0, 200),
			span("RunTask", 0, 10),
			span("RunTask", 150, 160),
			io("open", "a", "b", 5),
			io("open", "a", "e", 30),
			// Two at once count once, and one that was still running at the end counts until the end.
			io("write", "a", "b", 25),
			io("read", "b", "b", 25),
			io("read", "b", "e", 40),
			io("write", "a", "e", 50),
			io("close", "c", "b", 190),
			...samples([0, 10, "own.page"], [10, 200, "(idle)"]),
		);
		expect(partsOf(a)).toEqual({ own: 10, file: 50, waiting: 130, unknown: 10 });
	});

	it("nothing before the start or after the end counts", () => {
		const a = analyze(...between(100, 150), span("RunTask", 0, 400), span("Layout", 80, 110), span("Paint", 145, 300), ...samples([0, 120, "own.before"], [120, 140, "own.page"], [140, 400, "own.after"]));
		expect(a.windowMs).toBe(50);
		expect(partsOf(a)).toEqual({ own: 35, layout: 10, paint: 5 });
		expect(functionsOf(a)["page"]).toEqual({ self: 20, total: 20, forced: 0 });
	});

	it("a built-in function is time of the one that called it, a library's own function is not", () => {
		const a = analyze(...between(0, 30), span("RunTask", 0, 30), ...samples([0, 10, "own.page > sort"], [10, 30, "own.page > lib.render > setAttribute"]));
		expect(partsOf(a)).toEqual({ own: 10, library: 20 });
	});

	it("a function that calls itself counts once in its total", () => {
		const a = analyze(...between(0, 20), span("RunTask", 0, 20), ...samples([0, 20, "own.walk > lib.each > own.walk"]));
		expect(functionsOf(a)).toEqual({ walk: { self: 20, total: 20, forced: 0 }, each: { self: 0, total: 20, forced: 0 } });
	});

	it("events of other threads and processes do not count", () => {
		const a = analyze(...between(0, 20), span("RunTask", 0, 20), span("Layout", 0, 20, { tid: 2 }), span("MajorGC", 0, 20, { pid: 2 }), ...samples([0, 20, "own.page"]));
		expect(partsOf(a)).toEqual({ own: 20 });
	});

	it.each([
		["no samples at all", [span("RunTask", 0, 30)], { waiting: 70, unknown: 30 }],
		["samples that stop count on for 5 ms at most", [span("RunTask", 0, 100), ...samples([0, 21, "own.page"], [60, 100, "own.page"])], { own: 65, unknown: 35 }],
		["no tasks: waiting cannot be told from work", samples([0, 40, "own.page"], [40, 100, "(idle)"]), { own: 40, unknown: 60 }],
	] as const)("a missing part is unknown: %s", (_name, events, expected) => {
		expect(partsOf(analyze(...between(0, 100), ...events))).toEqual(expected);
	});

	it.each([
		["the start", [mark("logwell:end", 5)]],
		["the end", [mark("logwell:start", 5)]],
		["either", []],
	])("a recording without a mark for %s is refused", (_name, marks) => {
		expect(() => analyze(...marks, span("RunTask", 0, 10))).toThrow(/does not hold the start and the end/);
	});

	it("lists the stretches of 50 ms and more in which the window could not react", () => {
		const a = analyze(...between(100, 400), span("RunTask", 60, 170), span("RunTask", 105, 165), span("RunTask", 200, 240), span("RunTask", 300, 350));
		expect(a.long).toEqual([{ at: 0, ms: 70 }, { at: 200, ms: 50 }]);
	});

	it("work after the result is kept apart, without the waiting, the measuring and what comes when the recording stops", () => {
		const a = analyze(
			...between(0, 50),
			span("RunTask", 0, 70),
			span("RunTask", 100, 130),
			span("RunTask", 150, 155),
			// Past the 200 ms after the result.
			span("RunTask", 240, 300),
			...samples([0, 50, "own.page"], [50, 70, "own.page > own.late"], [100, 110, "own.page"], [110, 130, "lib.render"], [150, 155, "harness.reply"], [240, 300, "own.stop"]),
		);
		expect(partsOf(a)).toEqual({ own: 50 });
		expect(Math.round(a.after.busyMs)).toBe(60);
		const { after } = combine([a]);
		expect(after.top).toMatchObject({ place: { name: "late" }, self: 20 });
	});

	it("nothing is busy after a result that nothing follows", () => {
		expect(analyze(...between(0, 50), span("RunTask", 0, 50), ...samples([0, 50, "own.page"], [50, 250, "(idle)"])).after.busyMs).toBe(0);
	});

	it("the parts add up to the window", () => {
		const a = analyze(...between(3.3, 97.7), span("RunTask", 1.1, 44.4), span("RunTask", 60.6, 99.9), span("Layout", 12.3, 23.4, forced), span("MinorGC", 20.2, 25.5), span("Paint", 61.1, 63.3), ...samples([0, 40, "own.page > lib.render"], [60, 80, "obs.app"]));
		const sum = Object.values(a.parts).reduce((x, y) => x + y, 0);
		expect(Math.abs(sum - a.windowMs) / a.windowMs).toBeLessThan(0.02);
	});
});

/** A repeat that is judged by the time it took. */
const tookOf = (ms: number): Took => ({ ms, stall: null });

/** A recording of `ms` in which each function runs alone for its time, all of it in one task unless some is idle. */
function recordingOf(times: Record<string, number>, idle = 0): Analysis {
	let at = 0;
	const stretches = Object.entries(times).map(([stack, ms]): [number, number, string] => [at, (at += ms), stack]);
	return analyze(...between(0, at + idle), span("RunTask", 0, at), ...samples(...stretches));
}

describe("all recordings of an action", () => {
	const slowA = recordingOf({ "own.a": 60, "own.b": 40 });
	const slowB = recordingOf({ "own.a": 40, "own.b": 60 });

	it.each([
		["5 of 5", [slowA, slowA, slowA, slowA, slowA], "a"],
		["4 of 5", [slowA, slowB, slowA, slowA, slowA], "a"],
		["3 of 5", [slowA, slowB, slowA, slowB, slowA], null],
	])("a function on top in %s recordings", (_name, recordings, expected) => {
		expect(combine(recordings).bottleneck?.place.name ?? null).toBe(expected);
	});

	it.each([
		["10%", 10, "a"],
		["less than 10%", 9, null],
	])("a function on top in every recording with %s of the time", (_name, ms, expected) => {
		const others = Array.from({ length: 20 }, (_, i): [number, number, string] => [ms + 4 * i, ms + 4 * (i + 1), `lib.f${i}`]);
		const a = analyze(...between(0, 100), span("RunTask", 0, 100), ...samples([0, ms, "own.a"], ...others, [ms + 80, 100, "(program)"]));
		expect(combine([a, a, a, a, a]).bottleneck?.place.name ?? null).toBe(expected);
	});

	it("averages without the fastest and the slowest", () => {
		const c = combine([10, 20, 30, 40, 500].map((ms) => recordingOf({ "own.a": ms })));
		expect(c).toMatchObject({ recordings: 5, used: 3, windowMs: 30 });
		expect(c.functions[0]!.self).toBeCloseTo(30);
	});

	it("the path is the one that costs the top function the most", () => {
		const c = combine([recordingOf({ "own.page > own.work": 10, "own.other > lib.each > own.work": 30, "own.page": 5 })]);
		expect(c.top?.path.map((p) => p.name)).toEqual(["other", "each", "work"]);
	});
});

describe("naming functions", () => {
	const build = (sourcefile: string, code: string) => {
		const out = transformSync(code, { sourcefile, sourcemap: "external", sourcesContent: true, minify: sourcefile.includes("node_modules"), loader: "ts" });
		return { mainJs: out.code, map: out.map };
	};
	const at = (text: string, part: string): { lineNumber: number; columnNumber: number } => {
		const before = text.slice(0, text.indexOf(part)).split("\n");
		return { lineNumber: before.length - 1, columnNumber: before.at(-1)!.length };
	};

	it("gives our file and line, also when lines come before the plugin's code", () => {
		const { mainJs, map } = build("src/app/views.ts", "type X = 1;\n\n\nexport function buildList() {\n\treturn 1;\n}\n");
		const place = at(mainJs, "()");
		const { resolve: name, whereIs } = bundleResolver({ mainJs, map, scriptId: "7", startLine: 2 });
		expect(name({ functionName: "buildList", scriptId: 7, url: "app://x", ...place, lineNumber: place.lineNumber + 2 })).toMatchObject({ name: "buildList", where: "src/app/views.ts:4", owner: "own" });
		expect(whereIs(mainJs.indexOf("return"))).toBe("src/app/views.ts:5");
	});

	it("gives a library's function the name it has in its source", () => {
		const { mainJs, map } = build("../../node_modules/preact/src/diff.js", "export function diffChildren(a, b) {\n\treturn a + b;\n}\n");
		const { resolve: name } = bundleResolver({ mainJs, map, scriptId: "7", startLine: 0 });
		expect(name({ functionName: "q", scriptId: "7", ...at(mainJs, "function") })).toMatchObject({ name: "diffChildren", where: "node_modules/preact/src/diff.js:1", owner: "library" });
	});

	it.each([
		["Obsidian's code", { functionName: "render", scriptId: 3, url: "app://obsidian.md/app.js?v=1", lineNumber: 11 }, { name: "render", where: "app.js:12", owner: "obsidian" }],
		["the harness, which has no address", { functionName: "step", scriptId: 4 }, { name: "step", where: "", owner: "measuring" }],
		["a built-in function", { functionName: "sort", scriptId: 0 }, null],
	] as const)("tells %s", (_name, frame, expected) => {
		const { mainJs, map } = build("src/a.ts", "export const a = 1;\n");
		const place = bundleResolver({ mainJs, map, scriptId: "7", startLine: 0 }).resolve(frame);
		if (expected === null) expect(place).toBeNull();
		else expect(place).toMatchObject(expected);
	});
});

describe("counts and memory", () => {
	it("finds the runs of a function and its busiest block, and never those of the function around it", () => {
		const range = (startOffset: number, endOffset: number, count: number) => ({ startOffset, endOffset, count });
		const mainJs = "function a() { loop(() => 1); function b() {} (() => 2)(); } function c() {}";
		const [a, b, c] = ["function a", "function b", "function c"].map((text) => mainJs.indexOf(text)) as [number, number, number];
		const arrow = mainJs.indexOf("() => 2");
		// Obsidian puts 100 characters before main.js. The second arrow function and `c` did not run, and `b` is missing
		// among the blocks.
		const whole = range(100 + a, 100 + c - 1, 1);
		const functions = [{ ranges: [whole] }, { ranges: [range(100 + b, 100 + arrow - 2, 20)] }];
		const runs = runCounter({ start: 100, functions, blocks: [{ ranges: [whole, range(115, 128, 5000), range(130, 135, 7)] }] }, mainJs);
		expect(runs(a + "function a".length)).toEqual({ runs: 1, busiest: { runs: 5000, offset: 15 } });
		expect(runs(b + "function b".length)).toEqual({ runs: 20, busiest: null });
		expect(runs(arrow)).toBeNull();
		expect(runs(c + "function c".length)).toBeNull();
	});

	it("counts every function that ran in a real engine, also a hot one without a branch or a loop", async () => {
		const mainJs = "(function () { function hot(x) { return x * 2 + 1; } function each(n) { let sum = 0; for (let i = 0; i < n; i++) sum += hot(i); return sum; } return each; })()";
		const session = new Session();
		session.connect();
		try {
			let each = (_n: number): number => 0;
			let loads = 0;
			// The engine keeps the code of a text it knows, so each load is another one.
			const load = (): void => {
				each = new Script(`${mainJs} // ${++loads}`, { filename: "profiler-count-test.js" }).runInThisContext() as typeof each;
			};
			const send = (method: string, params?: Record<string, unknown>) =>
				new Promise<Record<string, unknown>>((resolve, reject) => session.post(method, params, (error, result) => (error === null ? resolve(result as Record<string, unknown>) : reject(new Error(error.message)))));
			// Hot before the counting starts, as in the passes before it.
			load();
			for (let i = 0; i < 200; i++) each(10_000);
			const repeat: Repeat = (around) => around(() => Promise.resolve({ ms: each(50_000), stall: null }));
			const { functions, blocks } = await countedPass({ send }, () => Promise.resolve(load()), repeat);
			const of = (scripts: ScriptCoverage[]) => scripts.filter((s) => (s as unknown as { url: string }).url === "profiler-count-test.js").at(-1)!.functions;
			const runs = runCounter({ start: 0, functions: of(functions), blocks: of(blocks) }, mainJs);
			expect(runs(mainJs.indexOf("(x)"))).toEqual({ runs: 50_000, busiest: null });
			expect(runs(mainJs.indexOf("(n)"))).toMatchObject({ runs: 1, busiest: { runs: 50_000 } });
		} finally {
			session.disconnect();
		}
	});

	it("sums what each function creates over its places in the tree, per repeat, without the harness", () => {
		const node = (functionName: string, selfSize: number, ...children: HeapNode[]): HeapNode => ({ callFrame: { functionName, scriptId: 1 }, selfSize, children });
		const head = node("(root)", 5, node("harness.step", 100, node("own.page", 10, node("concat", 20), node("own.row", 60))), node("own.row", 40));
		expect(garbageByFunction([head, head], resolve).map((g) => [g.place.name, g.bytes])).toEqual([["row", 100], ["page", 30]]);
	});
});

describe("the report", () => {
	const place = (name: string, owner: Owner): Place => ({ name, where: `src/${name}.ts:120`, owner, offset: null });
	const findings = (recordings: Analysis[], plainMs: number, extra: Partial<Findings> = {}): Findings => ({
		name: "Calendar month",
		limit: "render",
		plain: Array<Took>(20).fill(tookOf(plainMs)),
		recorded: recordings.map((r) => tookOf(r.windowMs)),
		result: combine(recordings),
		runsOf: () => ({ runs: 5000, busiest: null }),
		whereIs: () => "src/a.ts:1",
		garbage: null,
		...extra,
	});
	const five = (a: Analysis): Analysis[] => Array<Analysis>(5).fill(a);

	it.each([
		[
			"a clear bottleneck over the limit",
			findings(five(recordingOf({ "own.work": 140, "own.page": 40, "lib.render": 120 })), 287),
			"Calendar month takes 287 ms, over the 200 ms limit. 60% of it is our code. `work` (own.ts:1) takes 47%, 140 ms while recorded, and runs 5,000 times.",
		],
		[
			"a clear bottleneck in a library, with our caller",
			findings(five(recordingOf({ "own.page > own.dates > lib.parse": 90, "own.page": 10 })), 100),
			"Calendar month takes 100 ms, within the 200 ms limit. 10% of it is our code. `parse` (lib.ts:1) takes 90%, 90 ms while recorded, and runs 5,000 times. Our code calls it from `dates` (own.ts:1).",
		],
		[
			"time spread out",
			findings([recordingOf({ "own.a": 60, "own.b": 40 }), recordingOf({ "own.a": 40, "own.b": 60 })], 600),
			"Calendar month takes 600 ms, far over the 200 ms limit, and past the 500 ms from which it counts as broke. The time is spread out: no single function stands out. The largest part is our code, 100%.",
		],
		[
			"mostly waiting",
			findings(five(recordingOf({ "own.work": 20 }, 80)), 200),
			"Calendar month takes 200 ms, within the 200 ms limit. 80% of it is waiting, not work: 0% for the file, 80% for anything else.",
		],
	])("starts with the answer: %s", (_name, found, expected) => {
		expect(answer(found)).toBe(expected);
		expect(report(found, "about").split("\n").slice(0, 3)).toEqual(["# Calendar month", "", expected]);
	});

	/** 100 ms of which our function has 40, some of it layout it forces. */
	const layoutOf = (forcedMs: number): Analysis => analyze(...between(0, 100), span("RunTask", 0, 100), span("Layout", 0, forcedMs, forced), ...samples([0, 40, "own.gap"], [40, 70, "lib.render"], [70, 100, "own.page"]));

	it.each([
		["half of its time", 20, " Of its 40 ms, 20 ms is layout: the function is where the browser had to lay out the page, because it asks for a size. The size and the styles of the page may be the cause as much as the function."],
		["less than half of its time", 19, ""],
	])("the answer says when the named function forces layout for %s", (_name, forcedMs, expected) => {
		const found = findings(five(layoutOf(forcedMs)), 100);
		expect(answer(found)).toBe(`Calendar month takes 100 ms, within the 200 ms limit. 70% of it is our code. \`gap\` (own.ts:1) takes 40%, 40 ms while recorded, and runs 5,000 times.${expected}`);
	});

	it.each([
		["1 ms or more, in our code and in libraries", [span("Layout", 0, 0.6, forced), span("Layout", 50, 50.4, forced)], ' In this table it is 1.0 ms of "Our code" and "Libraries" together.'],
		["less than 1 ms", [span("Layout", 0, 0.5, forced), span("Layout", 50, 50.4, forced)], ""],
		["1 ms or more, but in Obsidian's code", [span("Layout", 80, 90, forced)], ""],
	])("the table's note tells how much is forced layout: %s", (_name, layouts, expected) => {
		const a = analyze(...between(0, 100), span("RunTask", 0, 100), ...layouts, ...samples([0, 40, "own.gap"], [40, 70, "lib.render"], [70, 100, "obs.app"]));
		expect(report(findings([a], 100), "about")).toContain(`\n- Layout that a function forces counts as time of that function.${expected} The clock runs on`);
	});

	it("has its parts in order, and says how much slower the recorded pass was", () => {
		const text = report(findings(five(recordingOf({ "own.page > lib.a > lib.b > own.work": 110 })), 100), "about");
		expect(text.match(/^## .*/gm)).toEqual(["## Where the time goes", "## Functions", "## The way to `work`", "## Forced layout, garbage and long stretches"]);
		expect(text).toContain("10% slower");
		expect(text).toContain("1. `page` (own.ts:1)\n2. (2 calls inside lib.ts:1)\n3. `work` (own.ts:1)");
		expect(text).toContain("Garbage by function was not recorded: cleanup is 0% of the time.");
		expect(text).toContain("The window could not react for 110 ms (from 0.0 ms on)");
	});

	it.each([
		["10 ms or more", "own.late", 10, "busy for 10 ms of the next 200 ms. No time here holds that. The function with the most time in it is `late` (own.ts:1), 10 ms."],
		["no function in it", "(program)", 30, "busy for 30 ms of the next 200 ms. No time here holds that. No function ran in it: it was work of the browser itself, such as layout, painting or memory cleanup."],
		["less than 10 ms", "own.late", 9, null],
	])("tells of work after the result: %s", (_name, stack, late, expected) => {
		const a = analyze(...between(0, 40), span("RunTask", 0, 40 + late), ...samples([0, 40, "own.page"], [40, 40 + late, stack], [40 + late, 300, "(idle)"]));
		const line = report(findings([a], 40), "about").split("\n").find((l) => l.includes("After the result"));
		expect(line ?? null).toBe(expected === null ? null : `- After the result was there, the window was ${expected}`);
	});

	it("lists the functions that forced layout, without those that show as 0.0 ms", () => {
		const layouts = analyze(...between(0, 40), span("RunTask", 0, 40), span("Layout", 0, 10, forced), span("Layout", 20, 20.01, forced), ...samples([0, 20, "own.gap"], [20, 40, "own.row"]));
		const text = report(findings([layouts], 40), "about");
		expect(text).toContain("| Function | Time | Share |\n| --- | ---: | ---: |\n| `gap` (own.ts:1) | 10 ms | 25% |\n\nGarbage");
	});

	it("shows garbage when it was recorded, the busiest block, and a question mark for a function that was not counted", () => {
		const found = findings(five(recordingOf({ "own.work": 30, "own.page": 10 })), 30, {
			garbage: [{ place: place("row", "own"), bytes: 2_048_000 }],
			runsOf: (p) => (p.name === "work" ? { runs: 1, busiest: { runs: 9000, offset: 5 } } : null),
			whereIs: () => "src/work.ts:33",
		});
		const text = report(found, "about");
		expect(text).toContain("| `row` (src/row.ts:120) | 2,000 KB |");
		expect(text).toContain("| `work` (own.ts:1) | 30 ms | 75% | 1 | 9,000 at line 33 |");
		expect(text).toContain("| `page` (own.ts:1) | 10 ms | 25% | ? |  |");
		expect(text).toContain("The window was never busy for 50 ms or more at once.");
	});
});

describe("an action that has to be smooth", () => {
	const stalls = (...ms: number[]): Took[] => ms.map((stall) => ({ ms: 1200, stall }));
	const busy = recordingOf({ "own.work": 120, "own.page": 10 }, 870);
	const smooth = (plain: Took[], extra: Partial<Findings> = {}): Findings => ({
		name: "Scroll a long list",
		limit: "smooth",
		plain,
		recorded: stalls(130),
		result: combine([busy]),
		runsOf: () => null,
		whereIs: () => "",
		garbage: null,
		...extra,
	});

	it.each([
		["short stretches are never called 0 ms", stalls(0, 0, 0, 80), "Scroll a long list: the longest stretch without a reaction is under 50 ms, within the 50 ms limit."],
		["a long one is over", stalls(0, 120, 120, 120), "Scroll a long list: the longest stretch without a reaction is 120 ms, over the 50 ms limit."],
		["a very long one is broke", stalls(300), "Scroll a long list: the longest stretch without a reaction is 300 ms, far over the 50 ms limit, and past the 200 ms from which it counts as broke."],
	])("%s", (_name, plain, expected) => {
		expect(answer(smooth(plain)).startsWith(expected)).toBe(true);
	});

	it("names the function although the window mostly waits for the next frame", () => {
		expect(answer(smooth(stalls(120)))).toContain("`work` (own.ts:1) takes 12%");
	});

	it("shows the whole time only where it says something, and not as judged", () => {
		expect(report(smooth(stalls(0)), "about")).not.toContain("in all");
		expect(report(smooth(stalls(0), { showsTotal: true }), "about")).toContain("- It takes 1,200 ms in all at p75. No limit judges that.");
	});

	it("takes the stretch of a recording from the recording", () => {
		const events = [...between(100, 400), span("RunTask", 60, 170), span("RunTask", 200, 240), ...samples([100, 170, "page"], [170, 400, "(idle)"])];
		const { code, map } = transformSync("export const a = 1;", { sourcemap: "external" });
		const measured = [{ id: "scroll-list", name: "Scroll a long list", limit: "smooth" as const, plain: stalls(0), recorded: stalls(0), recordings: ["one"], counts: null, memory: null }];
		const { text } = reportOf({ about: "about", scriptId: "7", startLine: 0, measured }, { mainJs: code, map, recording: () => events }, false);
		expect(text).toContain("The longest stretch was then 70 ms at p50.");
	});
});

describe("the overview", () => {
	const timed = (id: string, limit: keyof typeof LIMITS, took: Took[], extra: Partial<Timed> = {}): Timed => ({ id, name: `Name of ${id}`, limit, plain: took, ...extra });
	const all = (ms: number, stall: number | null = null): Took[] => Array<Took>(20).fill({ ms, stall });
	const run = (measured: Timed[], extra: Partial<Overview> = {}): Overview => ({ about: "about", data: "everything:50000", rounds: { done: 20, planned: 20 }, measured, failed: [], ...extra });
	const calm = [timed("open", "open", all(900).slice(0, 5)), timed("list", "render", all(150)), timed("scroll", "smooth", all(1000, 0)), timed("sync", "smooth", all(400, 50), { showsTotal: true })];
	const answerOf = (overview: Overview): string => overviewOf(overview).text.split("\n")[2]!;

	it.each([
		["nothing over", run(calm), "Nothing is over its limit. Name of sync is the closest, with 100% of its limit."],
		[
			"one over",
			run([...calm, timed("board", "render", all(312))]),
			"1 of 5 actions is over its limit, none of them so far that it counts as broke. The worst: Name of board (312 ms of 200 ms). Name of sync is the closest of the others, with 100% of its limit.",
		],
		[
			"many over, and only the worst three by name",
			run([...calm, timed("board", "render", all(312)), timed("matrix", "render", all(7805)), timed("day", "render", all(250)), timed("drag", "smooth", all(700, 260))]),
			"4 of 8 actions are over their limit, 2 of them so far that it counts as broke. The worst: Name of matrix (7,805 ms of 200 ms), Name of drag (260 ms of 50 ms), Name of board (312 ms of 200 ms). Name of sync is the closest of the others, with 100% of its limit.",
		],
		["a failure", run(calm.slice(0, 1), { failed: [{ name: "Tag", error: "timed out" }] }), "Nothing that was measured is over its limit. Name of open is the closest, with 90% of its limit. One action failed: Tag."],
		["a stop", run(calm.slice(1, 2), { rounds: { done: 7, planned: 20 } }), "Nothing is over its limit. Name of list is the closest, with 75% of its limit. The run was stopped after 7 of 20 rounds."],
	])("starts with the answer: %s", (_name, overview, expected) => {
		expect(answerOf(overview)).toBe(expected);
	});

	it("ranks by the share of the limit, with what is too short to be measured last", () => {
		const { text } = overviewOf(run([...calm, timed("board", "render", [...all(100).slice(0, 14), ...all(312).slice(0, 6)])]));
		expect(text.split("\n").filter((line) => line.startsWith("| Name"))).toEqual([
			"| Name of board | 100 ms | 312 ms | 312 ms | 200 ms | 156% | slow |",
			"| Name of sync | 50 ms | 50 ms | 50 ms | 50 ms | 100% | pass |",
			"| Name of open (5 times) | 900 ms | 900 ms | 900 ms | 1,000 ms | 90% | pass |",
			"| Name of list | 150 ms | 150 ms | 150 ms | 200 ms | 75% | pass |",
			"| Name of scroll | under 50 ms | under 50 ms | under 50 ms | 50 ms | under 100% | pass |",
		]);
		expect(text).toContain("- Name of sync takes 400 ms in all at p75. No limit judges that.");
	});

	it.each([
		[1999, "1000%"],
		[2000, "10 times"],
		[87_428, "437 times"],
	])("gives the share of %i ms of 200 ms as %s", (ms, share) => {
		expect(overviewOf(run([timed("board", "render", all(ms))])).text).toContain(`| 200 ms | ${share} | broke |`);
	});

	it("gives the commands that zoom in on the slowest three", () => {
		const commands = overviewOf(run(calm)).text.split("\n").filter((line) => line.includes("npm run"));
		expect(commands).toEqual(["sync", "open", "list"].map((id) => `    npm run profile -- ${id} --data everything:50000`));
	});

	it("lists what failed with its error, and says so", () => {
		const { text, ok } = overviewOf(run(calm, { failed: [{ name: "Tag", error: "not found:\n  tag Work" }] }));
		expect(ok).toBe(false);
		expect(text).toContain("## Failed\n\n- Tag: not found: tag Work\n");
		expect(overviewOf(run(calm)).ok).toBe(true);
	});
});

describe("what the profiler puts into Obsidian", () => {
	it("a note of ten blocks without a mistake", () => {
		const blocks = [...NOTE_TEXT.matchAll(/^```logwell\n([\s\S]*?)\n```$/gmu)].map((m) => parseBlockQuery(m[1]!));
		expect(blocks).toHaveLength(10);
		expect(blocks.flatMap((block) => block.errors)).toEqual([]);
		expect(blocks[0]!.filters).toEqual({ list: "Big list" });
	});

	it("the TickTick of the tests as a script of its own", async () => {
		const made = new Script(`(function () { const window = {}; ${await fakeTickTickSrc()}; return window.__limitsFake; })()`).runInThisContext() as { FakeTickTick: new (clock: { now: () => Date }) => { addProject(name: string): { name: string } } };
		expect(new made.FakeTickTick({ now: () => new Date() }).addProject("Synced list").name).toBe("Synced list");
	});
});

describe("the self-test", () => {
	const good = {
		busyLoop: recordingOf({ "own.planted > own.busyLoop": 100, "own.planted": 1 }),
		forceLayout: analyze(...between(0, 100), span("RunTask", 0, 100), span("Layout", 10, 90, forced), ...samples([0, 100, "own.planted > own.forceLayout"])),
		waitIdle: analyze(...between(0, 101), span("RunTask", 0, 1), ...samples([0, 1, "own.planted"], [1, 101, "(idle)"])),
	};

	it.each(PLANTED)("$name: is found, and is missed when another function or no wait shows up", ({ id, found }) => {
		expect(found(combine([good[id as keyof typeof good]]))).toBe(true);
		const other = recordingOf({ "own.planted": 60, "lib.render": 40 });
		expect(found(combine([other]))).toBe(false);
	});

	/** What a run leaves behind when the recordings are these, under names the real resolver gives. */
	const run = (missing: string | null) => {
		const frame = (functionName: string) => ({ functionName, scriptId: 5, url: "logwell-self-test.js" });
		const recording = (name: string): TraceEvent[] => {
			const id = name.replace(/-1$/, "");
			if (id === "waitIdle") return [...between(0, 101), span("RunTask", 0, 1)];
			const events = [...between(0, 100), span("RunTask", 0, 100), ...(id === "forceLayout" ? [span("Layout", 10, 90, forced)] : []), ...samples([0, 100, id === missing ? "planted" : `planted > ${id}`])];
			for (const e of events) for (const node of e.args?.data?.cpuProfile?.nodes ?? []) if (node.id > 1) node.callFrame = frame(node.callFrame.functionName);
			return events;
		};
		const measured = PLANTED.map(({ id, name }) => ({ id, name, limit: "render" as const, plain: [tookOf(100)], recorded: [tookOf(100)], recordings: [`${id}-1`], counts: null, memory: null }));
		const { code, map } = transformSync("export const a = 1;", { sourcemap: "external" });
		return reportOf({ about: "about", scriptId: "7", startLine: 0, measured }, { mainJs: code, map, recording }, true);
	};

	it("passes when every planted problem is found", () => {
		const { ok, text } = run(null);
		expect(ok).toBe(true);
		expect(text).toContain("The profiler found all 3 planted problems.");
		expect(text).toContain("## Layout forced in a loop");
	});

	it("fails loudly and names the one it missed", () => {
		const { ok, text } = run("busyLoop");
		expect(ok).toBe(false);
		expect(text).toContain("THE PROFILER IS WRONG. It did not find: A function that is busy for 100 ms.");
	});
});
