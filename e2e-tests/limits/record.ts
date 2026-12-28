import { browser } from "@wdio/globals";
import type { Repeat } from "./actions";
import type { FunctionCoverage, HeapNode, TraceEvent } from "./analyze";

// The profiler's connection to Obsidian's developer tools and its four passes (docs/development/performance.md, "Find a
// bottleneck"). Every kind of recording slows down what it records, so no two share a pass, and only the plain pass
// gives the times the report quotes.

interface Cdp {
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
/**
 * The pause before the action. Starting the samples keeps the window busy for about 0.1 s, which must be over by then.
 * The plain pass waits as long, so that both start from the same quiet window and can be compared.
 */
const START_MS = 500;
/** The last samples arrive in batches, a moment after the action. */
const END_MS = 200;
/** One allocation in about this many bytes is noted. */
const HEAP_SAMPLE_BYTES = 32_768;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function connect(): Promise<Cdp> {
	const options = (browser.capabilities as Record<string, unknown>)["goog:chromeOptions"] as { debuggerAddress?: string } | undefined;
	const port = Number(options?.debuggerAddress?.split(":")[1]);
	if (!Number.isInteger(port)) throw new Error("Obsidian gave no address for its developer tools");
	// It has no types and comes with wdio, so the import must not be checked.
	const name = "chrome-remote-interface";
	const { default: open } = (await import(name)) as { default: (o: Record<string, unknown>) => Promise<Cdp> };
	return open({ host: "127.0.0.1", port, target: (targets: { url: string }[]) => targets.find((t) => t.url.startsWith("app://obsidian.md/index")) ?? targets[0] });
}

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

/** Pass 1: the real times, with nothing recorded. */
export async function plainPass(repeat: Repeat, times: number): Promise<number[]> {
	const ms: number[] = [];
	for (let i = 0; i < times; i++) {
		ms.push(
			await repeat(async (run) => {
				await pause(START_MS);
				return run();
			}),
		);
	}
	return ms;
}

/** Pass 2: a trace with script samples of each repeat. `keep` gets the events of one repeat at a time. */
export async function recordedPass(cdp: Cdp, repeat: Repeat, times: number, keep: (events: TraceEvent[], n: number) => void): Promise<number[]> {
	const ms: number[] = [];
	const marks = (on: boolean): Promise<unknown> => cdp.send("Runtime.evaluate", { expression: `window.__limitsRecording = ${on}` });
	for (let i = 0; i < times; i++) {
		const events: TraceEvent[] = [];
		const onData = (e: Record<string, unknown>): void => {
			for (const event of e["value"] as TraceEvent[]) events.push(event);
		};
		ms.push(
			await repeat(async (run) => {
				cdp.on("Tracing.dataCollected", onData);
				await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: CATEGORIES, excludedCategories: ["*"] } });
				try {
					await marks(true);
					await pause(START_MS);
					const result = await run();
					await pause(END_MS);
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
	return ms;
}

/**
 * Pass 3: how often each function, and each block inside it, ran. The engine counts blocks only in code it compiles
 * while counting, so `reload` loads the plugin again first. Counting also stops it from optimizing: no times come back.
 */
export async function countedPass(cdp: Cdp, reload: () => Promise<void>, repeat: Repeat): Promise<{ scriptId: string; functions: FunctionCoverage[] }[]> {
	await cdp.send("Profiler.enable");
	await cdp.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
	let scripts: { scriptId: string; functions: FunctionCoverage[] }[] = [];
	try {
		await reload();
		// The first time after a reload fills the caches, which the other passes found filled.
		await repeat((run) => run());
		await repeat(async (run) => {
			// Taking the counts also sets them back to zero.
			await cdp.send("Profiler.takePreciseCoverage");
			const result = await run();
			scripts = (await cdp.send("Profiler.takePreciseCoverage"))["result"] as typeof scripts;
			return result;
		});
	} finally {
		await cdp.send("Profiler.stopPreciseCoverage");
		await cdp.send("Profiler.disable");
	}
	return scripts;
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
