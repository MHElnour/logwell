import { join } from "node:path";
import { ESLint, Linter } from "eslint";
import { parser } from "typescript-eslint";
import { beforeAll, describe, expect, it } from "vitest";

// The lint rules that keep one owner per idea (FENCES in eslint.config.mjs), run as the config gives them for a file.

const FILES = ["src/app/views.ts", "src/domain/time.ts", "src/domain/calendar.ts", "src/domain/caldav/event.ts", "src/app/DataService.ts", "src/domain/text.ts", "src/domain/ports.ts", "src/ui/calendar/format.ts", "src/ui/AppRoot.tsx"] as const;
type File = (typeof FILES)[number];
interface Selector {
	selector: string;
	message: string;
}
const configs = new Map<File, Linter.Config>();
const selectorsOf = (file: File) => (configs.get(file)?.rules?.["no-restricted-syntax"] as ["error", ...Selector[]]).slice(1) as Selector[];

beforeAll(async () => {
	const eslint = new ESLint({ cwd: join(import.meta.dirname, "..", "..") });
	for (const file of FILES) {
		configs.set(file, (await eslint.calculateConfigForFile(file)) as Linter.Config);
	}
});

function messages(file: File, code: string, selectors = selectorsOf(file)): string[] {
	const { plugins } = configs.get(file) as Linter.Config;
	const config: Linter.Config = {
		files: ["**/*.ts", "**/*.tsx"],
		languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
		plugins: { logwell: plugins?.logwell ?? {} },
		rules: { "no-restricted-syntax": ["error", ...selectors], "logwell/clamp": "error" },
	};
	return new Linter().verify(code, config, file).map((m) => m.message);
}

const PLANNED = "function effective(task) { return task.plannedDurationMin !== null && task.plannedDurationMin > 0 ? task.plannedDurationMin : DEFAULT_DURATION_MIN; }";

const STOPPED: [string, File, string, RegExp][] = [
	["the date library", "src/app/views.ts", 'import { DateTime } from "luxon";', /goes through/u],
	["the date library, loaded late", "src/app/views.ts", 'const l = await import("luxon");', /goes through/u],
	["a new date", "src/app/views.ts", "const now = new Date();", /goes through/u],
	["the date of a parser result", "src/app/views.ts", "const d = result.date();", /parsed components/u],
	["the start of a year beside the owner", "src/domain/time.ts", "function utcYearStartMs(year) { const d = new Date(0); d.setUTCFullYear(year, 0, 1); return d.getTime(); }", /utcDay, dayNumOf/u],
	["the start of a year under another name", "src/domain/time.ts", "const january = (y) => Date.UTC(y, 0, 1);", /utcDay, dayNumOf/u],
	["a date read from built text", "src/domain/time.ts", "const january = (y) => Date.parse(`${y}-01-01T00:00:00Z`);", /utcDay, dayNumOf/u],
	["a date read from joined text", "src/domain/time.ts", 'const january = (y) => Date.parse(y + "-01-01T00:00:00Z");', /utcDay, dayNumOf/u],
	["a new date from built text", "src/domain/time.ts", "const january = (y) => new Date(`${y}-01-01T00:00:00Z`);", /utcDay, dayNumOf/u],
	["a date built with the date library", "src/domain/time.ts", "const january = (y) => DateTime.utc(y, 1, 1);", /utcDay, dayNumOf/u],
	["a local date built with the date library", "src/domain/time.ts", "const january = (y) => DateTime.local(y, 1, 1);", /utcDay, dayNumOf/u],
	["a date built from fields", "src/domain/time.ts", "const january = (year) => DateTime.fromObject({ year });", /utcDay, dayNumOf/u],
	["an instant as text", "src/app/views.ts", "const s = clock.now().toISOString();", /instantOf/u],
	["the date of a wall time", "src/app/views.ts", "const d = local.slice(0, 10);", /wallDateOf/u],
	["the date of a wall time in a field", "src/app/views.ts", "const d = task.scheduled.local.substring(0, 10);", /wallDateOf/u],
	["the clock of a wall time", "src/app/views.ts", "const t = local.slice(11, 16);", /wallDateOf/u],
	["the clock format", "src/domain/caldav/event.ts", 'const s = formatLatin(dt, "HH:mm");', /clockTimeOf/u],
	["the clock format of the date library", "src/domain/caldav/event.ts", 'const s = dt.toFormat("HH:mm");', /clockTimeOf/u],
	["the wall time format", "src/domain/caldav/event.ts", "const FORMAT = \"yyyy-MM-dd'T'HH:mm\";", /clockTimeOf/u],
	["minutes in a day", "src/app/views.ts", "const a = n % 1440;", /DAY_MIN/u],
	["milliseconds in a day", "src/app/views.ts", "const a = 86_400_000;", /DAY_MIN/u],
	["minutes in a day as a product", "src/app/views.ts", "const a = 24 * 60;", /DAY_MIN/u],
	["minutes in a day as a product, turned round", "src/app/views.ts", "const a = 60 * 24;", /DAY_MIN/u],
	["the planned duration rule", "src/domain/caldav/event.ts", PLANNED, /calendarDurationOf/u],
	["the planned duration rule in the owner's file", "src/domain/calendar.ts", PLANNED, /calendarDurationOf/u],
	["the default length as a fallback", "src/app/views.ts", "const lengthOf = (own) => own ?? DEFAULT_DURATION_MIN;", /calendarDurationOf/u],
	["the default length as a choice", "src/app/views.ts", "const lengthOf = (own) => (own ? own : DEFAULT_DURATION_MIN);", /calendarDurationOf/u],
	["the default length as a result", "src/app/views.ts", "function f(own) { if (own) return own; return DEFAULT_DURATION_MIN; }", /calendarDurationOf/u],
	["whether a duration is planned", "src/app/views.ts", "const has = task.plannedDurationMin > 0;", /calendarDurationOf/u],
	["whether no duration is planned", "src/app/views.ts", "const none = x.plannedDurationMin <= 0;", /calendarDurationOf/u],
	["whether a duration is planned, turned round", "src/app/views.ts", "const has = 1 <= task.plannedDurationMin;", /calendarDurationOf/u],
	["whether an unpacked duration is planned", "src/app/views.ts", "const has = ({ plannedDurationMin }) => plannedDurationMin > 0;", /calendarDurationOf/u],
	["thirty minutes as a fallback", "src/app/views.ts", "const lengthOf = (t) => t.plannedDurationMin || 30;", /calendarDurationOf/u],
	["thirty minutes as a choice", "src/app/views.ts", "const lengthOf = (t) => (t.plannedDurationMin === null ? 30 : t.plannedDurationMin);", /calendarDurationOf/u],
	["thirty minutes returned early", "src/app/views.ts", "function f(task) { if (task.plannedDurationMin === null) return 30; return task.plannedDurationMin; }", /calendarDurationOf/u],
	["thirty minutes returned last", "src/app/views.ts", "function f(task) { if (task.plannedDurationMin) { return task.plannedDurationMin; } return 30; }", /calendarDurationOf/u],
	["thirty minutes for a renamed field", "src/app/views.ts", "const f = ({ plannedDurationMin: m }) => m ?? 30;", /calendarDurationOf/u],
	["thirty minutes for a renamed field, checked", "src/app/views.ts", "const f = ({ plannedDurationMin: n }) => (n && n > 0 ? n : 30);", /calendarDurationOf/u],
	["thirty minutes for a renamed field, returned", "src/app/views.ts", "function f(task) { const { plannedDurationMin: n } = task; if (!n) return 30; return n; }", /calendarDurationOf/u],
	["thirty minutes for a constant that holds the field", "src/app/views.ts", "function f(task) { const own = task.plannedDurationMin; return own ?? 30; }", /calendarDurationOf/u],
	["line endings", "src/app/views.ts", 'const s = raw.replace(/\\r\\n?/gu, "\\n");', /unixLineEnds/u],
	["line endings, the other pattern", "src/app/views.ts", 'const s = raw.replace(/\\r?\\n/g, "\\n");', /unixLineEnds/u],
	["line endings, both spelled out", "src/app/views.ts", 'const s = raw.replace(/\\r\\n|\\r/g, "\\n");', /unixLineEnds/u],
	["line endings as plain text", "src/app/views.ts", 'const s = raw.replaceAll("\\r\\n", "\\n");', /unixLineEnds/u],
	["whitespace", "src/app/views.ts", 'const s = raw.replace(/\\s+/g, " ").trim();', /collapseWhitespace/u],
	["typed text", "src/app/views.ts", 'const s = raw.normalize("NFC").trim();', /normalizedText/u],
	["typed text, turned round", "src/app/views.ts", 'const s = raw.trim().normalize("NFC");', /normalizedText/u],
	["a range", "src/app/views.ts", "const n = Math.max(lo, Math.min(hi, x));", /clamp/u],
	["a range, turned round", "src/app/views.ts", "const n = Math.min(hi, Math.max(lo, x));", /clamp/u],
	["a range as a choice", "src/app/views.ts", "const f = (v, low, high) => (v < low ? low : v > high ? high : v);", /clamp/u],
	["a range as a choice, turned round", "src/app/views.ts", "const n = max >= this.x ? (this.x >= min ? this.x : min) : max;", /clamp/u],
	["a range as a choice, half turned", "src/app/views.ts", "const f = (v, low, high) => (v < low ? low : v <= high ? v : high);", /clamp/u],
	["a plural", "src/app/views.ts", 'const s = `${n} task${n === 1 ? "" : "s"}`;', /plural/u],
	["a plural, turned round", "src/app/views.ts", 'const s = `${n} task${n !== 1 ? "s" : ""}`;', /plural/u],
	["the name of the Inbox", "src/app/views.ts", 'const s = "Inbox";', /INBOX_NAME/u],
	["the name of the Inbox in a view", "src/ui/AppRoot.tsx", "const s = <b> Inbox </b>;", /INBOX_NAME/u],
	["a file name", "src/app/views.ts", 'const s = path.split("/").pop();', /fileNameOf/u],
	["a file name by its last slash", "src/app/views.ts", 'const s = file.path.slice(file.path.lastIndexOf("/") + 1);', /fileNameOf/u],
	["a localized date", "src/app/views.ts", "const s = d.toLocaleDateString();", /formatDate/u],
	["a localized time", "src/app/views.ts", "const s = d.toLocaleTimeString();", /formatDate/u],
];

describe("fences", () => {
	it.each(STOPPED)("stop %s", (_, file, code, message) => {
		expect(messages(file, code)).toEqual(expect.arrayContaining([expect.stringMatching(message)]));
	});

	it("are each needed: every pattern stops a case above that no other one stops", () => {
		// The name of an exempted owner is no part of the pattern.
		const patternOf = ({ selector }: Selector) => selector.split(":not([id.name=")[0]!;
		const needed = STOPPED.map(([, file, code]) => selectorsOf(file).filter((s) => messages(file, code, [s]).some((m) => m === s.message))).flatMap((hits) => (hits.length === 1 ? hits.map(patternOf) : []));
		expect(selectorsOf("src/app/views.ts").map(patternOf).filter((s) => !needed.includes(s))).toEqual([]);
	});

	it.each<[string, File, string]>([
		["the owner itself", "src/domain/time.ts", "function computeSteadyDay(y, m, d) { const start = new Date(0); start.setUTCFullYear(y, m - 1, d); return start; }"],
		["a planned duration that is only passed on", "src/app/views.ts", "const row = { plannedDurationMin: input.plannedDurationMin ?? null, shown: t.plannedDurationMin !== null ? format(t.plannedDurationMin) : null };"],
		["other slices and numbers", "src/app/views.ts", "const a = [list.slice(0, 5), text.slice(10), date.slice(0, 4), 30, 60];"],
		["one bound", "src/app/views.ts", "const n = Math.max(0, Math.round(x * Math.min(1, y)));"],
		["the first ten of anything", "src/app/views.ts", "const a = [names.slice(0, 10), id.substring(0, 10)];"],
		["a changed duration over the stored one", "src/app/views.ts", "const a = patch.plannedDurationMin ?? task.plannedDurationMin; const b = patch.plannedDurationMin !== undefined ? patch.plannedDurationMin : task.plannedDurationMin;"],
		["a planned duration as text", "src/app/views.ts", 'const s = String(task.plannedDurationMin ?? "");'],
		["another thirty in a function that reads the duration", "src/app/views.ts", "function f(t, wide) { save(t.plannedDurationMin); if (wide) return 30; return wide ? 30 : 10; }"],
		["the smaller of two pairs", "src/app/views.ts", "const n = Math.max(Math.min(a, b), Math.min(c, d)) - Math.min(Math.max(a, b), Math.max(c, d));"],
		["a choice between other values", "src/app/views.ts", "const n = v < low ? small : v > high ? big : v; const m = a < b ? -1 : a > b ? 1 : 0; const k = v < low ? low : v < high ? high : v; const o = v < low ? low : v > high ? high : other; const e = v < low ? low : v === high ? high : v;"],
		["the largest of three", "src/app/views.ts", "const n = Math.max(a, b, Math.min(c, d));"],
		["1440 of another unit", "src/app/views.ts", "const WIDE_PX = 1440; const wide = width >= 1440;"],
		["a part of a zone or a link", "src/app/views.ts", 'const a = zone.split("/").pop(); const b = url.slice(0, url.lastIndexOf("/", from)); const c = path.lastIndexOf("/", from);'],
		["the clock format as a hint", "src/app/views.ts", 'input.setPlaceholder("HH:mm");'],
		["an s that is no plural", "src/app/views.ts", 'const flags = dotAll ? "s" : "";'],
		["lines joined into one", "src/app/views.ts", 'const s = raw.replace(/\\r?\\n/g, " ");'],
		["other replacements", "src/app/views.ts", 'const s = raw.replace(/\\s+$/u, "").replace(/\\r$/u, "");'],
	])("allow %s", (_, file, code) => {
		expect(messages(file, code)).toEqual([]);
	});

	it("keep the date fences in every file", () => {
		const code = 'import { DateTime } from "luxon"; const a = new Date(); const b = result.date();';
		const count = (file: File) => messages(file, code).length;
		expect(FILES.map((file) => [file, count(file)])).toEqual([
			["src/app/views.ts", 3],
			["src/domain/time.ts", 1],
			["src/domain/calendar.ts", 2],
			["src/domain/caldav/event.ts", 3],
			["src/app/DataService.ts", 2],
			["src/domain/text.ts", 3],
			["src/domain/ports.ts", 2],
			["src/ui/calendar/format.ts", 3],
			["src/ui/AppRoot.tsx", 3],
		]);
	});
});
