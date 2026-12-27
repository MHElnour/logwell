import { type CollectionName, type DbData, isCollectionName } from "./schema";
import { readRecord } from "./validate";

// Record-level mutation log. Each save appends one line;
// recovery = a valid full copy + replay of the entries after it.

export interface JournalOp {
	c: CollectionName;
	id: string;
	/** The full record after the change, or null when it was removed. */
	v: unknown;
}

export interface JournalEntry {
	rev: string;
	base: string | null;
	at: string;
	ops: JournalOp[];
	/** The device whose journal the entry is in. Known from the file's name, never written into a line. */
	by?: string;
}

export function journalLine(entry: JournalEntry): string {
	return `${JSON.stringify(entry)}\n`;
}

/**
 * Parses the journal. A torn line (a crash during an append) is skipped, not
 * the end of the log: appends go on after a restart, and replay ignores the
 * dead end it leaves.
 */
export function parseJournal(text: string): JournalEntry[] {
	const entries: JournalEntry[] = [];
	for (const line of text.split("\n")) {
		if (line.trim().length === 0) continue;
		try {
			const e = JSON.parse(line) as JournalEntry;
			if (typeof e.rev === "string" && Array.isArray(e.ops)) entries.push(e);
		} catch {
			// A torn line.
		}
	}
	return entries;
}

/** Applies ops to a copy of the data. Records are validated like file records. */
export function applyOps(data: DbData, ops: readonly JournalOp[]): DbData {
	const next: Record<string, unknown> = { ...data };
	const copied = new Set<CollectionName>();
	for (const op of ops) {
		if (!isCollectionName(op.c)) continue;
		if (!copied.has(op.c)) {
			next[op.c] = new Map(data[op.c] as ReadonlyMap<string, unknown>);
			copied.add(op.c);
		}
		const map = next[op.c] as Map<string, unknown>;
		if (op.v === null) map.delete(op.id);
		else {
			const record = readRecord(op.c, op.v, op.id);
			if (record === null) map.delete(op.id); // a damaged section record is dropped
			else map.set(op.id, record);
		}
	}
	return next as unknown as DbData;
}

/**
 * The entries that lead from one revision to another, or null when they do not.
 * Walked back from `to`: entries of two devices, which a sync tool can mix into
 * one file, can share a base but never a revision.
 */
export function chainTo(entries: readonly JournalEntry[], from: string, to: string): JournalEntry[] | null {
	const byRevision = new Map(entries.map((e) => [e.rev, e]));
	const chain: JournalEntry[] = [];
	let revision = to;
	while (revision !== from) {
		const e = byRevision.get(revision);
		if (e === undefined || e.base === null) return null;
		byRevision.delete(revision); // a damaged file could hold a loop
		chain.push(e);
		revision = e.base;
	}
	return chain.reverse();
}

/**
 * The entries that continue from `from`, as far as they lead.
 *
 * A write refused by the compare-and-swap leaves an entry whose revision never
 * reached the file, and the retry appends a second entry with the same base. The
 * store re-queues the failed entry's ops, so the retry's entry carries them too.
 * The last entry for a base is therefore the one that continues the chain; an
 * earlier one with the same base is a dead end. A write that threw may have
 * landed, so its retry continues from the attempted revision instead.
 * An entry without ops is no save: it ends the chain at its base, since what
 * followed there is kept elsewhere.
 */
export function chainFrom(entries: readonly JournalEntry[], from: string): JournalEntry[] {
	const next = new Map<string, JournalEntry>();
	for (const e of entries) if (e.base !== null) next.set(e.base, e);
	const chain: JournalEntry[] = [];
	const seen = new Set<string>([from]);
	for (let e = next.get(from); e !== undefined && e.ops.length > 0 && !seen.has(e.rev); e = next.get(e.rev)) {
		seen.add(e.rev);
		chain.push(e);
	}
	return chain;
}

/** The entries that lead from `from` to `target` when they can, and then on from there as far as they go. */
export function chainThrough(entries: readonly JournalEntry[], from: string, target: string | null): JournalEntry[] {
	const chain = (target === null ? null : chainTo(entries, from, target)) ?? [];
	return [...chain, ...chainFrom(entries, chain.at(-1)?.rev ?? from)];
}

/** The content after the entries of a chain. */
export function replayJournal(data: DbData, chain: readonly JournalEntry[]): DbData {
	return chain.reduce((d, e) => applyOps(d, e.ops), data);
}
