import { describe, expect, it } from "vitest";
import type { OccurrenceRecord, Recurrence, Section } from "../../src/domain/types";
import { applyOps } from "../../src/persistence/journal";
import { collectionsOf, CURRENT_SCHEMA_VERSION, type DbData, HISTORY_LIMIT } from "../../src/persistence/schema";
import { asSchema8, at, atSchema, DB_PATH, descendant, descendants, emptyDbText, frozenText, type Harness, harness, interceptWrite, load, makeCalendarLink, makeTask, oldText } from "./fixtures";

// A file an older device wrote, arriving through sync or git (applyExternal), is migrated and announced. One that names
// this device's last save is taken as it is; any other leaves this device's version in a conflict copy.

type OlderVersion = 2 | 7;

/** A descendant of `base` with `records` as a device of `version` writes it: without what that schema cannot hold. */
function asOlder(version: OlderVersion, base: string, revision: string, records: Partial<DbData> = {}): string {
	const data = load(descendant(base, (d) => d, revision));
	return oldText({ ...data, calendarLinks: new Map(), ...(version === 2 ? { sections: new Map() } : {}), ...records }, version);
}

const NOW = "2026-10-05T10:00:00.000Z";
const section: Section = { id: "sec-1", categoryId: "inbox", name: "Triage", nameKey: "triage", sortKey: "a", createdAt: NOW, modifiedAt: NOW };
const daily: Recurrence = {
	anchor: "2026-10-01",
	versions: [{ effectiveFrom: "2026-10-01", rule: { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } }],
	end: { kind: "never" },
	endedAt: null,
};
const record: OccurrenceRecord = { taskId: "t1", occurrenceDate: "2026-10-01", status: "done", resolvedAt: NOW, auto: false, completedOn: "2026-10-01" };

function addSection(h: Harness): void {
	h.store.commit({ ...h.store.data, sections: new Map([[section.id, section]]) }, [{ c: "sections", id: section.id, v: section }]);
}

/** An older file arriving while memory holds what `seed` puts there. */
async function arriving(version: OlderVersion, seed: (h: Harness) => void): Promise<Harness> {
	const h = harness();
	await h.store.open();
	seed(h);
	await h.saveNow();
	h.fs.files.set(DB_PATH, asOlder(version, h.dbText(), "r-old-remote"));
	h.events.length = 0;
	await h.store.handleExternalChange();
	return h;
}

describe("a file from an older schema arriving externally", () => {
	it("is migrated and announced, with no conflict, when memory holds nothing that schema cannot hold", async () => {
		const h = await arriving(2, (h) => h.addTask(makeTask("t0")));
		expect(h.events).toContainEqual({ type: "migrated", from: 2, to: CURRENT_SCHEMA_VERSION, leftOut: [] });
		expect(h.events.some((e) => e.type === "conflict")).toBe(false);
		expect(h.store.data.meta.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
		expect(h.store.readOnlyState).toBeNull();
	});

	const older = (base: string): string => asOlder(7, base, "r-old-remote");
	it.each<{ name: string; load: () => Promise<Harness> }>([
		{
			name: "arrives while the file cannot be written",
			load: async () => {
				const h = harness();
				await h.store.open();
				h.fs.files.set(DB_PATH, older(h.dbText()));
				h.fs.failNextWrite((p) => p === DB_PATH);
				await h.store.handleExternalChange();
				return h;
			},
		},
		{
			name: "arrives while the file cannot be written, and a task is linked to a calendar before the next try",
			load: async () => {
				const h = harness();
				await h.store.open();
				h.addTask(makeTask("linked"));
				await h.saveNow();
				h.fs.files.set(DB_PATH, older(h.dbText()));
				h.fs.failNextWrite((p) => p === DB_PATH);
				await h.store.handleExternalChange();
				h.setCalendarLinks([makeCalendarLink("linked")]);
				return h;
			},
		},
	])("#348: a v7 file $name: its upgrade is told once, when the file and the backup are written", async ({ load }) => {
		const h = await load();
		const upgrades = () => h.events.filter((e) => e.type === "migrated");
		const before = h.dbText();
		expect(before).toContain('"schemaVersion":7,');
		expect(upgrades()).toEqual([]);
		for (const id of ["next", "last"]) {
			h.addTask(makeTask(id));
			await h.saveNow();
			expect(h.dbText()).toContain(`"schemaVersion":${CURRENT_SCHEMA_VERSION},`);
			expect([...h.fs.files].filter(([p]) => p.includes("/pre-migration-")).map(([, text]) => text)).toContain(before);
			expect(upgrades()).toEqual([{ type: "migrated", from: 7, to: CURRENT_SCHEMA_VERSION, leftOut: [] }]);
		}
		await h.store.close();
		h.store = h.newStore();
		await h.store.open();
		expect(upgrades()).toHaveLength(1);
	});

	const UPGRADED: { name: string; edit?: "with the upgrade" | "after it"; told: string[] }[] = [
		{ name: "the upgraded version", told: ["t1", "t1-2026-10-01"] },
		{ name: "an edit made since then", edit: "after it", told: ["mine", "t1", "t1-2026-10-01"] },
		{ name: "an edit saved with the upgrade", edit: "with the upgrade", told: ["mine", "t1", "t1-2026-10-01"] },
	];
	it.each(UPGRADED.flatMap((c) => [true, false].map((open) => ({ ...c, open, state: open ? "open" : "closed" }))))(
		"#348: a v7 file was upgraded here, and a device with version 0.5.0 goes on from the file as it was, while Logwell is $state: $name is in a copy, told once",
		async ({ edit, told, open }) => {
			const timed: Recurrence = { ...daily, versions: [{ effectiveFrom: "2026-10-01", rule: { ...daily.versions[0]!.rule, time: "09:00", tz: "Europe/Berlin" } }] };
			const before = asOlder(7, descendant(emptyDbText(), (d) => d, "r-made"), "r-before", { tasks: new Map([["t1", makeTask("t1", { recurrence: timed })]]), occurrenceRecords: new Map([["t1:2026-10-01", record]]) });
			// Changed as text, since loading it would upgrade it.
			const theirs = before.replace('"revision":"r-before"', '"revision":"r-theirs"').replace('"r-made"]', '"r-made","r-before"]').replace('"title":"Task t1"', '"title":"Renamed there"');
			const h = harness(before);
			if (edit === "with the upgrade") interceptWrite(h, (p) => p.includes("/pre-migration-"), () => h.addTask(makeTask("mine")), 1);
			await h.store.open();
			expect(load(h.dbText()).tasks.has("mine")).toBe(edit === "with the upgrade");
			expect(h.store.data.tasks.get("t1-2026-10-01")?.scheduled).toEqual(at("2026-10-01", "09:00"));
			if (edit === "after it") {
				h.addTask(makeTask("mine"));
				await h.saveNow();
			}
			const copies = (): string[][] => h.events.flatMap((e) => (e.type === "lost-revision" || e.type === "conflict" ? [[...load(h.fs.files.get(e.path!)!).tasks.keys()].sort()] : []));
			const reopen = async (): Promise<void> => {
				await h.store.close();
				h.store = h.newStore();
				h.events.length = 0;
				await h.store.open();
			};
			if (!open) await h.store.close();
			h.fs.files.set(DB_PATH, theirs);
			h.events.length = 0;
			await (open ? h.store.handleExternalChange() : reopen());
			expect(copies()).toEqual([told]);
			expect(h.store.data.tasks.get("t1")?.title).toBe("Renamed there");
			await reopen();
			expect(copies()).toEqual([]);
		},
	);

	it("two computers that upgrade the same file on the same day write the same, and what one saves is no conflict on the other", async () => {
		const a = harness(frozenText(8));
		a.clock.set(NOW);
		const b = a.device("d-b", "nothing");
		b.clock.set("2026-10-05T20:00:00.000Z");
		await a.store.open();
		await b.store.open();
		expect(collectionsOf(load(b.dbText()))).toEqual(collectionsOf(load(a.dbText())));
		for (const change of [() => undefined, () => a.addTask(makeTask("new"))]) {
			change();
			await a.saveNow();
			b.fs.files.set(DB_PATH, a.dbText());
			b.events.length = 0;
			await b.store.handleExternalChange();
			expect(b.events.filter((e) => e.type === "conflict" || e.type === "lost-revision" || e.type === "migrated")).toEqual([]);
			expect(collectionsOf(b.store.data)).toEqual(collectionsOf(a.store.data));
		}
	});

	it("an ordinary current-schema descendant still fast-forwards with no conflict and no notice", async () => {
		const h = harness();
		await h.store.open();
		addSection(h);
		await h.saveNow();
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => applyOps(d, []), "r-cur-remote"));
		h.events.length = 0;
		await h.store.handleExternalChange();
		expect(h.events.some((e) => e.type === "conflict" || e.type === "migrated")).toBe(false);
	});
});

describe("a schema 8 file arriving while memory is at schema 9", () => {
	const LINK = makeCalendarLink("t1");
	const unlinked = (d: DbData): DbData => ({ ...d, calendarLinks: new Map() });

	/** A saved database that held `LINK` (and holds `now` at the end), with the text of the file from before it. */
	async function atSchema9(now = [LINK]): Promise<{ h: Harness; before: string }> {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		await h.saveNow();
		const before = h.dbText();
		h.setCalendarLinks([LINK]);
		await h.saveNow();
		h.setCalendarLinks(now);
		await h.saveNow();
		h.events.length = 0;
		return { h, before };
	}
	const arrive = async (h: Harness, text: string): Promise<string[]> => {
		h.fs.files.set(DB_PATH, text);
		await h.store.handleExternalChange();
		return h.events.flatMap((e) => (e.type === "conflict" ? [h.fs.files.get(e.path)!] : []));
	};

	const LACKS_OURS: [name: string, file: (ours: string, before: string) => string][] = [
		["a fork from before the link", (_ours, before) => descendant(before, (d) => d, "r-fork")],
		["our own file from before the link", (_ours, before) => before],
		["another database", () => emptyDbText("db-2", "r-other")],
	];
	const NAMES_OURS: typeof LACKS_OURS = [
		["a descendant of ours", (ours) => descendant(ours, unlinked, "r-remote")],
		["a file whose lineage no longer shows ours", (ours) => descendants(descendant(ours, unlinked, "r-remote"), HISTORY_LIMIT + 10, "far")],
	];

	it.each([...LACKS_OURS.map(([name, file]) => [name, "nothing unsaved", file, false] as const), ...[...NAMES_OURS, ...LACKS_OURS].map(([name, file]) => [name, "an unsaved edit", file, true] as const)])("%s, with %s: the links are kept in a conflict copy and the file is taken and upgraded", async (name, _edit, file, pending) => {
		const { h, before } = await atSchema9();
		const text = asSchema8(file(h.dbText(), before));
		if (pending) h.addTask(makeTask("unsaved"));
		const copies = await arrive(h, text);
		expect(copies).toHaveLength(1);
		const copy = load(copies[0]!);
		expect([...copy.calendarLinks.values()]).toEqual([LINK]);
		expect(copy.meta.schemaVersion).toBe(9);
		expect(copy.tasks.has("unsaved")).toBe(pending);
		expect(h.store.data.meta.baseRevision).toBe(load(text).meta.revision);
		expect(h.store.data.calendarLinks.size).toBe(0);
		expect(h.store.readOnlyState).toBeNull();
		expect(h.events.filter((e) => e.type === "migrated" || e.type === "repaired")).toEqual([{ type: "migrated", from: 8, to: 9, leftOut: [] }]);
		expect(load(h.dbText())).toEqual(h.store.data);
		// The copy was announced: the next open does not report the same version as lost.
		await h.newStore().open();
		expect(h.events.some((e) => e.type === "lost-revision")).toBe(false);
		expect(await h.store.listConflicts()).toHaveLength(name === "another database" ? 0 : 1);
	});

	it("takes a descendant with no conflict copy when no link is left", async () => {
		const { h } = await atSchema9([]);
		expect(await arrive(h, asSchema8(descendant(h.dbText(), unlinked, "r-remote")))).toEqual([]);
		expect(h.store.data.meta).toMatchObject({ baseRevision: "r-remote", schemaVersion: 9 });
	});

	it("keeps the links of the state that was open when a damaged file came between", async () => {
		const { h, before } = await atSchema9();
		await arrive(h, h.dbText().slice(0, 200));
		expect(h.store.readOnlyState?.reason).toBe("damaged");
		const copies = await arrive(h, asSchema8(before));
		expect([...load(copies[0]!).calendarLinks.values()]).toEqual([LINK]);
		expect(h.store.readOnlyState).toBeNull();
	});

	it("is taken and writable when it replaces a newer file that was shown read-only", async () => {
		const h = harness(atSchema(frozenText(9), 10));
		await h.store.open();
		expect(await arrive(h, frozenText(8))).toEqual([]);
		expect(h.store.readOnlyState).toBeNull();
		expect(h.store.data.calendarLinks.size).toBe(0);
	});
});
