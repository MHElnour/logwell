import { type Action, repeatAction } from "./actions";
import type { Took } from "./classify";
import type { Generated } from "./generate";
import type { Call } from "./plan";
import type { Overview } from "./report";

// The rounds of the profiler's overview: every action once per round, on one open database. Nothing here needs
// WebDriver, so a test can run it; profile.e2e.ts connects it to Obsidian.

/** How often the database is opened: once takes seconds, and the times hardly differ. */
const OPENINGS = 5;
/** An action that took longer than this in a round is measured only so many times. */
const SLOW_MS = 2000;
const SLOW_REPEATS = 3;

export interface OverviewOptions {
	actions: readonly Action[];
	data: Generated;
	/** The data as the command line takes it, such as `everything:50000`. */
	dataName: string;
	about: string;
	repeats: number;
	/** The path of the database in the vault. */
	path: string;
	/** What one call may take. */
	timeoutMs: number;
	call: Call;
	/** Closes the database. It throws, once it has closed, when a request went to the real TickTick. */
	close: () => Promise<void>;
	/** Opens the database as it was generated. */
	reopen: () => Promise<void>;
	/** Keeps the results so far. */
	save: (result: Overview) => void;
	log: (line: string) => void;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Measures all the actions. One that fails is not tried again, and the others go on from a new start. */
export async function runOverview({ actions, data, dataName, about, repeats, path, timeoutMs, call, close, reopen, save, log }: OverviewOptions): Promise<void> {
	const taskIds = [...data.markers.completeTaskIds];
	const took = new Map<string, Took[]>(actions.map((a) => [a.id, []]));
	const failed = new Map<string, Overview["failed"][number]>();
	let done = 0;
	const keep = (): void =>
		save({
			about,
			data: dataName,
			rounds: { done, planned: repeats },
			measured: actions.filter((a) => !failed.has(a.id)).map(({ id, name, limit, showsTotal }) => ({ id, name, limit, showsTotal, plain: took.get(id)! })),
			failed: [...failed.values()],
		});
	const once = async (action: Action): Promise<void> => {
		const times = took.get(action.id)!;
		if (failed.has(action.id) || (times.length >= SLOW_REPEATS && times.some(({ ms }) => ms > SLOW_MS))) return;
		// Only the first action of a round completes a task: with a save before each, a run would take twice as long.
		const taskId = action.limit === "save" ? taskIds.shift()! : null;
		try {
			times.push(await repeatAction(action, call, data, { path, taskId, timeoutMs, close, around: (run) => run() }));
		} catch (error) {
			const failure = { name: action.name, error: messageOf(error) };
			failed.set(action.id, failure);
			try {
				await close();
			} catch (closing) {
				// What the closing found is told at the first try, so a second one closes unless it cannot.
				if (messageOf(closing) !== failure.error) failure.error += `. Then: ${messageOf(closing)}`;
				await close();
			}
			await reopen();
			log(`${failure.name} failed: ${failure.error}`);
		}
	};
	try {
		for (const action of actions) if (action.limit === "open") for (let i = 0; i < Math.min(OPENINGS, repeats); i++) await once(action);
		for (let round = 1; round <= repeats; round++) {
			const start = Date.now();
			for (const action of actions) if (action.limit !== "open") await once(action);
			done = round;
			keep();
			log(`Round ${round} of ${repeats}: ${Math.round((Date.now() - start) / 1000)} s`);
		}
	} catch (error) {
		keep();
		throw error;
	}
	try {
		await close();
	} catch (error) {
		failed.set("close", { name: "Closing the database", error: messageOf(error) });
		keep();
	}
}
