import type { Action } from "../e2e-tests/limits/actions";

export interface ProfileOptions {
	/** Null for the self-test. */
	action: string | null;
	dimension: string;
	count: number;
	repeats: number;
	/** Record memory even when little time goes to cleanup. */
	memory: boolean;
	/** The folder of the output, below .notes/limits/profiles. */
	name: string;
}
export interface ProfileTools {
	/** Builds main.js, for profiling or as always. Gives the exit code, like `record`. */
	build(profiling: boolean): Promise<number>;
	/** Runs Obsidian. */
	record(options: ProfileOptions): Promise<number>;
	/** Writes and prints the report. False when the self-test missed something. */
	report(options: ProfileOptions): boolean;
}
export function readArgs(argv: readonly string[], actions: readonly Action[], sizes: ReadonlyMap<string, readonly number[]>): ProfileOptions;
export function sizesOf(rows: readonly (readonly string[])[]): Map<string, number[]>;
export function profile(options: ProfileOptions, tools: ProfileTools): Promise<boolean>;
