import type { Finding, Rule } from "./duplicate-rules.mjs";

export interface BaselineEntry {
	rule: Rule;
	/** "file name" of every place, without line numbers. */
	places: string[];
	size: number;
	/** What is written twice, for a copy that is older than the check. */
	note?: string;
	/** Why both exist, for one that was added on purpose. */
	accepted?: string;
}
export function compareWithBaseline(findings: readonly Finding[], baseline: readonly BaselineEntry[]): { fresh: Finding[]; stale: BaselineEntry[] };
export function addedEntries(baseline: readonly BaselineEntry[], before: readonly BaselineEntry[]): BaselineEntry[];
export function main(argv: string[], root: string, print?: (text: string) => void): number;
