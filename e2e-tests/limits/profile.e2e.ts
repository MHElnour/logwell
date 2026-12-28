import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import type { ProfileOptions } from "../../scripts/profile.mjs";
import { ACTIONS, type Repeat, repeatAction } from "./actions";
import { type Analysis, analyzeRecording, combine, type FunctionCoverage } from "./analyze";
import { deviceText } from "./device";
import { generateDb } from "./generate";
import { call, connect, installRenderer, localToday, removeBackups } from "./obsidian";
import { countedPass, loadedBundle, memoryPass, plainPass, recordedPass, type ScriptCoverage } from "./record";
import { CLEANUP_SHARE, type Measured, type Run } from "./report";
import { PLANTED, plantedSrc } from "./self-test";

// Records one action in Obsidian for the profiler (docs/development/performance.md, "Find a bottleneck"). Start it with
// `npm run profile`, which makes the build it needs, passes the options on and writes the report. NOT part of
// `npm run e2e`. Keep the real mouse off the Obsidian window while it runs.

if (process.env.LOGWELL_PROFILE === undefined) throw new Error("Start the profiler with: npm run profile -- <action>");
const options = JSON.parse(process.env.LOGWELL_PROFILE) as ProfileOptions;

const RECORDINGS = 5;
const MEMORY_REPEATS = 3;
/** What one action may take. */
const ACTION_MS = 60_000;
const DB_PATH = "Limits.cpbase";

const file = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const outDir = file(`.notes/limits/profiles/${options.name}`);

/** Closes the database and removes its backups, so that every open has the same work to do. */
async function closeDatabase(): Promise<void> {
	await call("cleanup");
	await removeBackups();
}

async function reloadPlugin(): Promise<void> {
	await browser.executeObsidian(async ({ app }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const plugins = (app as any).plugins;
		await plugins.disablePlugin("logwell");
		await plugins.enablePlugin("logwell");
	});
}

describe("profile", function () {
	this.timeout(15 * 60_000);

	it(options.name, async () => {
		rmSync(outDir, { recursive: true, force: true });
		mkdirSync(outDir, { recursive: true });
		await browser.setTimeout({ script: ACTION_MS + 30_000 });
		const today = localToday();
		const data = generateDb(options.dimension, options.count, { today, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, dbId: crypto.randomUUID() });

		// As in the limits harness: an empty vault, one database, a window of a fixed size.
		await installRenderer();
		await call("cleanup");
		await obsidianPage.resetVault();
		await installRenderer();
		await call("prepareWindow");
		writeFileSync(`${obsidianPage.getVaultPath()}/${DB_PATH}`, data.text);
		await call("fileIndexed", DB_PATH, 20_000);

		const cdp = await connect();
		const mainJs = readFileSync(file("main.js"), "utf8");
		const { scriptId, startLine } = await loadedBundle(cdp, mainJs);

		/** The plain and the recorded pass, which every measurement has. */
		const measure = async (id: string, name: string, limit: Measured["limit"], repeat: Repeat): Promise<{ measured: Measured; cleanup: number }> => {
			const plain = await plainPass(repeat, options.repeats);
			const analyses: Analysis[] = [];
			const recordings: string[] = [];
			const recorded = await recordedPass(cdp, repeat, Math.min(RECORDINGS, options.repeats), (events, n) => {
				const recording = `${id}-${n}.json`;
				writeFileSync(`${outDir}/${recording}`, JSON.stringify({ traceEvents: events }));
				recordings.push(recording);
				// The share of the cleanup needs no names.
				analyses.push(analyzeRecording(events, () => null));
			});
			const { parts, windowMs } = combine(analyses);
			return { measured: { id, name, limit, plain, recorded, recordings, counts: null, memory: null }, cleanup: parts.cleanup / windowMs };
		};

		const measured: Measured[] = [];
		if (options.action === null) {
			let copies = 0;
			for (const { id, name } of PLANTED) {
				const repeat: Repeat = async (around) => {
					await browser.execute(plantedSrc(++copies));
					return around(() => call<number>("planted", id));
				};
				measured.push((await measure(id, name, "render", repeat)).measured);
			}
		} else {
			const action = ACTIONS.find((a) => a.id === options.action)!;
			const taskIds = [...data.markers.completeTaskIds];
			const repeat: Repeat = (around) => repeatAction(action, call, data, { path: DB_PATH, taskId: taskIds.shift()!, timeoutMs: ACTION_MS, close: closeDatabase, around });
			const ready = async (): Promise<void> => {
				await closeDatabase();
				if (action.limit !== "open") await call("open", DB_PATH, ACTION_MS);
			};
			await ready();
			const { measured: m, cleanup } = await measure(action.id, action.name, action.limit, repeat);
			if (options.memory || cleanup >= CLEANUP_SHARE) m.memory = await memoryPass(cdp, repeat, MEMORY_REPEATS);
			// Last, because it loads the plugin again.
			const { functions, blocks } = await countedPass(
				cdp,
				async () => {
					await closeDatabase();
					await reloadPlugin();
					await ready();
				},
				repeat,
			);
			const reloaded = await loadedBundle(cdp, mainJs);
			const of = (scripts: ScriptCoverage[]): FunctionCoverage[] => scripts.find((s) => s.scriptId === reloaded.scriptId)?.functions ?? [];
			m.counts = { start: reloaded.start, functions: of(functions), blocks: of(blocks) };
			measured.push(m);
		}

		const { version } = JSON.parse(readFileSync(file("manifest.json"), "utf8")) as { version: string };
		const about = `Data: ${options.dimension}:${options.count} (${data.summary["tasks"]} tasks, ${Math.round(data.sizeKb)} KB). Computer: ${deviceText()}. Obsidian ${browser.getObsidianVersion()}, Logwell ${version}, ${today}.`;
		const run: Run = { about, scriptId, startLine, measured };
		writeFileSync(`${outDir}/run.json`, JSON.stringify(run));

		await closeDatabase();
		rmSync(`${obsidianPage.getVaultPath()}/${DB_PATH}`, { force: true });
		await cdp.close();
	});
});
