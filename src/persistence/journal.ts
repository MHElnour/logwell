import type { CollectionName, DbData } from "./schema";
import type { FileFormat } from "./validate";

// Record-level mutation log. Each save appends one line;
// recovery = a valid full copy + replay of the entries after it.
//
// The last line also says where the device stands: `rev` is the state it must find again. An entry without ops
// carries no edits to replay: it is a save that is in a full copy, or, with `own`, a version the device went on from.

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
	/** Of an entry that is no save: the last revision of this device that the state `rev` holds, or null when it has none. */
	own?: string | null;
	/** The device whose journal the entry is in. Known from the file's name, never written into a line. */
	by?: string;
}

export function journalLine(entry: JournalEntry): string {
	return `${JSON.stringify({ ...entry, by: undefined })}\n`;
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

/** Applies ops to a copy of the data. Records are validated like file records; a collection `format` does not have is passed over. */
export function applyOps<D extends DbData>(data: D, ops: readonly JournalOp[], format: FileFormat<D>): D {
	const copies = new Map<string, Map<string, unknown>>();
	for (const op of ops) {
		const name = format.collections.find((c) => c === op.c);
		if (name === undefined) continue;
		const map = copies.get(name) ?? new Map(data[name] as ReadonlyMap<string, unknown>);
		copies.set(name, map);
		if (op.v === null) map.delete(op.id);
		else {
			const record = format.readRecord(name, op.v, op.id, []);
			if (record === null) map.delete(op.id); // a damaged section record is dropped
			else map.set(op.id, record);
		}
	}
	return { ...data, ...Object.fromEntries(copies) };
}

/**
 * The entries that lead from one revision to another, or null when they do not. An entry without ops leads nowhere:
 * what it stands for is in a full copy.
 */
export function chainTo(entries: readonly JournalEntry[], from: string, to: string): JournalEntry[] | null {
	const byRevision = new Map(entries.filter((e) => e.ops.length > 0).map((e) => [e.rev, e]));
	const chain: JournalEntry[] = [];
	for (let revision: string | null = to; revision !== from; ) {
		const e: JournalEntry | undefined = revision === null ? undefined : byRevision.get(revision);
		if (e === undefined) return null;
		byRevision.delete(e.rev); // a damaged file could hold a loop
		chain.unshift(e);
		revision = e.base;
	}
	return chain;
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
 * An entry without ops ends the chain at its base, since what followed there is
 * kept elsewhere.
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
export function replayJournal<D extends DbData>(data: D, chain: readonly JournalEntry[], format: FileFormat<D>): D {
	return chain.reduce((d, e) => applyOps(d, e.ops, format), data);
}
