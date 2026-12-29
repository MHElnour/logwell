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
export function judge(all: unknown, shipped: unknown, exceptions: Exception[]): { blocking: Advisory[]; listed: Advisory[]; unused: Exception[] };
