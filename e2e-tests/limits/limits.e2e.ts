import { mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { classify, type Result, slowestView, summarize, type Summary } from "./classify";
import { type Cell, formatCsv, parseCsv } from "./csv";
import { deviceText } from "./device";
import { generateDb } from "./generate";
import { measureRound, planFor } from "./plan";
import { RENDERER_SRC } from "./renderer";

// The limits harness (docs/development/performance.md). It is NOT part of `npm run e2e` (wdio.conf.mts globs
// ./e2e-tests/specs/**). Run it, after a build, with
//
//   npm run build && npx wdio run ./wdio.conf.mts --spec ./e2e-tests/limits/limits.e2e.ts
//
// For each row of tests/limits/limits-matrix.csv it generates a valid current-schema database (generate.ts), writes it into
// the sandboxed vault, and measures in the real renderer (renderer.ts): first the opens, closed in between, then as many
// rounds of one save and the row's view steps (plan.ts). Each time is judged at its 75th percentile (classify.ts). It
// writes the numbers back into the CSV after every row, so an interrupted run keeps what it has.
//
// Environment:
//   LIMITS_MAX_STEP  highest step to run (default 5; 1 = the smallest size of each dimension)
//   LIMITS_ONLY      comma list of dimensions to run (default all)
//   LIMITS_REPEATS   how often each time is measured (default 20; fewer is only for trying the harness out)
//
// Keep the real mouse off the Obsidian window while it runs, and run one row at a time (there is no parallelism).

const MAX_STEP = Number(process.env.LIMITS_MAX_STEP ?? 5);
const ONLY = (process.env.LIMITS_ONLY ?? "").split(",").map((s) => s.trim()).filter((s) => s !== "");
const REPEATS = Number(process.env.LIMITS_REPEATS ?? 20);
if (!Number.isInteger(REPEATS) || REPEATS < 1) throw new Error(`LIMITS_REPEATS must be a whole number from 1, not "${process.env.LIMITS_REPEATS}"`);
/** What one action may take: an open, the way back to the starting view, a save or a view step. */
const ACTION_MS = 60_000;
/** What all the repeats of one row may take together. */
const ROW_MS = 10 * 60_000;
const TIMES = ["open", "save", "render"] as const;
const DB_PATH = "Limits.cpbase";

const csvPath = fileURLToPath(new URL("../../tests/limits/limits-matrix.csv", import.meta.url));
const shotsDir = fileURLToPath(new URL("../../.notes/limits/shots/", import.meta.url));
const manifestPath = fileURLToPath(new URL("../../manifest.json", import.meta.url));

interface Row {
	index: number;
	dimension: string;
	step: number;
	count: number;
	views: string;
}

interface Outcome {
	sizeKb: number | null;
	open: Summary | null;
	save: Summary | null;
	render: Summary | null;
	failed: boolean;
	notes: string[];
}

const matrix = parseCsv(readFileSync(csvPath, "utf8"));
const header = matrix[0]!.map((c) => c.v);
const colIndex = (name: string): number => {
	const i = header.indexOf(name);
	if (i < 0) throw new Error(`limits-matrix.csv has no column ${name}`);
	return i;
};
const cell = (row: Cell[], name: string): string => row[colIndex(name)]!.v;
const setCell = (row: Cell[], name: string, value: string): void => {
	row[colIndex(name)]!.v = value;
};

const rows: Row[] = matrix.slice(1).map((r, i) => ({
	index: i + 1,
	dimension: cell(r, "dimension"),
	step: Number(cell(r, "step")),
	count: Number(cell(r, "count")),
	views: cell(r, "views_to_check"),
}));

function localToday(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// -- driving Obsidian ---------------------------------------------------------------------------

async function call<T>(method: string, ...args: unknown[]): Promise<T> {
	return (await browser.executeObsidian(
		async (_ctx, m, a) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			return await (window as any).__limits[m](...a);
		},
		method,
		args,
	)) as T;
}

async function installRenderer(): Promise<void> {
	await browser.execute(RENDERER_SRC);
}

function slug(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** p50/p75/p90 in ms, or a dash for a time that was not measured. */
function percentiles(t: Summary | null | undefined): string {
	return t === null || t === undefined ? "-" : [t.p50, t.p75, t.p90].map((v) => Math.round(v)).join("/");
}

const results: { row: Row; result: string; outcome: Outcome | null }[] = [];

async function measureRow(row: Row, today: string, zone: string): Promise<Outcome> {
	const outcome: Outcome = { sizeKb: null, open: null, save: null, render: null, failed: false, notes: [] };
	const dbId = crypto.randomUUID();
	const generated = generateDb(row.dimension, row.count, { today, zone, dbId });
	outcome.sizeKb = generated.sizeKb;
	const s = generated.summary;
	outcome.notes.push(`${s.tasks} tasks, ${s.lists} lists, ${s.tags} tags, ${s.habits} habits, ${s.checkins} check-ins, ${s.focusSessions} focus`);
	const steps = planFor(row.views, generated);
	const ids = generated.markers.completeTaskIds;
	if (ids.length < REPEATS) throw new Error(`${row.dimension} has ${ids.length} tasks to complete, too few for ${REPEATS} rounds`);

	// Reset: close what the previous row left, restore the vault, write this row's database.
	await installRenderer();
	await call("cleanup");
	await obsidianPage.resetVault();
	await installRenderer();
	const windowHow = await call<string>("prepareWindow");
	writeFileSync(`${obsidianPage.getVaultPath()}/${DB_PATH}`, generated.text);
	await call("fileIndexed", DB_PATH, 20_000);
	const size = await call<{ w: number; h: number }>("size");
	if (windowHow !== "electron remote") {
		await browser.setWindowSize(1400, 900);
		outcome.notes.push(`window via WebDriver (${windowHow})`);
	}
	const now = Date.now();
	const left = (): number => {
		const rest = ROW_MS - (Date.now() - now);
		if (rest <= 0) throw new Error(`row timeout: more than ${ROW_MS / 1000} s`);
		return Math.min(ACTION_MS, rest);
	};

	const opens: number[] = [];
	const saves: number[] = [];
	/** The times of every step, counted or not, by its label. */
	const views = new Map<string, number[]>(steps.map((step) => [step.label, []]));
	const lostFrames = new Map<string, number>();
	const lost = (what: string, n: number): void => {
		if (n > 0) lostFrames.set(what, (lostFrames.get(what) ?? 0) + n);
	};
	const shots = new Map<string, string>();
	let readyMs = 0;
	let where = "";

	try {
		// open_ms: the database stays open after the last one.
		for (let i = 0; i < REPEATS; i++) {
			where = `open ${i + 1} of ${REPEATS}`;
			if (i > 0) {
				await call("cleanup");
				// Without the backups of the open before, every open has the same work to do.
				await removeBackups();
			}
			const open = await call<{ ms: number; readyMs: number; readOnly: boolean; rafFallbacks: number }>("open", DB_PATH, left());
			if (open.readOnly) throw new Error("the database opened read-only");
			opens.push(open.ms);
			if (i === 0) readyMs = open.readyMs;
			lost("open", open.rafFallbacks);
		}
		await browser.saveScreenshot(`${shotsDir}${row.dimension}-${row.step}-open.png`);

		// save_ms and render_ms: one completed task and one pass over the steps per round.
		for (let round = 0; round < REPEATS; round++) {
			where = `round ${round + 1} of ${REPEATS}`;
			await measureRound(call, steps, ids[round]!, left, {
				save: (ms) => void saves.push(ms),
				step: async (step, ms, rafFallbacks, n) => {
					views.get(step.label)!.push(ms);
					lost(step.label, rafFallbacks);
					if (round > 0) return;
					const file = `${shotsDir}${row.dimension}-${row.step}-${n}-${slug(step.label)}.png`;
					await browser.saveScreenshot(file);
					shots.set(step.label, file);
				},
			});
		}
	} catch (err) {
		outcome.failed = true;
		const message = err instanceof Error ? err.message : String(err);
		outcome.notes.push(`error in ${where}: ${message.replace(/\s+/g, " ").slice(0, 220)}`);
		try {
			await browser.saveScreenshot(`${shotsDir}${row.dimension}-${row.step}.png`);
		} catch {
			// The window may be frozen; the note above says why.
		}
	}

	// A row that failed keeps what it measured. render_ms is the slowest counted view.
	const counted = new Map(steps.filter((step) => step.counted).map((step) => [step.label, views.get(step.label)!]));
	const slowest = slowestView(counted);
	outcome.open = summarize(opens);
	outcome.save = summarize(saves);
	outcome.render = slowest?.summary ?? null;

	const ms = (v: number): string => String(Math.round(v));
	if (opens.length > 0) outcome.notes.push(`first open ${ms(opens[0]!)} ms (ready ${ms(readyMs)} ms)`);
	if (saves.length > 0) outcome.notes.push(`first save ${ms(saves[0]!)} ms`);
	const seen = steps.filter((step) => views.get(step.label)!.length > 0);
	if (seen.length > 0) {
		const list = (value: (times: number[]) => number): string => seen.map((step) => `${step.label} ${ms(value(views.get(step.label)!))}${step.counted ? "" : "*"}`).join(", ");
		outcome.notes.push(`first views: ${list((times) => times[0]!)}`);
		outcome.notes.push(`p75 views: ${list((times) => summarize(times)!.p75)}${seen.some((step) => !step.counted) ? " (* not counted)" : ""}`);
	}
	if (slowest !== null) {
		outcome.notes.push(`render is ${slowest.view}`);
		const shot = shots.get(slowest.view);
		// A failed row keeps the picture of its failure.
		if (!outcome.failed && shot !== undefined) copyFileSync(shot, `${shotsDir}${row.dimension}-${row.step}.png`);
	}
	for (const [what, n] of lostFrames) outcome.notes.push(`${n} frames did not fire in ${what}`);
	outcome.notes.push(`window ${size.w}x${size.h}`);
	return outcome;
}

/** Removes the backups of the row's database, so they do not pile up on disk or change what the next open has to do. */
async function removeBackups(): Promise<void> {
	await browser.executeObsidian(async ({ app, plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const dir = (plugins as any).logwell.manifest.dir as string;
		try {
			await app.vault.adapter.rmdir(`${dir}/backups`, true);
		} catch {
			// No backups were written.
		}
	});
}

/** Closes the row's database, removes its file and its backups, so memory and disk do not pile up. */
async function afterRow(): Promise<void> {
	try {
		await installRenderer();
		await call("cleanup");
		await removeBackups();
	} catch {
		// A frozen renderer cannot clean up; the next row's reset will try again.
	}
	rmSync(`${obsidianPage.getVaultPath()}/${DB_PATH}`, { force: true });
}

// -- the matrix -----------------------------------------------------------------------------------

describe("limits", function () {
	// Beside the measured part a row is generation, reset, screenshots and cleanup.
	this.timeout(ROW_MS + 5 * 60_000);

	const broken = new Map<string, number>();
	let version = "";
	let device = "";
	let today = "";
	let zone = "";

	before(async () => {
		mkdirSync(shotsDir, { recursive: true });
		version = `${(JSON.parse(readFileSync(manifestPath, "utf8")) as { version: string }).version}+main`;
		device = deviceText();
		today = localToday();
		zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		// A frozen renderer must come back as an error, not as the WebDriver default of 30 s then silence.
		await browser.setTimeout({ script: ACTION_MS + 30_000 });
		console.log(`limits: ${version}, ${device}, ${today}, zone ${zone}, ${REPEATS} repeats, max step ${MAX_STEP}${ONLY.length > 0 ? `, only ${ONLY.join("+")}` : ""}`);
	});

	for (const row of rows) {
		if (row.step > MAX_STEP) continue;
		if (ONLY.length > 0 && !ONLY.includes(row.dimension)) continue;
		it(`${row.dimension} step ${row.step} (${row.count})`, async () => {
			const csvRow = matrix[row.index]!;
			const brokeAt = broken.get(row.dimension);
			let result: Result | "skipped";
			let outcome: Outcome | null = null;
			let notes: string;
			if (brokeAt !== undefined) {
				result = "skipped";
				notes = `skipped: step ${brokeAt} of ${row.dimension} broke`;
			} else {
				outcome = await measureRow(row, today, zone);
				// Judged as written: whole milliseconds.
				const judged = (t: Summary | null): number | null => (t === null ? null : Math.round(t.p75));
				result = classify({ open_ms: judged(outcome.open), save_ms: judged(outcome.save), render_ms: judged(outcome.render), failed: outcome.failed });
				notes = outcome.notes.join("; ");
				if (result === "broke") broken.set(row.dimension, row.step);
				await afterRow();
			}
			const round = (v: number | null | undefined): string => (v === null || v === undefined ? "" : String(Math.round(v)));
			setCell(csvRow, "db_size_kb", round(outcome?.sizeKb));
			for (const time of TIMES) {
				setCell(csvRow, `${time}_ms`, round(outcome?.[time]?.p75));
				setCell(csvRow, `${time}_p50`, round(outcome?.[time]?.p50));
				setCell(csvRow, `${time}_p90`, round(outcome?.[time]?.p90));
			}
			setCell(csvRow, "repeats", outcome === null ? "" : String(REPEATS));
			setCell(csvRow, "notes", notes);
			setCell(csvRow, "result", result);
			setCell(csvRow, "version", version);
			setCell(csvRow, "device", device);
			setCell(csvRow, "date", today);
			// Quote what needs it; a field that was empty and quote-free stays that way.
			writeFileSync(csvPath, formatCsv(matrix));
			results.push({ row, result, outcome });
			console.log(
				`limits: ${row.dimension.padEnd(18)} ${String(row.count).padStart(6)}  size ${String(Math.round(outcome?.sizeKb ?? 0)).padStart(6)} KB  ${TIMES.map((t) => `${t} ${percentiles(outcome?.[t])}`).join("  ")}  ${result}`,
			);
		});
	}

	after(() => {
		const line = (cols: string[]): string => cols.map((c, i) => (i === 0 ? c.padEnd(18) : c.padStart(i < 3 ? 8 : 16))).join(" ");
		console.log(`\nlimits: summary, times in ms as p50/p75/p90 of ${REPEATS} repeats`);
		console.log(line(["dimension", "count", "size_kb", ...TIMES, "result"]));
		for (const { row, result, outcome } of results) {
			const size = outcome?.sizeKb === null || outcome?.sizeKb === undefined ? "-" : String(Math.round(outcome.sizeKb));
			console.log(line([row.dimension, String(row.count), size, ...TIMES.map((t) => percentiles(outcome?.[t])), result]));
		}
		if (existsSync(shotsDir)) console.log(`limits: screenshots in ${shotsDir}`);
	});
});
