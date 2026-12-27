import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addedEntries, type BaselineEntry, compareWithBaseline, main } from "../../scripts/check-duplicates.mjs";
import { type Finding, findDuplicates } from "../../scripts/duplicate-rules.mjs";

const ROOT = join(import.meta.dirname, "..", "..");

/** The findings in some files, as "rule: name + name". Every export counts as used. */
function found(files: Record<string, string>): string[] {
	const { findings } = findDuplicates(new Map(Object.entries(files)), ROOT, () => true);
	return findings.filter((f) => f.firm).map((f) => `${f.rule}: ${f.sites.map((s) => s.name).join(" + ")}`);
}

/** The size of each finding in one file, which the baseline compares. */
const sizes = (code: string) => findDuplicates(new Map([["src/a.tsx", SLOT + code]]), ROOT, () => true).findings.map((f) => [f.rule, f.firm, f.size]);

const SLOT = `
export interface Slot { startMin: number; lengthMin: number; title: string; note: string | null; done: boolean; day: Slot | null; tags: string[]; next: () => string }
declare function save(...values: unknown[]): string;
`;

const ROW = "<Row title={s.title} from={s.startMin} to={s.lengthMin} note={s.note} done={s.done} tags={s.tags} day={s.day} next={s.next} />";

// The day check of the time module, and the start of a year written beside it.
const DAY_CHECK = `
import { IANAZone } from "luxon";
export function computeSteadyDay(date: string, tz: string): boolean {
	const y = Number(date.slice(0, 4));
	const m = Number(date.slice(5, 7));
	const d = Number(date.slice(8, 10));
	const start = new Date(0);
	start.setUTCFullYear(y, m - 1, d);
	if (start.getUTCFullYear() !== y || start.getUTCMonth() !== m - 1 || start.getUTCDate() !== d) return false;
	const zone = IANAZone.create(tz);
	const first = zone.offset(start.getTime() - 36 * 3_600_000);
	for (let h = -24; h <= 60; h += 12) if (zone.offset(start.getTime() + h * 3_600_000) !== first) return false;
	return true;
}
`;

// The planned length rule as the calendar has it: through a named test, with the branches the other way round.
const CALENDAR = `
export interface Task { title: string; plannedDurationMin: number | null }
export const DEFAULT_DURATION_MIN = 30;
export function layoutWeek(tasks: readonly Task[], startMin: number): number[] {
	const out: number[] = [];
	for (const task of tasks) {
		const noDuration = task.plannedDurationMin === null || task.plannedDurationMin <= 0;
		const durationMin = noDuration ? DEFAULT_DURATION_MIN : (task.plannedDurationMin as number);
		out.push(startMin + durationMin);
	}
	return out;
}
`;
const PLANNED_IMPORT = `import { DEFAULT_DURATION_MIN, type Task } from "./calendar";\n`;

const STATE = `
interface Item { id: string; nameKey: string; archivedAt: string | null }
export interface State { categories: Item[]; habits: Item[]; tags: Item[]; sections: Item[] }
interface Day { kind: "date" | "datetime"; date: string; local: string }
export interface Dated { scheduled: Day; deadline: Day }
`;

const READ_EVENT = `
export type ReadEvent =
	/** One event. */
	| { kind: "event"; uid: string; minutes: number | null }
	/** It repeats. */
	| { kind: "repeats" }
	| { kind: "unreadable"; reason: string };
`;

describe("the duplicate check finds a second copy", () => {
	// Each row is one way to write the same thing.
	it.each([
		["a comparison turned round", "(s: Slot) => s.startMin >= s.lengthMin && s.done", "(s: Slot) => s.lengthMin <= s.startMin && s.done"],
		["a strict comparison turned round", "(s: Slot) => s.startMin > s.lengthMin && s.done", "(s: Slot) => s.lengthMin < s.startMin && s.done"],
		["an equation turned round", "(s: Slot) => s.title === s.note && s.done", "(s: Slot) => s.note === s.title && s.done"],
		["a choice turned round", "(s: Slot) => (!s.done ? s.title : s.note)", "(s: Slot) => (s.done ? s.note : s.title)"],
		["a negated comparison", "(s: Slot) => s.done && !(s.title === s.note)", "(s: Slot) => s.done && s.title !== s.note"],
		["a negated and", "(s: Slot) => (!(s.done && s.startMin > 5) ? s.title : s.note)", "(s: Slot) => (!s.done || s.startMin <= 5 ? s.title : s.note)"],
		["a negated or", "(s: Slot) => (!(s.done || s.startMin > 5) ? s.title : s.note)", "(s: Slot) => (!s.done && s.startMin <= 5 ? s.title : s.note)"],
		["a test under a name", "(s: Slot) => {\n\tconst isOpen = !s.done || s.startMin <= 5;\n\treturn isOpen ? s.title : s.note;\n}", "(s: Slot) => (s.done && s.startMin > 5 ? s.note : s.title)"],
		["a value under a name", "(s: Slot) => {\n\tconst end = s.startMin + s.lengthMin;\n\treturn { title: s.title, end };\n}", "(s: Slot) => ({ title: s.title, end: s.startMin + s.lengthMin })"],
		["a fallback for the other branch", "(s: Slot) => (s.done ? null : s.title) ?? s.lengthMin", "(s: Slot) => (s.done ? s.lengthMin : s.title)"],
		["undefined for null", "(s: Slot) => (s.done && s.startMin > 5 ? s.title : undefined)", "(s: Slot) => (s.done && s.startMin > 5 ? s.title : null)"],
		["returns in blocks", "(s: Slot) => {\n\tif (s.done) {\n\t\treturn s.title;\n\t}\n\treturn s.note;\n}", "(s: Slot) => (s.done ? s.title : s.note)"],
		["a block round one statement", "(s: Slot) => {\n\tfor (const t of s.tags) save(t, s.title);\n\treturn s.note;\n}", "(s: Slot) => {\n\tfor (const t of s.tags) {\n\t\tsave(t, s.title);\n\t}\n\treturn s.note;\n}"],
		["an inner function with a return", "(s: Slot) => s.tags.map((t) => t + s.title)", "(s: Slot) => s.tags.map((t) => {\n\treturn t + s.title;\n})"],
		["an object taken from a list first", "(list: Slot[]) => {\n\tconst s = list[0]!;\n\treturn save(s.title, s.startMin, s.lengthMin);\n}", "(s: Slot) => save(s.title, s.startMin, s.lengthMin)"],
		["a view with other indents", "(s: Slot) => (\n\t<p id={s.title}>\n\t\t{s.startMin}\n\t\t{s.lengthMin}\n\t</p>\n)", "(s: Slot) => (\n\t\t<p id={s.title}>\n\t\t\t\t{s.startMin}\n\t\t\t\t{s.lengthMin}\n\t\t</p>\n)"],
		["a cast and brackets", "(s: Slot) => ({ title: s.title, end: s.startMin + s.lengthMin }) as const", "(s: Slot) => ({ title: (s.title as string), end: (s.startMin + s.lengthMin) })"],
		["a short property", "(s: Slot, title: string) => ({ title, start: s.startMin, end: s.lengthMin })", "(s: Slot, name: string) => ({ title: name, start: s.startMin, end: s.lengthMin })"],
		["an object unpacked", "({ day }: { day: Slot }) => save(day, day.title, day.startMin, day.lengthMin)", "(day: Slot) => save(day, day.title, day.startMin, day.lengthMin)"],
		["an object read from a field", "(s: { day: Slot }) => save(s.day.title, s.day.startMin, s.day.lengthMin)", "(day: Slot) => save(day.title, day.startMin, day.lengthMin)"],
	])("whichever way it is written: %s", (_, one, two) => {
		expect(found({ "src/a.tsx": `${SLOT}export const one = ${one};\nexport const two = ${two};` })).toEqual(["copy: one + two"]);
	});

	it("of a helper that one file imports under another name", () => {
		const owner = `${SLOT}export const spanOf = (from: number, to: number) => to - from;\nexport const one = (s: Slot) => spanOf(s.startMin, s.lengthMin);`;
		expect(found({ "src/a.ts": owner, "src/b.ts": `import { type Slot, spanOf as length } from "./a";\nexport const two = (x: Slot) => length(x.startMin, x.lengthMin);` })).toEqual(["copy: one + two"]);
	});

	it("in the members of two classes", () => {
		const code = `export class Row {\n\tlabel = (s: Slot) => s.title + " at " + s.startMin + s.lengthMin;\n}\nexport class Card {\n\ttext = (x: Slot) => x.title + " at " + x.startMin + x.lengthMin;\n}`;
		expect(found({ "src/a.ts": SLOT + code })).toEqual(["copy: Row.label + Card.text"]);
	});

	it("once for the largest piece, with the size of every separate one", () => {
		const day = (name: string, extra: string) => `export function ${name}(s: Slot) {\n\tfor (const t of s.tags) {\n\t\tsave(t, s.title, s.startMin, s.lengthMin, s.note, s.done, s.day, s.next, "first");\n\t\tsave(t.length, s, 7);\n\t\tsave(t, s, 8);\n\t}\n\tsave("${name}");\n${extra}}\n`;
		const second = "\tif (s.day !== null) {\n\t\tsave(s.day.title, s.day.startMin, s.day.lengthMin, s.day.note, s.day.done, s.day.tags);\n\t\tsave(s.day.next, s.title, s.day, 'second', 5);\n\t}\n";
		expect(sizes(day("one", "") + day("two", ""))).toEqual([["copy", true, 30]]);
		expect(sizes(day("one", second) + day("two", second))).toEqual([["copy", true, 30 + 25]]);
	});

	// Names that are used all over say little, so a piece made of them stays just under its limit.
	const users = (count: number, fields: string) => Array.from({ length: count }, (_, n) => `export const user${n}${fields.length} = (s: Slot) => save(${n}, ${fields});\n`).join("");
	it("in two rows of one function, one of them inside a block", () => {
		const row = "save(s.title, s.startMin, s.lengthMin, s.note, s.done);\nsave(s.day, s.next, s.tags);\nsave(s.title, 7);";
		expect(found({ "src/a.ts": `${SLOT}export function one(s: Slot) {\nif (s.done) {\n${row}\n}\n${row}\n}` })).toEqual(["copy: one + one"]);
	});

	it("in a part of a longer piece that stays under its limit", () => {
		const day = (name: string) => `export function ${name}(s: Slot) {\n\tsave("${name}");\n\tfor (const t of s.tags) {\n\t\tsave(t, s.title, s.note, s.done, s.title, s.note, s.done);\n\t\tconst span = (x: Slot) => x.startMin + x.lengthMin * x.startMin;\n\t\tsave(span);\n\t}\n}\n`;
		expect(sizes(`${users(45, "s.title, s.note, s.done")}${users(4, "s.startMin, s.lengthMin")}${day("one")}${day("two")}`)).toEqual([["copy", true, 36 + 8]]);
	});

	it("in two functions with less in common only as a match under the limit", () => {
		const day = (name: string, middle: string) => `export function ${name}(s: Slot) {\n\tif (s.done) return s.title;\n\tsave(s.title, s.note, s.done, s.title);\n\t${middle}\n\tsave(s.note, s.title, s.tags);\n}\n`;
		expect(sizes(day("one", "for (const t of s.tags) save(t, s.lengthMin * 7);") + day("two", "if (s.startMin < 5) save(new Map([[s.day, 9]]));"))).toEqual([["similar", false, 41]]);
	});

	it("in two near copies whose equal lines stay under their limit", () => {
		const alike = (name: string, operator: string) => `export function ${name}(s: Slot) {\n\tif (s.done) return s.title;\n\tsave(s.title, s.note, s.done, s.title);\n\tsave(s.note, s.title, s.tags);\n\treturn s.title ${operator} (s.note ?? s.title);\n}\n`;
		expect(sizes(`${users(16, "s.title, s.note, s.done, s.tags")}${alike("one", "+")}${alike("two", "<")}`)).toEqual([
			["copy", false, 25],
			["similar", true, 37],
		]);
	});

	it.each([
		["as it was written", `function utcYearStartMs(year: number): number {\n\tconst d = new Date(0);\n\td.setUTCFullYear(year, 0, 1);\n\treturn d.getTime();\n}\nexport const a = utcYearStartMs(2026);`, "utcYearStartMs"],
		["with other names, as an arrow function", `const epochOfJanuary = (n: number) => {\n\tconst when = new Date(0);\n\twhen.setUTCFullYear(n, 0, 1);\n\tconst ms = when.getTime();\n\treturn ms;\n};\nexport const a = epochOfJanuary(2026);`, "epochOfJanuary"],
		["read as a number", `const newYear = (n: number) => {\n\tconst when = new Date(0);\n\twhen.setUTCFullYear(n, 0, 1);\n\treturn +when;\n};\nexport const a = newYear(2026);`, "newYear"],
	])("of the platform calls only one function used: %s", (_, code, name) => {
		expect(found({ "src/time.ts": DAY_CHECK + code })).toEqual([`platform: computeSteadyDay + ${name}`]);
	});

	it.each([
		["as it was written", `export function effectiveDurationMin(task: Task): number {\n\treturn task.plannedDurationMin !== null && task.plannedDurationMin > 0 ? task.plannedDurationMin : DEFAULT_DURATION_MIN;\n}`, "effectiveDurationMin"],
		["with other names, as an if", `export const lengthOf = (item: Pick<Task, "plannedDurationMin">) => {\n\tif (item.plannedDurationMin === null || 0 >= item.plannedDurationMin) return DEFAULT_DURATION_MIN;\n\treturn item.plannedDurationMin;\n};`, "lengthOf"],
		["with the field unpacked", `export const spanFor = ({ plannedDurationMin: own }: Task) => {\n\tif (own === null || own <= 0) return DEFAULT_DURATION_MIN;\n\treturn own;\n};`, "spanFor"],
		["through a constant and ??", `export function ghost(src: { task: Task }): number {\n\tconst own = src.task.plannedDurationMin !== null && src.task.plannedDurationMin > 0 ? src.task.plannedDurationMin : null;\n\treturn own ?? DEFAULT_DURATION_MIN;\n}`, "ghost"],
	])("of a rule inside a longer function: %s", (_, code, name) => {
		expect(found({ "src/calendar.ts": CALENDAR, "src/event.ts": PLANNED_IMPORT + code })).toEqual([`copy: layoutWeek + ${name}`]);
	});

	it("of members of a union in the same file", () => {
		const second = `export type ReadWithComponent = { kind: "event"; text: string } | { kind: "repeats" } | {\n\tkind: "unreadable";\n\treason: string;\n};`;
		expect(found({ "src/event.ts": READ_EVENT + second })).toEqual(["type: ReadEvent + ReadWithComponent"]);
	});

	it("of members of a union whose fields are read-only or stand in another order", () => {
		const second = `type Outcome = { readonly reason: string; readonly kind: "unreadable" } | { kind: "event"; text: string } | { readonly kind: "repeats" };\nexport const outcome = (o: Outcome) => o.kind;`;
		expect(found({ "src/event.ts": READ_EVENT + second })).toEqual(["type: ReadEvent + Outcome"]);
	});

	it("of a written-out Extract", () => {
		const uses = `export const uid = (e: Extract<ReadEvent, { kind: "event" }>) => e.uid;\nexport const minutes = (e: Extract<ReadEvent, { kind: "event" }>) => e.minutes;`;
		expect(found({ "src/event.ts": READ_EVENT + uses })).toEqual(["type: uid + minutes"]);
	});

	it("of a named choice", () => {
		expect(found({ "src/a.ts": `export type Choice = "resume" | "finish" | "discard";`, "src/b.ts": `export const run = (choice: "discard" | "finish" | "resume") => choice;` })).toEqual(["type: Choice + run"]);
	});

	it("of a table, a pattern and a sentence", () => {
		const owner = `export const ORDER = ["urgent-important", "important", "urgent", "neither"];\nexport const DAY = /^\\d{4}-\\d{2}-\\d{2}$/;\nexport const READ_ONLY = "The database is read-only for now.";`;
		const second = `export function pick(raw: string) {\n\tconst order = ["urgent-important", "important", "urgent", "neither"];\n\tif (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(raw)) throw new Error("The database is read-only for now.");\n\treturn order.indexOf(raw);\n}`;
		expect(found({ "src/a.ts": owner, "src/b.ts": second })).toEqual(["copy: ORDER + pick", "text: READ_ONLY + pick", "text: DAY + pick"]);
	});

	it("of a table that no function reads", () => {
		const table = `["urgent-important", "important", "urgent", "neither"]`;
		expect(found({ "src/a.ts": `export const ORDER = ${table};\nexport const RANKS = ${table};` })).toEqual(["copy: ORDER + RANKS"]);
	});

	it("of the lines around a change, when a type differs too", () => {
		const body = (test: string) => `{\n\tconst text = link.title.trim();\n\tif (text.length === 0) return null;\n\tconst known = names.get(text.toLowerCase());\n\tif (${test}) return known.categoryId;\n\tconst fallback = [...names.values()].find((n) => n.nameKey === text);\n\treturn fallback === undefined ? null : fallback.categoryId;\n}`;
		const types = `interface Named { nameKey: string; categoryId: string; archivedAt: string | null }\ninterface Titled { title: string }\n`;
		const first = `export function listOf(link: Titled, names: ReadonlyMap<string, Named>): string | null ${body("known !== undefined && known.archivedAt === null")}`;
		const second = `export function ownerOf(entry: { title: string }, names: Map<string, Named>): string | null ${body("known !== undefined")}`.replaceAll("link", "entry");
		expect(found({ "src/a.ts": `${types}${first}\n${second}` })).toEqual(["copy: listOf + ownerOf"]);
	});

	it("of a short function where two of four lines changed", () => {
		const offset = (name: string, hours: string, mark: string) => `export function ${name}(shift: { minutes: number }): string {\n\tconst abs = Math.round(Math.abs(shift.minutes));\n\tconst hours = ${hours};\n\tconst sign = shift.minutes < 0 ? "west" : "east";\n\treturn \`\${sign} \${String(hours).padStart(2, "0")}${mark}\${String(abs % 60).padStart(2, "0")}\`;\n}`;
		expect(found({ "src/a.ts": offset("offsetText", "Math.floor(abs / 60)", ":"), "src/b.ts": offset("shiftText", "Math.trunc(abs / 60)", "h") })).toEqual(["similar: offsetText + shiftText"]);
	});

	it("reports an export that nothing uses, and not one that a test or another file uses", () => {
		const sources = new Map([
			["src/a.ts", "export const left = (n: number) => n + 1;\nexport const tested = (n: number) => n - 1;\nexport const listed = 1;\nexport const read = 2;"],
			["src/b.ts", 'import * as all from "./a";\nimport { listed } from "./a";\nconst table = { listed, other: all.read };\nexport default class Plugin { table = table }'],
		]);
		const { findings } = findDuplicates(sources, ROOT, (name) => name === "tested");
		expect(findings.map((f) => `${f.rule}: ${f.sites[0]?.name}`)).toEqual(["unused: left"]);
	});
});

describe("the duplicate check stays silent", () => {
	it.each([
		["about the same shape over other fields", { "src/a.ts": `export const a = (t: { startMin: number | null }) => (t.startMin !== null && t.startMin > 0 ? t.startMin : 15);\nexport const b = (t: { goal: number | null }) => (t.goal !== null && t.goal > 0 ? t.goal : 15);` }],
		["about the same reading of two fields of one object", { "src/a.ts": `${STATE}export const listOf = (state: State, wanted: string) => state.categories.find((c) => c.nameKey === wanted && c.archivedAt === null)?.id ?? null;\nexport const habitOf = (state: State, wanted: string) => state.habits.find((c) => c.nameKey === wanted && c.archivedAt === null)?.id ?? null;` }],
		["about the same test of two dates", { "src/a.ts": `${STATE}export const startsAt = (task: Dated) => (task.scheduled.kind === "datetime" ? task.scheduled.local : task.scheduled.date);\nexport const endsAt = (task: Dated) => (task.deadline.kind === "datetime" ? task.deadline.local : task.deadline.date);` }],
		["about the same reading of two fields of a class", { "src/a.ts": `${STATE}export class Store {\n\tconstructor(private state: State) {}\n\ttagOf(wanted: string) {\n\t\treturn this.state.tags.find((c) => c.nameKey === wanted && c.archivedAt === null)?.id ?? null;\n\t}\n\tsectionOf(wanted: string) {\n\t\treturn this.state.sections.find((c) => c.nameKey === wanted && c.archivedAt === null)?.id ?? null;\n\t}\n}` }],
		["about a constant used in two places", { "src/calendar.ts": CALENDAR, "src/a.ts": `import { layoutWeek, type Task } from "./calendar";\nexport function a(tasks: Task[], task: Task): number[] {\n\tconst from = task.plannedDurationMin !== null && task.plannedDurationMin > 60 ? task.plannedDurationMin : 60;\n\treturn [...layoutWeek(tasks, from), ...layoutWeek(tasks.slice(1), from)];\n}` }],
		["about two callers of one helper", { "src/calendar.ts": CALENDAR, "src/a.ts": `import { layoutWeek, type Task } from "./calendar";\nexport const a = (tasks: Task[]) => layoutWeek(tasks, 0);\nexport const b = (tasks: Task[]) => layoutWeek(tasks, 0);` }],
		["about two ranges with the same numbers", { "src/a.ts": `export const FOCUS = { min: 1, max: 60 };\nexport const DAYS = { min: 1, max: 60 };\nexport const STEPS = [5, 10, 15, 30, 60];\nexport const SNOOZE = [5, 10, 15, 30, 60];` }],
		["about two larger ranges with the same numbers", { "src/a.ts": `${SLOT}export const FOCUS = { startMin: 1, lengthMin: 60, step: 5, large: 15 };\nexport const DAYS = { startMin: 1, lengthMin: 60, step: 5, large: 15 };` }],
		["about unions that share one member", { "src/a.ts": `export type A = { kind: "date"; date: string } | { kind: "none" };\nexport type B = { kind: "week"; week: number } | { kind: "none" };` }],
		["about a Pick written twice", { "src/calendar.ts": CALENDAR, "src/a.ts": `import type { Task } from "./calendar";\nexport const a = (t: Pick<Task, "title">) => t.title;\nexport const b = (t: Pick<Task, "title">) => t.title.length;` }],
		["about a Pick of three fields written twice", { "src/a.ts": `${SLOT}export const a = (t: Pick<Slot, "title" | "note" | "done">) => t.title;\nexport const b = (t: Pick<Slot, "title" | "note" | "done">) => t.note;` }],
		...[
			["about another sign", "(s: Slot) => -s.startMin * s.lengthMin * 7", "(s: Slot) => ~s.startMin * s.lengthMin * 7"],
			["about other fields of a result", "(s: Slot) => save({ start: s.startMin, end: s.lengthMin })", "(s: Slot) => save({ from: s.startMin, to: s.lengthMin })"],
			["about other attributes", "(s: Slot) => <p id={s.title} role={s.note}>{s.lengthMin}</p>", "(s: Slot) => <p class={s.title} lang={s.note}>{s.lengthMin}</p>"],
			["about other words in a view", "(s: Slot) => <p id={s.title}>{s.lengthMin} tasks</p>", "(s: Slot) => <p id={s.title}>{s.lengthMin} habits</p>"],
			["about other words in a text", "(s: Slot) => `${s.title}, ${s.lengthMin} tasks`", "(s: Slot) => `${s.title}, ${s.lengthMin} habits`"],
			["about one shared view used twice", `(s: Slot) => {\n\tfor (const t of s.tags) save(t.length, "left", 7 * t.length);\n\treturn ${ROW};\n}`, `(s: Slot) => {\n\tif (s.lengthMin === 0) return null;\n\tsave(new Map([[s.title, 2]]), !s.done);\n\treturn ${ROW};\n}`],
			["about a call made once and a call made twice", "(s: Slot) => {\n\tconst key = s.next();\n\treturn save(s.title, key, key);\n}", "(s: Slot) => save(s.title, s.next(), s.next())"],
			["about a variable that changes", "(s: Slot) => {\n\tlet end = s.startMin;\n\tif (s.done) end += 5;\n\treturn save(s.title, s.lengthMin, end);\n}", "(s: Slot) => save(s.title, s.lengthMin, s.startMin)"],
			["about two tables with one shape", "() => [LONG.day.startMin, LONG.day.lengthMin]", "() => [SHORT.day.startMin, SHORT.day.lengthMin]"],
			["about a long value under a name used twice", "(s: Slot) => {\n\tconst key = `${s.title}, ${s.note}, ${s.startMin}, ${s.lengthMin}, ${s.done}, ${s.title.length}, ${s.tags.length}`;\n\tif (s.done) save(key);\n\tsave(key);\n}", "() => 1"],
			["about spaces between the same field", '(s: Slot) => s.title + " " + s.title + " " + s.title', '(s: Slot) => s.title + " " + s.title + " " + s.title'],
			["about a sentence that no constant holds", '() => save("The database is read-only for now.")', '() => save("two", "The database is read-only for now.")'],
			["about a short text", '() => save("Not now")', '() => save("two", NOT_NOW)'],
			["about a long key", '() => save("logwell-sidebar-collapsed-lists")', '() => save("two", STORED_KEY)'],
			["about a short pattern", '(s: Slot) => s.title.split(/\\s+/)', '(s: Slot) => s.tags.join().replace(/\\s+/, "")'],
		].map(([name, one, two]): [string, Record<string, string>] => [
			name!,
			{ "src/a.tsx": `${SLOT}declare function Row(props: object): null;\ndeclare const LONG: { day: Slot };\ndeclare const SHORT: { day: Slot };\nexport const NOT_NOW = "Not now";\nexport const STORED_KEY = "logwell-sidebar-collapsed-lists";\nexport const one = ${one};\nexport const two = ${two};` },
		]),
		["about the everyday calls of the language", { "src/a.ts": `export const names = (list: { name: string }[]) => list.map((x) => x.name).filter((n) => n !== "").sort();\nexport const keys = (list: { key: string }[]) => list.map((x) => x.key).filter((n) => n !== "").sort();` }],
	])("%s", (_, files) => {
		expect(found(files)).toEqual([]);
	});

	it("about names that are used all over", () => {
		const users = Array.from({ length: 60 }, (_, n) => `export const user${n} = (s: Slot) => save(${n}, s.title, s.note, s.done);`).join("\n");
		expect(found({ "src/a.ts": `${SLOT}${users}\nexport const one = (s: Slot) => (s.done ? s.title : s.note);\nexport const two = (s: Slot) => (s.done ? s.title : s.note);` })).toEqual([]);
	});

	const DATE_CALLS = "const d = new Date(0);\n\td.setUTCFullYear(n, 0, 1);";
	const lines = (count: number, word: string) => Array.from({ length: count }, (_, i) => `\tsave(n, "${word}${i}", ${i} + n);`).join("\n");
	it.each([
		["a few alike lines in the middle of two functions", ["a", "b"].map((name) => `export function ${name}(n: number, s: Slot) {\n${lines(6, name)}\n\tif (s.done) save(s.title, s.startMin, s.lengthMin, s.note);\n\tsave(s.tags, s.next, s.day, s.title);\n\treturn "${name}";\n}`).join("\n")],
		["a sum of two fields inside two methods", `export class A {\n\tone(s: Slot) {\n\t\treturn s.title + s.note;\n\t}\n}\nexport class B {\n\ttwo(s: Slot) {\n\t\treturn s.title + s.note;\n\t}\n}`],
		["a function and the one inside it", `export function outer(n: number) {\n\tconst inner = (m: number) => {\n\t\tconst d = new Date(0);\n\t\td.setUTCFullYear(m, 0, 1);\n${lines(6, "a").replaceAll("save(n", "save(m")}\n\t\treturn d.getTime();\n\t};\n\treturn inner(n);\n}`],
		["two long functions with two such calls each", `export function a(n: number) {\n\t${DATE_CALLS}\n${lines(9, "a")}\n}\nexport function b(n: number) {\n${lines(9, "b")}\n\t${DATE_CALLS}\n\treturn d;\n}`],
		["two callbacks without a name that differ in a line", `export function a(n: number) {\n${lines(12, "a")}\n\tsave((s: Slot) => {\n\t\tif (s.done) return s.title;\n\t\tsave(s.title, s.note, s.done, s.lengthMin);\n\t\tsave(s.tags, s.next);\n\t\treturn s.title + (s.note ?? s.title);\n\t});\n}\nexport function b(n: number) {\n${lines(12, "b")}\n\tsave((s: Slot) => {\n\t\tif (s.done) return s.title;\n\t\tsave(s.title, s.note, s.day, s.lengthMin);\n\t\tsave(s.tags, s.next);\n\t\treturn s.title + (s.note ?? s.title);\n\t});\n}`],
		["functions that share one rare call and an everyday one", `${[1, 2, 3, 4].map((n) => `export const time${n} = (d: Date) => d.getTime() + ${n};\n`).join("")}export function a(d: Date) {\n\tsave(d.toDateString());\n\treturn d.getTime() * d.getUTCDay();\n}\nexport function b(d: Date) {\n\tif (d.getUTCDay() > 5) return d.getTime();\n\treturn d.toUTCString();\n}`],
		["functions that use calls which many others use too", [1, 2, 3, 4].map((n) => `export function a${n}(el: HTMLElement, run: () => void) {\n${lines(n, "x").replaceAll("save(n", "save(run")}\n\tel.addEventListener("x${n}", run);\n\treturn () => el.removeEventListener("x${n}", run);\n}`).join("\n")],
		["functions that do more than the calls they share", `export function a(n: number) {\n\t${DATE_CALLS}\n\treturn [d.toDateString(), d.getUTCSeconds(), d.getTimezoneOffset()];\n}\nexport function b(n: number) {\n\tsave(n);\n\t${DATE_CALLS}\n\treturn { x: d.getUTCHours(), y: d.toUTCString(), z: d.getUTCDay() };\n}`],
	])("about %s", (_, code) => {
		expect(found({ "src/a.ts": SLOT + code })).toEqual([]);
	});
});

describe("the baseline", () => {
	const at = (name: string, line = 1) => ({ file: "src/a.ts", name, line });
	const finding = (names: string[], patch: Partial<Finding> = {}): Finding => ({ rule: "copy", firm: true, size: 10, sites: names.map((n) => at(n)), code: "", ...patch });
	const entry = (names: string[]): BaselineEntry => ({ rule: "copy", places: names.map((n) => `src/a.ts ${n}`), size: 10, note: "" });
	const counts = (findings: Finding[], baseline: BaselineEntry[]) => {
		const { fresh, stale } = compareWithBaseline(findings, baseline);
		return [fresh.length, stale.length];
	};

	it.each<[string, Finding[], BaselineEntry[], number[]]>([
		["a new copy is an error", [finding(["a", "b"])], [], [1, 0]],
		["a listed copy is not, wherever its lines moved", [finding([], { sites: [at("b", 90), at("a", 400)] })], [entry(["a", "b"])], [0, 0]],
		["a listed copy that grew is an error", [finding(["a", "b"], { size: 11 })], [entry(["a", "b"])], [1, 0]],
		["a third place is an error, once", [finding(["a", "b", "c"])], [entry(["a", "b"])], [1, 0]],
		["an entry whose copy is gone is an error", [], [entry(["a", "b"])], [0, 1]],
		["an entry with a place too many is an error", [finding(["a", "b"])], [entry(["a", "b", "c"])], [0, 1]],
		["a match just under the limit is no error, and its entry holds", [finding(["a", "b"], { firm: false }), finding(["c", "d"], { firm: false })], [entry(["a", "b"])], [0, 0]],
	])("%s", (_, findings, baseline, expected) => {
		expect(counts(findings, baseline)).toEqual(expected);
	});

	const [ab, cd] = [entry(["a", "b"]), entry(["c", "d"])];
	it.each<[string, BaselineEntry[], BaselineEntry[], number]>([
		["the same list", [ab, cd], [cd, ab], 0],
		["a shorter list", [ab], [ab, cd], 0],
		["an entry with fewer places and a smaller size", [{ ...ab, size: 5 }], [entry(["a", "b", "c"])], 0],
		["an entry whose file moved", [{ ...ab, places: ["src/a.ts a", "src/new.ts b"] }], [ab], 0],
		["a third place", [entry(["a", "b", "c"])], [ab], 1],
		["a larger size", [{ ...ab, size: 11 }], [ab], 1],
		["another rule", [{ ...ab, rule: "similar" }], [ab], 1],
		["one entry swapped for another", [ab], [cd], 1],
		["a second copy under the names of a listed one", [ab, { ...ab, places: ["src/b.ts a", "src/b.ts b"] }], [ab], 1],
		["two entries with the same names in another order", [{ ...ab, size: 5 }, ab], [ab, { ...ab, size: 5 }], 0],
		["a moved entry beside a longer one with its names", [{ ...ab, places: ["src/b.ts a", "src/b.ts b"] }, entry(["a", "b", "c"])], [entry(["a", "b", "c"]), ab], 0],
	])("counts what is new in it: %s", (_, now, before, expected) => {
		expect(addedEntries(now, before)).toHaveLength(expected);
	});
});

describe("npm run check:duplicates", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});
	function repo(files: Record<string, string>) {
		const root = mkdtempSync(join(tmpdir(), "duplicates-"));
		dirs.push(root);
		const write = (changed: Record<string, string>) => {
			for (const [path, text] of Object.entries(changed)) {
				mkdirSync(dirname(join(root, path)), { recursive: true });
				writeFileSync(join(root, path), text);
			}
		};
		const empty = Object.fromEntries(["tests", "e2e-tests", "scripts", "bridge"].map((dir) => [`${dir}/.keep`, ""]));
		write({ ...empty, "scripts/duplicate-baseline.json": "[]", "tests/a.test.ts": "layoutWeek; extra; IcsComponent;", ...files });
		const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
		git("init", "-q");
		git("add", ".");
		git("config", "user.name", "t");
		git("config", "user.email", "t@example.com");
		git("config", "commit.gpgsign", "false");
		git("commit", "-qm", "start");
		const run = (...argv: string[]) => {
			const out: string[] = [];
			return { code: main(argv, root, (text) => out.push(text)), text: out.join("\n") };
		};
		return { write, run, git };
	}

	const EXTRA = `${PLANNED_IMPORT}export const extra = (t: Task) => (t.plannedDurationMin !== null && t.plannedDurationMin > 0 ? t.plannedDurationMin : DEFAULT_DURATION_MIN);\n`;
	const LISTED = { rule: "copy", places: ["src/calendar.ts layoutWeek", "src/event.ts extra"], size: 50 };

	it("fails on a new copy and names both places", () => {
		const { write, run } = repo({ "src/calendar.ts": CALENDAR });
		expect(run().code).toBe(0);
		write({ "src/event.ts": EXTRA });
		const { code, text } = run();
		expect(code).toBe(1);
		expect(text).toContain("src/calendar.ts:8 layoutWeek\n    src/event.ts:2 extra");
	});

	it("--since lists a new private symbol with its relatives, and a new field nothing reads", () => {
		const { write, run } = repo({ "src/calendar.ts": CALENDAR });
		write({
			"src/calendar.ts": `${CALENDAR}const plannedDurationText = (task: Task) => String(task.plannedDurationMin);\nexport const extra = plannedDurationText;\n`,
			"src/ics.ts": `export interface IcsComponent { name: string; uid: string; beginLine: string }\ninterface Sent { only: string }\nexport const extra = (c: IcsComponent) => {\n\tc.beginLine = "";\n\tconst { uid } = c;\n\treturn c.name + uid;\n};\n`,
		});
		const { code, text } = run("--since", "HEAD");
		expect(code).toBe(0);
		expect(text).toMatch(/src\/calendar\.ts:13 plannedDurationText\n {4}like src\/calendar\.ts:\d+ \w+/u);
		expect(text).toContain("src/ics.ts:1 IcsComponent.beginLine");
		expect(text).not.toMatch(/IcsComponent\.(?:name|uid)|Sent\.only/u);
	});

	it.each([
		["by a word of its name", "export const SNOOZE_DURATION_MIN = 7;", "like src/calendar.ts:3 DEFAULT_DURATION_MIN"],
		["by the fields it reads", "export const x = (t: { plannedDurationMin: number }) => t.plannedDurationMin;", "like src/calendar.ts:4 layoutWeek"],
		["by the fields of a type", "export interface Extra { title: string; plannedDurationMin: number | null }", "like src/calendar.ts:2 Task"],
		["to nothing when they share next to nothing", "export const y = (t: number[]) => [t.length, t.at(5), t.at(6), t.at(7), t.at(8)];", "like nothing in src/"],
	])("--since relates a new symbol %s", (_, code, like) => {
		const { write, run } = repo({ "src/calendar.ts": `${CALENDAR.replace("(const task of tasks)", "(const task of tasks.slice(0, tasks.length))")}` });
		write({ "src/new.ts": code });
		expect(run("--since", "HEAD").text).toContain(`src/new.ts:1 ${/(?:const|interface) (\w+)/u.exec(code)![1]}\n    ${like}`);
	});

	it("--since reads a renamed file under its old name, and lists nothing that only moved", () => {
		const { run, git } = repo({ "src/calendar.ts": CALENDAR });
		git("mv", "src/calendar.ts", "src/week.ts");
		git("commit", "-qm", "move");
		const { code, text } = run("--since", "HEAD~1");
		expect(code).toBe(0);
		expect(text).not.toContain("New since");
	});

	it("--since lists a second symbol under a name that another file already has", () => {
		const { write, run } = repo({ "src/time.ts": "export const extra = (year: number) => year;" });
		write({ "src/event.ts": "const extra = (text: string) => text.length;\nexport const layoutWeek = extra;" });
		expect(run("--since", "HEAD").text).toMatch(/src\/event\.ts:1 extra\n {4}like src\/time\.ts:1 extra/u);
	});

	it("--since compares with where the branch began, not with what the other branch did since", () => {
		const { write, run, git } = repo({ "src/calendar.ts": CALENDAR, "src/event.ts": EXTRA, "scripts/duplicate-baseline.json": JSON.stringify([LISTED]) });
		git("checkout", "-qb", "other");
		write({ "src/event.ts": "", "scripts/duplicate-baseline.json": "[]" });
		git("commit", "-qam", "remove the copy");
		git("checkout", "-q", "-");
		const { code, text } = run("--since", "other");
		expect([code, text]).toEqual([0, "check-duplicates: ok (2 files, 1 known copies)"]);
	});

	it("--since takes the first baseline as it is", () => {
		const { write, run, git } = repo({ "src/calendar.ts": CALENDAR, "src/event.ts": EXTRA });
		git("rm", "-q", "scripts/duplicate-baseline.json");
		git("commit", "-qm", "before the check");
		write({ "scripts/duplicate-baseline.json": JSON.stringify([LISTED]) });
		expect(run("--since", "HEAD").code).toBe(0);
	});

	it("--since names a missing commit in one line", () => {
		const { run } = repo({ "src/calendar.ts": CALENDAR });
		expect(run("--since", "no-such-branch")).toEqual({ code: 2, text: 'check-duplicates: "no-such-branch" is no commit here; fetch it or name another one' });
	});

	it.each([
		["without a reason", {}, 1, "has no `accepted` text"],
		["with an empty reason", { accepted: " " }, 1, "has no `accepted` text"],
		["with a reason", { accepted: "The sync may not import the calendar" }, 0, "accepted: The sync may not import the calendar\n    copy: src/calendar.ts layoutWeek + src/event.ts extra"],
	])("--since takes a new baseline entry only %s", (_, reason, expected, said) => {
		const { write, run } = repo({ "src/calendar.ts": CALENDAR });
		write({ "src/event.ts": EXTRA, "scripts/duplicate-baseline.json": JSON.stringify([{ ...LISTED, ...reason }]) });
		expect(run().code).toBe(0);
		const { code, text } = run("--since", "HEAD");
		expect(code).toBe(expected);
		expect(text).toContain(said);
	});
});
