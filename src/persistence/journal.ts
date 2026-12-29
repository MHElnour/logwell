import { type CollectionName, type DbData, isCollectionName, schemaVersionOf } from "./schema";
import { readRecord } from "./validate";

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
	/** Of an entry that is no save: the last revision of this device that the state `rev` holds, or null when that is not known. */
	own?: string | null;
	/** The entry is of a conflict copy that was still to be written and is all there is of its edits. */
	copy?: true;
	/** `DbMeta.linksStart` of the state `rev`, null when it never had calendar links. Entries of versions without them do not say. */
	linksStart?: string | null;
	/** The entry before this one of the same device, which is not always the line before it (ownEntries). */
	after?: string;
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

/**
 * The entries of a device's own journal that are really its own. A copied device id lets two devices write the same
 * journal, so an entry that follows one this device was past, or none, is the other's. `known`, a revision that is this
 * device's, tells which of the two it is.
 */
function ownEntries(entries: readonly JournalEntry[], known: string | null): JournalEntry[] {
	const passed = new Set<string>();
	const own: JournalEntry[] = [];
	for (const e of entries) {
		const last = own.at(-1);
		const elsewhere = last !== undefined && e.after !== last.rev && (e.after === undefined || passed.has(e.after));
		if (!elsewhere || (e.rev === known && !passed.has(e.rev))) own.push(e);
		passed.add(e.rev);
		if (e.after !== undefined) passed.add(e.after);
	}
	return own;
}

/** Whether a device's own journal knows `revision`, also when the entry of it was cut off or not written. */
export function isLogged(entries: readonly JournalEntry[], revision: string): boolean {
	return entries.some((e) => e.rev === revision || e.after === revision);
}

/** The entry of a device's own journal that says where the device stands: the last one. `hint` is the revision this device remembers. */
export function lastStanding(entries: readonly JournalEntry[], hint: string | null): JournalEntry | null {
	return ownEntries(entries, hint).at(-1) ?? null;
}

/**
 * The last state with calendar links in a device's own journal, when every entry after it is of a version without them.
 * Such a version could not read that state, so it went on from another one. Null when there is none.
 */
export function lastLinked(entries: readonly JournalEntry[], hint: string | null): JournalEntry | null {
	const known = ownEntries(entries, hint).reverse().find((e) => e.linksStart !== undefined);
	return typeof known?.linksStart === "string" ? known : null;
}

/**
 * What a device stood on up to `to`, that one included and the newest first. A version it went on from without a save of
 * its own has this device's saves up to `own`, so the entries between them are left out: that version has them too, or
 * the user was told of them. When the journal does not have `to`, that came after all it has.
 */
export function standingsUpTo(entries: readonly JournalEntry[], to: string): JournalEntry[] {
	const own = ownEntries(entries, to);
	const revisions = own.map((e) => e.rev);
	const stood: JournalEntry[] = [];
	const last = revisions.lastIndexOf(to);
	for (let at = last === -1 ? own.length - 1 : last; at >= 0; ) {
		const e = own[at]!;
		stood.push(e);
		// A save, a copy that was perhaps never written, or a save that only local storage knew of: it follows the entry before.
		const follows = e.own === undefined || e.copy === true || (e.own === e.rev && e.base !== e.rev);
		const held = e.copy === true || typeof e.own !== "string" ? -1 : revisions.slice(0, at).lastIndexOf(e.own);
		at = follows && held === -1 ? at - 1 : held;
	}
	return stood;
}

/** Whether a device saved `later` on top of `earlier`: its own journal has both, and no other version it went on from between them. */
export function savedOnTop(entries: readonly JournalEntry[], earlier: string, later: string): boolean {
	const own = ownEntries(entries, earlier);
	const from = own.findIndex((e) => e.rev === earlier);
	const to = own.findIndex((e) => e.rev === later);
	return from !== -1 && from < to && own.slice(from, to).every((e) => e.own === undefined);
}

/**
 * Applies ops to a copy of the data. Records are validated like file records. The header takes the version of the
 * content, so a replay that adds a calendar link and removes it again ends at 9, as the file did.
 */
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
	const result = next as unknown as DbData;
	return { ...result, meta: { ...result.meta, schemaVersion: schemaVersionOf(result) } };
}

/**
 * The saves that led to `to`, newest first, as far back as the entries go. Entries of two devices, which a sync tool
 * can mix into one file, can share a base but never a revision. An entry without ops leads nowhere: what it stands for
 * is in a full copy.
 */
export function savesUpTo(entries: readonly JournalEntry[], to: string): JournalEntry[] {
	const byRevision = new Map(entries.filter((e) => e.ops.length > 0).map((e) => [e.rev, e]));
	const saves: JournalEntry[] = [];
	for (let revision: string | null = to; revision !== null; ) {
		const e = byRevision.get(revision);
		if (e === undefined) break;
		byRevision.delete(revision); // a damaged file could hold a loop
		saves.push(e);
		revision = e.base;
	}
	return saves;
}

/** The entries that lead from one revision to another, or null when they do not. */
export function chainTo(entries: readonly JournalEntry[], from: string, to: string): JournalEntry[] | null {
	if (from === to) return [];
	const saves = savesUpTo(entries, to);
	const first = saves.findIndex((e) => e.base === from);
	return first === -1 ? null : saves.slice(0, first + 1).reverse();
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
export function replayJournal(data: DbData, chain: readonly JournalEntry[]): DbData {
	return chain.reduce((d, e) => applyOps(d, e.ops), data);
}
