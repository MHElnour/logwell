import type { Repeat } from "./actions";
import type { Took } from "./classify";
import { AFTER_MS, type FunctionCoverage, type HeapNode, type TraceEvent } from "./analyze";

// The four passes of the profiler, over a connection to Obsidian's developer tools (docs/development/performance.md, "Find a
// bottleneck"). Every kind of recording slows down what it records, so no two share a pass, and only the plain pass
// gives the times the report quotes.

export interface Cdp {
	send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
	on(event: string, handler: (params: Record<string, unknown>) => void): void;
	once(event: string, handler: () => void): void;
	removeListener(event: string, handler: (params: Record<string, unknown>) => void): void;
	close(): Promise<void>;
}

const CATEGORIES = [
	"devtools.timeline",
	"disabled-by-default-devtools.timeline",
	// Which script forced a layout.
	"disabled-by-default-devtools.timeline.stack",
	// The marks at the start and the end of the action.
	"blink.user_timing",
	"v8.execute",
	// The script samples.
	"disabled-by-default-v8.cpu_profiler",
	// The file operations.
	"node.fs.async",
];
/** The pause between starting the recording and the action: starting the samples keeps the window busy for about 0.1 s. */
const START_MS = 500;
/** One allocation in about this many bytes is noted. */
const HEAP_SAMPLE_BYTES = 32_768;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Where the plugin's main.js is in the window: the id of its script, and how many characters and lines Obsidian puts before it. */
export async function loadedBundle(cdp: Cdp, mainJs: string): Promise<{ scriptId: string; start: number; startLine: number }> {
	const ids: string[] = [];
	const onScript = (e: Record<string, unknown>): void => {
		if (String(e["url"]).includes("logwell") && Number(e["length"]) >= mainJs.length) ids.push(String(e["scriptId"]));
	};
	cdp.on("Debugger.scriptParsed", onScript);
	await cdp.send("Debugger.enable");
	let found: { scriptId: string; start: number; startLine: number } | null = null;
	// After a reload the old script may still be there; the last one runs.
	for (const scriptId of ids) {
		const source = String((await cdp.send("Debugger.getScriptSource", { scriptId }))["scriptSource"]);
		const start = source.indexOf(mainJs);
		if (start >= 0) found = { scriptId, start, startLine: source.slice(0, start).split("\n").length - 1 };
	}
	await cdp.send("Debugger.disable");
	cdp.removeListener("Debugger.scriptParsed", onScript);
	if (found === null) throw new Error("the plugin in Obsidian is not the main.js on disk, so no function can be named");
	return found;
}

/** Pass 1: the real times, with nothing recorded, measured just as the limits harness does. */
export async function plainPass(repeat: Repeat, times: number): Promise<Took[]> {
	const took: Took[] = [];
	for (let i = 0; i < times; i++) took.push(await repeat((run) => run()));
	return took;
}

/** Pass 2: a trace with script samples of each repeat. `keep` gets the events of one repeat at a time. */
export async function recordedPass(cdp: Cdp, repeat: Repeat, times: number, keep: (events: TraceEvent[], n: number) => void): Promise<Took[]> {
	const took: Took[] = [];
	const marks = (on: boolean): Promise<unknown> => cdp.send("Runtime.evaluate", { expression: `window.__limitsRecording = ${on}` });
	for (let i = 0; i < times; i++) {
		const events: TraceEvent[] = [];
		const onData = (e: Record<string, unknown>): void => {
			for (const event of e["value"] as TraceEvent[]) events.push(event);
		};
		took.push(
			await repeat(async (run) => {
				cdp.on("Tracing.dataCollected", onData);
				await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: CATEGORIES, excludedCategories: ["*"] } });
				try {
					await marks(true);
					await pause(START_MS);
					const result = await run();
					// What still runs now is work after the result. The last samples also need this moment to arrive.
					await pause(AFTER_MS);
					return result;
				} finally {
					await marks(false);
					const complete = new Promise<void>((resolve) => cdp.once("Tracing.tracingComplete", resolve));
					await cdp.send("Tracing.end");
					await complete;
					cdp.removeListener("Tracing.dataCollected", onData);
				}
			}),
		);
		keep(events, i + 1);
	}
	return took;
}

export interface ScriptCoverage {
	scriptId: string;
	functions: FunctionCoverage[];
}

/**
 * Pass 3: how often each function ran, and each block inside it. That takes a repeat each: while the engine counts
 * blocks, it leaves out a function without a branch or a loop once that has run often. It counts blocks only in code it
 * compiles while counting, so `reload` loads the plugin again first. Counting also stops it from optimizing: no times
 * come back.
 */
export async function countedPass(cdp: Pick<Cdp, "send">, reload: () => Promise<void>, repeat: Repeat): Promise<{ functions: ScriptCoverage[]; blocks: ScriptCoverage[] }> {
	const counted = async (detailed: boolean, prepare: () => Promise<void>): Promise<ScriptCoverage[]> => {
		await cdp.send("Profiler.startPreciseCoverage", { callCount: true, detailed });
		try {
			await prepare();
			// Not counted: the first repeat after a reload fills the caches, which the other passes found filled, and the
			// engine counts some functions once too often in the first one after a change of what it counts.
			await repeat((run) => run());
			let scripts: ScriptCoverage[] = [];
			await repeat(async (run) => {
				// Taking the counts also sets them back to zero.
				await cdp.send("Profiler.takePreciseCoverage");
				const result = await run();
				scripts = (await cdp.send("Profiler.takePreciseCoverage"))["result"] as ScriptCoverage[];
				return result;
			});
			return scripts;
		} finally {
			await cdp.send("Profiler.stopPreciseCoverage");
		}
	};
	await cdp.send("Profiler.enable");
	try {
		const blocks = await counted(true, reload);
		return { functions: await counted(false, () => Promise.resolve()), blocks };
	} finally {
		await cdp.send("Profiler.disable");
	}
}

/** Pass 4: which functions create the memory that has to be cleaned up, objects already thrown away included. */
export async function memoryPass(cdp: Cdp, repeat: Repeat, times: number): Promise<HeapNode[]> {
	const heads: HeapNode[] = [];
	await cdp.send("HeapProfiler.enable");
	for (let i = 0; i < times; i++) {
		await repeat(async (run) => {
			await cdp.send("HeapProfiler.startSampling", { samplingInterval: HEAP_SAMPLE_BYTES, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
			try {
				return await run();
			} finally {
				heads.push(((await cdp.send("HeapProfiler.stopSampling"))["profile"] as { head: HeapNode }).head);
			}
		});
	}
	await cdp.send("HeapProfiler.disable");
	return heads;
}
