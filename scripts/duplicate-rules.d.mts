export interface Site {
	file: string;
	name: string;
	line: number;
}
export type Rule = "copy" | "similar" | "platform" | "type" | "text" | "unused";
export interface Finding {
	rule: Rule;
	/** False for a match just under a limit: no error, but a baseline entry for it still holds. */
	firm: boolean;
	size: number;
	sites: Site[];
	code: string;
}
export interface SymbolInfo extends Site {
	traits: Set<string>;
}
export interface UnreadField extends Site {
	/** "Interface.field" */
	field: string;
}
export interface Duplicates {
	findings: Finding[];
	symbols: SymbolInfo[];
	unreadFields: UnreadField[];
}
export function declaredNames(sources: ReadonlyMap<string, string>): Set<string>;
export function findDuplicates(sources: ReadonlyMap<string, string>, root: string, isUsedElsewhere?: (name: string) => boolean): Duplicates;
export function relatives(symbol: SymbolInfo, others: readonly SymbolInfo[], count?: number): SymbolInfo[];
