export interface Advisory {
	id: string;
	package: string;
	severity: string;
	title: string;
	url: string;
}
export interface Exception {
	id: string;
	reason: string;
}
export function advisories(report: unknown): Advisory[];
export function npmCommand(env: Record<string, string | undefined>, platform: string, node: string): string[];
export function judge(all: unknown, shipped: unknown, exceptions: Exception[]): { blocking: Advisory[]; listed: Advisory[]; unused: Exception[] };
