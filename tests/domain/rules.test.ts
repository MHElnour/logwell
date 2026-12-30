import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isDomainError } from "../../src/domain/errors";
import { basenameOf, fileNameOf, joinPath, noteDisplayName, noteLinkPath, noteNameCandidate, rewriteNotePath, sanitizeNoteName } from "../../src/domain/notes";
import { compareSortKeys, keyAfter, keyBetween, rekeyOrder } from "../../src/domain/sortKey";
import { isValidTagKey, normalizeTagKey, requireTagKey, tagDisplayName } from "../../src/domain/tags";
import { assertCanBecomeSubtask, assertUniqueCategoryName, canBeParentOf, durationMinutesOf, isSectionOf, requireTitle } from "../../src/domain/tasks";
import { type Category, isOneOf, type Task, WEEKDAYS } from "../../src/domain/types";
import { noteInsertName } from "../../src/obsidian/tokenChoice";

describe("rules", () => {
	function task(id: string, parentId: string | null = null): Task {
		return {
			id,
			title: id,
			descriptionNote: null,
			categoryId: "inbox",
			tagKeys: [],
			parentId,
			sectionId: null,
			scheduled: null,
			deadline: null,
			plannedDurationMin: null,
			urgent: false,
			important: false,
			priority: 0,
			status: "open",
			completedAt: null,
			repeat: null,
			sortKey: "V",
			createdAt: "2026-10-01T00:00:00.000Z",
			modifiedAt: "2026-10-01T00:00:00.000Z",
		};
	}

	it.each<[typed: string, minutes: number | null | undefined]>([
		["20", 20],
		[" 20 ", 20],
		["1", 1],
		["1440", 1440],
		["", null],
		["  ", null],
		["0", undefined],
		["1441", undefined],
		["2e1", undefined],
		["20.0", undefined],
		["2.5", undefined],
		["-5", undefined],
		["1h", undefined],
	])("#247: the minutes typed as \"%s\" are %s: a whole number in digits, or none", (typed, minutes) => {
		expect(durationMinutesOf(typed)).toBe(minutes);
	});

	describe("tags", () => {
		it("normalizes keys: NFC, trimmed, lowercased", () => {
			expect(normalizeTagKey("  #Learning ")).toBe("learning");
			expect(normalizeTagKey("Café")).toBe("café");
			expect(normalizeTagKey("#learning")).toBe(normalizeTagKey("#Learning"));
		});

		it("allows letters, digits, - _ /", () => {
			expect(isValidTagKey("work/deep-focus_2")).toBe(true);
			expect(isValidTagKey("über")).toBe(true);
			expect(isValidTagKey("two words")).toBe(false);
			expect(isValidTagKey("a#b")).toBe(false);
			expect(() => requireTagKey("bad tag")).toThrow(/letters, digits/);
		});

		it("keeps the display casing", () => {
			expect(tagDisplayName("#Learning")).toBe("Learning");
		});
	});

	describe("titles and categories", () => {
		it("rejects empty titles after trimming", () => {
			expect(requireTitle("  Buy milk ")).toBe("Buy milk");
			try {
				requireTitle("   ");
				expect.unreachable();
			} catch (err) {
				expect(isDomainError(err, "TitleRequired")).toBe(true);
			}
		});

		it.each<[string, string, string]>([
			["words", "a".repeat(600), "a".repeat(500)],
			["an emoji", `${"a".repeat(499)}😀 and more`, "a".repeat(499)],
			["an emoji made of several", `${"a".repeat(495)}👩‍👩‍👧 and more`, "a".repeat(495)],
			["an emoji that just fits", `${"a".repeat(498)}😀 and more`, `${"a".repeat(498)}😀`],
			["a space", `${"a".repeat(499)} and more`, "a".repeat(499)],
			["one sign longer than a title", `e${"\u0301".repeat(600)}`.normalize("NFD"), `é${"\u0301".repeat(499)}`],
		])("a title that is too long is cut once, never within an emoji and never after a space: %s", (_name, raw, title) => {
			expect(requireTitle(raw)).toBe(title);
			expect(requireTitle(title)).toBe(title);
		});

		it("category names are unique case-insensitively", () => {
			const cats: Category[] = [
				{ id: "a", name: "Study", icon: null, color: null, nameKey: "study", isInbox: false, sortKey: "V", createdAt: "", modifiedAt: "" },
			];
			expect(() => assertUniqueCategoryName(cats, "STUDY", null)).toThrow(/already exists/);
			expect(() => assertUniqueCategoryName(cats, "Study", "a")).not.toThrow();
			expect(() => assertUniqueCategoryName(cats, "Exercise", null)).not.toThrow();
		});
	});

	describe("subtask depth", () => {
		it("blocks a subtask of a subtask", () => {
			const parent = task("p");
			const child = task("c", "p");
			const candidate = task("x");
			expect(() => assertCanBecomeSubtask(candidate, child, [parent, child, candidate])).toThrow(
				"Only one subtask level is supported",
			);
		});

		it("blocks a parent from becoming a subtask", () => {
			const parent = task("p");
			const child = task("c", "p");
			const other = task("o");
			expect(() => assertCanBecomeSubtask(parent, other, [parent, child, other])).toThrow(
				"Only one subtask level is supported",
			);
		});

		it.each([
			{ name: "a top-level task, for another task", parent: task("p"), taskId: "t", can: true },
			{ name: "a top-level task, for a task not created yet", parent: task("p"), taskId: undefined, can: true },
			{ name: "a subtask", parent: task("c", "p"), taskId: "t", can: false },
			{ name: "a subtask, for a task not created yet", parent: task("c", "p"), taskId: undefined, can: false },
			{ name: "the task itself", parent: task("t"), taskId: "t", can: false },
			{ name: "no task", parent: undefined, taskId: "t", can: false },
		])("#215: a parent may be $name: $can", ({ parent, taskId, can }) => {
			expect(canBeParentOf(parent, taskId)).toBe(can);
		});

		it.each([
			{ name: "a section of the task's list", section: { categoryId: "work" }, can: true },
			{ name: "a section of another list", section: { categoryId: "home" }, can: false },
			{ name: "no section", section: undefined, can: false },
		])("#215: a task in the list work may be in $name: $can", ({ section, can }) => {
			expect(isSectionOf(section, "work")).toBe(can);
		});

		it("allows a plain task under a top-level task", () => {
			const a = task("a");
			const b = task("b");
			expect(() => assertCanBecomeSubtask(a, b, [a, b])).not.toThrow();
		});
	});

	describe("note names", () => {
		it("removes forbidden characters and collapses whitespace", () => {
			expect(sanitizeNoteName('Plan: a/b  "draft" #1 [x] ^y | z?')).toBe("Plan ab draft 1 x y z");
		});

		it("falls back to Untitled task", () => {
			expect(sanitizeNoteName("///")).toBe("Untitled task");
			expect(sanitizeNoteName("...")).toBe("Untitled task");
		});

		it("truncates to 100 characters", () => {
			expect(sanitizeNoteName("x".repeat(150))).toHaveLength(100);
		});

		it("probes Title.md, Title (2).md, …", () => {
			expect(noteNameCandidate("Plan", 1)).toBe("Plan.md");
			expect(noteNameCandidate("Plan", 2)).toBe("Plan (2).md");
		});

		it("probes another extension, or a folder name with none", () => {
			expect(noteNameCandidate("Backup", 1, ".json")).toBe("Backup.json");
			expect(noteNameCandidate("Backup", 3, ".json")).toBe("Backup (3).json");
			expect(noteNameCandidate("Export", 1, "")).toBe("Export");
			expect(noteNameCandidate("Export", 2, "")).toBe("Export (2)");
		});

		it("joins a folder and a name; the vault root and stray slashes add nothing", () => {
			expect(joinPath("Notes/Work", "Plan.md")).toBe("Notes/Work/Plan.md");
			expect(joinPath("/", "Plan.md")).toBe("Plan.md");
			expect(joinPath("", "Plan.md")).toBe("Plan.md");
			expect(joinPath("/Notes/", "Plan.md")).toBe("Notes/Plan.md");
		});

		it("rewrites exact file paths and folder prefixes", () => {
			expect(rewriteNotePath("Plan.md", "Plan.md", "Plan v2.md", false)).toBe("Plan v2.md");
			expect(rewriteNotePath("Other.md", "Plan.md", "Plan v2.md", false)).toBeNull();
			expect(rewriteNotePath("Notes/a/Plan.md", "Notes", "Archive/Notes", true)).toBe("Archive/Notes/a/Plan.md");
			expect(rewriteNotePath("Notes2/Plan.md", "Notes", "X", true)).toBeNull();
			expect(basenameOf("a/b/Plan v2.md")).toBe("Plan v2");
		});
	});

	describe("sort keys", () => {
		it("always finds a key strictly between", () => {
			let lo: string | null = null;
			const keys: string[] = [];
			for (let i = 0; i < 50; i++) {
				const k = keyBetween(lo, null);
				if (lo !== null) expect(compareSortKeys(lo, k)).toBe(-1);
				keys.push(k);
				lo = k;
			}
			let a = "V";
			const b = "W";
			for (let i = 0; i < 100; i++) {
				const k = keyBetween(a, b);
				expect(a < k && k < b).toBe(true);
				expect(k.endsWith("0")).toBe(false);
				a = k;
			}
			expect(keyAfter(keys) > keys[keys.length - 1]!).toBe(true);
		});

		it("#107: a reorder keeps every two records other than the moved one in their order, those outside it too", async () => {
			interface Rec {
				id: string;
				sortKey: string;
			}
			const compare = (a: Rec, b: Rec) => compareSortKeys(a.sortKey, b.sortKey) || compareSortKeys(a.id, b.id);
			await fc.assert(
				fc.property(
					// Few distinct keys, so equal keys (the first task of every list) are common.
					fc.array(fc.record({ key: fc.constantFrom("H", "M", "V", "c", "k"), inOrder: fc.boolean() }), { minLength: 2, maxLength: 14 }),
					fc.nat(),
					fc.nat(),
					(spec, from, to) => {
						const all: Rec[] = spec.map((r, n) => ({ id: String(n).padStart(2, "0"), sortKey: r.key })).sort(compare);
						const shown = all.filter((_, n) => spec[Number(all[n]!.id)]!.inOrder);
						fc.pre(shown.length >= 2);
						const moved = shown[from % shown.length]!;
						const order = shown.filter((r) => r !== moved);
						const i = to % shown.length;
						order.splice(i, 0, moved);
						const keys = rekeyOrder(order, i, all.filter((r) => !shown.includes(r)), compare);
						const after = new Map(all.map((r) => [r, { id: r.id, sortKey: keys.get(r) ?? r.sortKey }]));
						const now = (r: Rec) => after.get(r)!;
						// The order is the new sort order of its records.
						for (let n = 1; n < order.length; n++) expect(compare(now(order[n - 1]!), now(order[n]!))).toBeLessThan(0);
						// Every other pair keeps its order.
						const rest = all.filter((r) => r !== moved);
						for (let n = 1; n < rest.length; n++) expect(compare(now(rest[n - 1]!), now(rest[n]!))).toBeLessThan(0);
						for (const key of keys.values()) expect(key.endsWith("0")).toBe(false);
					},
				),
				{ numRuns: 2000 },
			);
		});

		it("handles the start bound", () => {
			let hi = "V";
			for (let i = 0; i < 50; i++) {
				const k = keyBetween(null, hi);
				expect(k < hi).toBe(true);
				expect(k > "").toBe(true);
				hi = k;
			}
		});
	});
});

// Issue 28: a linked note's name hides only the ".md" extension; any other extension stays.

describe("noteDisplayName", () => {
	it("hides .md, whatever the case, and the folders", () => {
		expect(noteDisplayName("Notes/Budget.md")).toBe("Budget");
		expect(noteDisplayName("Budget.MD")).toBe("Budget");
		expect(noteDisplayName("Budget")).toBe("Budget");
	});

	it("a link path keeps the folders and hides only .md; a file name keeps its extension", () => {
		expect(noteLinkPath("Notes/Budget.MD")).toBe("Notes/Budget");
		expect(noteLinkPath("Files/report.pdf")).toBe("Files/report.pdf");
		expect(fileNameOf("a/b/archive.tar.gz")).toBe("archive.tar.gz");
		expect(fileNameOf("Budget.md")).toBe("Budget.md");
	});

	it("keeps any other extension", () => {
		expect(noteDisplayName("Files/report.pdf")).toBe("report.pdf");
		expect(noteDisplayName("a/b/archive.tar.gz")).toBe("archive.tar.gz");
		expect(noteDisplayName("Plan.v2.md")).toBe("Plan.v2");
	});

	it("leaves basenameOf as it was: any extension is dropped", () => {
		expect(basenameOf("Files/report.pdf")).toBe("report");
		expect(basenameOf("Notes/Budget.md")).toBe("Budget");
	});

	it("is the name a link inserts for a unique note", () => {
		expect(noteInsertName("Files/report.pdf", ["Files/report.pdf"])).toBe("report.pdf");
		expect(noteInsertName("Notes/Budget.md", ["Notes/Budget.md"])).toBe("Budget");
	});
});

describe("isOneOf", () => {
	it.each<[value: string, given: unknown, isAllowed: boolean]>([
		["an allowed value", "MO", true],
		["another word", "monday", false],
		["another case", "mo", false],
		["nothing", undefined, false],
		["null", null, false],
		["a number", 0, false],
		["a list that holds an allowed value", ["MO"], false],
	])("%s", (_value, given, isAllowed) => {
		expect(isOneOf(WEEKDAYS, given)).toBe(isAllowed);
	});
});
