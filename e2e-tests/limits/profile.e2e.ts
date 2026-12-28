import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import type { ProfileOptions } from "../../scripts/profile.mjs";
import { closeLeftoverMenus, dragPointer, restoreMenus, useDomMenus, writeNote } from "../helpers";
import { type Action, ACTIONS, NOTE_PATH, NOTE_TEXT, type Repeat, repeatAction } from "./actions";
import { type Analysis, analyzeRecording, combine, type FunctionCoverage } from "./analyze";
import type { Took } from "./classify";
import { deviceText } from "./device";
import { generateDb } from "./generate";
import { call as callWindow, connect, installRenderer, localToday, removeBackups } from "./obsidian";
import type { Call } from "./plan";
import { countedPass, loadedBundle, memoryPass, plainPass, recordedPass, type ScriptCoverage } from "./record";
import { CLEANUP_SHARE, type Measured, type Overview, type Run } from "./report";
import { PLANTED, plantedSrc } from "./self-test";
import { fakeTickTickSrc } from "./sync-fake";

// Measures one action, or all of them, in Obsidian for the profiler (docs/development/performance.md, "Find a
// bottleneck"). Start it with `npm run profile`, which makes the build it needs, passes the options on and writes the report. NOT part of
// `npm run e2e`. Keep the real mouse off the Obsidian window while it runs.

if (process.env.LOGWELL_PROFILE === undefined) throw new Error("Start the profiler with: npm run profile -- --all");
const options = JSON.parse(process.env.LOGWELL_PROFILE) as ProfileOptions;

const RECORDINGS = 5;
const MEMORY_REPEATS = 3;
/** How often the overview opens the database: once takes seconds, and the times hardly differ. */
const OPENINGS = 5;
/** What one action may take. */
const ACTION_MS = 60_000;
const DB_PATH = "Limits.cpbase";

const file = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const outDir = file(`.notes/limits/profiles/${options.name}`);

/** The renderer's methods. A step that drags runs its clock around a drag of the real pointer. */
const call: Call = async <T>(method: string, ...args: unknown[]): Promise<T> => {
	const [kind, , timeoutMs] = args;
	if (method !== "step" || (kind !== "dragRow" && kind !== "dragDay")) return callWindow<T>(method, ...args);
	await callWindow("begin", ...args);
	await dragPointer(
		() => callWindow("from"),
		() => callWindow("to"),
	);
	return callWindow<T>("end", timeoutMs);
};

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
	this.timeout(30 * 60_000);

	it(options.name, async () => {
		await browser.setTimeout({ script: ACTION_MS + 30_000 });
		const today = localToday();
		const data = generateDb(options.dimension, options.count, { today, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, dbId: crypto.randomUUID() });

		// As in the limits harness: an empty vault, one database, a window of a fixed size.
		await installRenderer();
		await call("cleanup");
		await obsidianPage.resetVault();
		await installRenderer();
		await call("prepareWindow");
		const writeDatabase = async (): Promise<void> => {
			writeFileSync(`${obsidianPage.getVaultPath()}/${DB_PATH}`, data.text);
			await call("fileIndexed", DB_PATH, 20_000);
		};
		await writeDatabase();
		await browser.execute(await fakeTickTickSrc());
		await writeNote(NOTE_PATH, NOTE_TEXT);
		const menus = await useDomMenus();

		const { version } = JSON.parse(readFileSync(file("manifest.json"), "utf8")) as { version: string };
		const about = `Data: ${options.dimension}:${options.count} (${data.summary["tasks"]} tasks, ${Math.round(data.sizeKb)} KB). Computer: ${deviceText()}. Obsidian ${browser.getObsidianVersion()}, Logwell ${version}, ${today}.`;
		const save = (result: Run | Overview): void => writeFileSync(`${outDir}/run.json`, JSON.stringify(result));
		const finish = async (): Promise<void> => {
			await closeDatabase();
			await restoreMenus(menus);
			rmSync(`${obsidianPage.getVaultPath()}/${DB_PATH}`, { force: true });
		};

		/** Every action once per round, on one open database. An action that fails is not tried again. */
		const overview = async (): Promise<void> => {
			const taskIds = [...data.markers.completeTaskIds];
			const took = new Map<string, Took[]>(ACTIONS.map((a) => [a.id, []]));
			const errors = new Map<string, string>();
			// An action that failed may have stopped halfway, so the others go on from a new start.
			const reopen = async (): Promise<void> => {
				await browser.releaseActions();
				await closeLeftoverMenus();
				await closeDatabase();
				await writeDatabase();
				await call("open", DB_PATH, ACTION_MS);
			};
			const once = async (action: Action): Promise<void> => {
				if (errors.has(action.id)) return;
				// Only the first action of a round completes a task: with a save before each, a run would take twice as long.
				const taskId = action.limit === "save" ? taskIds.shift()! : null;
				try {
					took.get(action.id)!.push(await repeatAction(action, call, data, { path: DB_PATH, taskId, timeoutMs: ACTION_MS, close: closeDatabase, around: (run) => run() }));
				} catch (error) {
					errors.set(action.id, error instanceof Error ? error.message : String(error));
					console.log(`${action.name} failed: ${errors.get(action.id)}`);
					await reopen();
				}
			};
			const [openings, inRound] = [ACTIONS.filter((a) => a.limit === "open"), ACTIONS.filter((a) => a.limit !== "open")];
			for (const action of openings) for (let i = 0; i < Math.min(OPENINGS, options.repeats); i++) await once(action);
			for (let round = 1; round <= options.repeats; round++) {
				const start = Date.now();
				for (const action of inRound) await once(action);
				save({
					about,
					data: `${options.dimension}:${options.count}`,
					rounds: { done: round, planned: options.repeats },
					measured: ACTIONS.filter((a) => !errors.has(a.id)).map(({ id, name, limit, showsTotal }) => ({ id, name, limit, showsTotal, plain: took.get(id)! })),
					failed: ACTIONS.filter((a) => errors.has(a.id)).map(({ id, name }) => ({ name, error: errors.get(id)! })),
				});
				console.log(`Round ${round} of ${options.repeats}: ${Math.round((Date.now() - start) / 1000)} s`);
			}
		};
		if (options.overview) {
			await overview();
			await finish();
			return;
		}

		const cdp = await connect();
		const mainJs = readFileSync(file("main.js"), "utf8");
		const { scriptId, startLine } = await loadedBundle(cdp, mainJs);

		/** The plain and the recorded pass, which every measurement has. */
		const measure = async ({ id, name, limit, showsTotal }: Pick<Measured, "id" | "name" | "limit" | "showsTotal">, repeat: Repeat): Promise<{ measured: Measured; cleanup: number }> => {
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
			return { measured: { id, name, limit, showsTotal, plain, recorded, recordings, counts: null, memory: null }, cleanup: parts.cleanup / windowMs };
		};

		const measured: Measured[] = [];
		if (options.action === null) {
			let copies = 0;
			for (const { id, name } of PLANTED) {
				const repeat: Repeat = async (around) => {
					await browser.execute(plantedSrc(++copies));
					return around(async () => ({ ms: await call<number>("planted", id), stall: null }));
				};
				measured.push((await measure({ id, name, limit: "render" }, repeat)).measured);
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
			const { measured: m, cleanup } = await measure(action, repeat);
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

		save({ about, scriptId, startLine, measured });
		await finish();
		await cdp.close();
	});
});
