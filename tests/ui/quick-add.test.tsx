// @vitest-environment happy-dom
import { Modal } from "obsidian";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CheckpointApp } from "../../src/app/App";
import { DEFAULT_SETTINGS } from "../../src/app/settings";
import { plainRule } from "../../src/domain/recurrence";
import { datesAhead, requireRepeat } from "../../src/domain/repeat";
import { dateSpecWallDate } from "../../src/domain/time";
import { INBOX_ID, INBOX_NAME, type RepeatEnd, type Task } from "../../src/domain/types";
import type { Chip } from "../../src/parsing";
import { QuickAddModal } from "../../src/obsidian/QuickAddModal";
import type { QuickAddPreset } from "../../src/ui/host";
import { QuickAddModel, addedText } from "../../src/ui/quickadd/QuickAddModel";
import { chipLabel } from "../../src/ui/quickadd/chipLabels";
import { manualPills } from "../../src/ui/quickadd/manualPills";
import { NEVER_END, type PresetId, type RepeatChoice, type RepeatDraft, choiceOfDraft, draftOf, presetChoice, presetHint, repeatLine, ruleText, shortRuleText } from "../../src/ui/repeat";
import { DEADLINE_CLEARED_TEXT } from "../../src/ui/repeatActions";
import { FakeNotes, appHarness } from "../app/harness";
import { sequentialIds } from "../helpers";
import { harness as storeHarness } from "../persistence/fixtures";
import { choiceField, choose, click, datePop, dateTool, drawn, formTasks, keydown, labelledBy, mountApp, mountQuickForm, obsidianElement, type ObsidianElement, openChoice, pickerField, pickerRow, popDay, pressFocused, pressKey, pressPlain, q, qa, type QuickFormOptions, quickModel, settle, text, titleInput, typeInto } from "./app-helpers";
import { WEDNESDAY_CLOCK } from "./repeat-helpers";

// Quick Add UI: real services, real parser, a fake host.
// The harness clock is 2026-10-01T10:00Z (Thursday); the zone is Europe/Berlin.

/** The form records its errors in `errors` here. */
const mountForm = (opts: QuickFormOptions = {}) => mountQuickForm({ recordErrors: true, ...opts });

/** The first date, the rule and the end of the repeat `task` was saved with; null when it does not repeat. */
function savedRepeat(task: Task | undefined) {
	const repeat = task?.repeat ?? null;
	if (repeat === null) return null;
	const { rule, end } = requireRepeat(repeat);
	return { start: dateSpecWallDate(repeat.start), rule, end };
}

const chips = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".cp-qa-chip")];
/** A short list of the panel of a chip that needs a choice. */
const panelField = (root: ParentNode, name: string) => choiceField(q(root, ".cp-qa-panel"), name);
const chipMain = (chip: HTMLElement) => chip.querySelector<HTMLButtonElement>(".cp-qa-chip-main")!;

async function berlinApp(zone = "Europe/Berlin", iso?: string): Promise<CheckpointApp> {
	const sh = storeHarness();
	await sh.store.open();
	if (iso !== undefined) sh.clock.set(iso);
	const notes = new FakeNotes();
	return new CheckpointApp(
		sh.store,
		sh.clock,
		sequentialIds("q"),
		{ zone: () => zone, noteFolder: () => "Task notes", upcomingDays: () => 14, weekStart: () => "MO" as const, eveningTime: () => "20:00" },
		notes,
	);
}

describe("Quick Add chips", () => {
	it("highlights recognized spans in the input mirror and shows a chip", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Call mom tomorrow");
		const marks = [...m.root.querySelectorAll(".cp-qa-mirror mark.cp-qa-span")];
		expect(marks.map((e) => e.textContent)).toEqual(["tomorrow"]);
		expect(marks[0]!.classList.contains("cp-qa-span-applied")).toBe(true);
		expect(m.root.querySelector(".cp-qa-mirror")!.getAttribute("aria-hidden")).toBe("true");
		expect(chips(m.root)).toHaveLength(1);
		expect(chips(m.root)[0]!.textContent).toContain("Tomorrow");
	});

	it("the chip row is labeled and every chip is a button with an ARIA label", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Call mom tomorrow for 45m");
		const row = m.root.querySelector(".cp-qa-chips")!;
		expect(row.getAttribute("role")).toBe("list");
		// A list is a container: it is named with aria-labelledby, not aria-label (which Obsidian tooltips).
		expect(row.hasAttribute("aria-label")).toBe(false);
		expect(document.getElementById(row.getAttribute("aria-labelledby")!)!.textContent).toBe("Recognized items");
		expect(chips(m.root)).toHaveLength(2);
		for (const chip of chips(m.root)) {
			expect(chipMain(chip).tagName).toBe("BUTTON");
			expect(chipMain(chip).getAttribute("aria-label")).toMatch(/Press Delete to keep as text/);
			const remove = q(chip, ".cp-qa-chip-remove");
			expect(remove.getAttribute("aria-label")).toMatch(/Keep .* as text/);
			expect([remove.textContent, q(remove, ".cp-icon").dataset.icon]).toEqual(["", "x"]);
		}
		expect(chips(m.root).map((c) => q(c, ".cp-qa-chip-icon").dataset.icon)).toEqual(["calendar", "timer"]);
	});

	it("a recurrence phrase is a repeat chip, out of the title; the task repeats", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Water plants every monday");
		expect(chips(m.root)[0]!.textContent).toContain("Repeat: every Mon");
		expect(chips(m.root)[0]!.dataset.status).toBe("applied");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.title).toBe("Water plants");
		expect(savedRepeat(formTasks(m)[0])?.rule).toMatchObject({ freq: "weekly", weekdays: ["MO"] });
	});
});

describe("Dismiss to literal", () => {
	it("dismissing the date chip saves the full title and no schedule", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Call mom tomorrow");
		chips(m.root)[0]!.querySelector<HTMLButtonElement>(".cp-qa-chip-remove")!.click();
		await settle();
		expect(chips(m.root)).toHaveLength(0);
		await pressKey(titleInput(m.root), "Enter");
		const [task] = formTasks(m);
		expect(task!.title).toBe("Call mom tomorrow");
		expect(task!.scheduled).toBeNull();
	});

	it("a dismissed span is not recognized again while more text is typed after it", async () => {
		const m = await mountForm();
		const input = titleInput(m.root);
		await typeInto(input, "Call mom tomorrow");
		chips(m.root)[0]!.querySelector<HTMLButtonElement>(".cp-qa-chip-remove")!.click();
		await settle();
		await typeInto(input, "Call mom tomorrow ");
		await typeInto(input, "Call mom tomorrow please");
		expect(chips(m.root)).toHaveLength(0);
		await typeInto(input, "Call mom tomorrow please call");
		expect(chips(m.root)).toHaveLength(0);
	});

	it("Delete or Backspace on a focused chip dismisses it and moves focus to the input", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Call tomorrow for 45m");
		chipMain(chips(m.root)[0]!).focus();
		await pressKey(chipMain(chips(m.root)[0]!), "Backspace");
		expect(chips(m.root)).toHaveLength(1);
		chipMain(chips(m.root)[0]!).focus();
		await pressKey(chipMain(chips(m.root)[0]!), "Delete");
		expect(chips(m.root)).toHaveLength(0);
		expect(document.activeElement).toBe(titleInput(m.root));
	});
});

describe("Unresolved category", () => {
	it("Enter does not save; focus goes to the picker with Inbox selected; the second Enter saves into Inbox", async () => {
		const m = await mountForm();
		const before = m.app.categories.list().length;
		const input = titleInput(m.root);
		await typeInto(input, "Read @Hobbies");
		expect(chips(m.root)[0]!.getAttribute("data-status")).toBe("unresolved");
		await pressKey(input, "Enter");
		expect(formTasks(m)).toHaveLength(0);
		expect(m.closed.n).toBe(0);
		const field = panelField(m.root, "List");
		expect(document.activeElement).toBe(field);
		expect(labelledBy(field)).toBe("List Inbox");
		await pressKey(field, "Enter");
		expect(formTasks(m)).toHaveLength(1);
		expect(formTasks(m)[0]!.title).toBe("Read");
		expect(formTasks(m)[0]!.categoryId).toBe(INBOX_ID);
		expect(m.app.categories.list()).toHaveLength(before);
		expect(m.closed.n).toBe(1);
	});

	it("the picker shows list names only, never Lucide icon names as text", async () => {
		const m = await mountForm();
		await m.app.categories.create("Study", "book-open");
		const input = titleInput(m.root);
		await typeInto(input, "Read @Hobbies");
		await pressKey(input, "Enter");
		const labels = (await openChoice(panelField(m.root, "List"))).map(text);
		expect(labels).toContain("Study");
		expect(labels.some((l) => l?.includes("book-open"))).toBe(false);
	});

	it("with a manual category, the picker preselects it and Enter, Enter saves into it", async () => {
		const m = await mountForm();
		const study = await m.app.categories.create("Study");
		await settle();
		await choose(choiceField(q(m.root, ".cp-quick-add-fields"), "List"), "Study");
		await typeInto(titleInput(m.root), "x @Hobbies");
		await pressKey(titleInput(m.root), "Enter");
		const field = panelField(m.root, "List");
		expect(labelledBy(field)).toBe("List Study");
		await pressKey(field, "Enter");
		expect(formTasks(m)[0]!.categoryId).toBe(study.id);
	});

	it("a list picked by hand and then deleted gives way to Inbox in the picker, and Apply saves there", async () => {
		const m = await mountForm();
		const study = await m.app.categories.create("Study");
		await settle();
		await choose(choiceField(q(m.root, ".cp-quick-add-fields"), "List"), "Study");
		await m.app.categories.delete(study.id);
		await settle();
		await typeInto(titleInput(m.root), "x @Hobbies");
		await pressKey(titleInput(m.root), "Enter");
		expect(labelledBy(panelField(m.root, "List"))).toBe("List Inbox");
		await click(q(m.root, ".cp-qa-panel .cp-qa-apply"));
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]).toMatchObject({ title: "x", categoryId: INBOX_ID });
	});

	it("a subtask with an unknown category is not blocked; the text stays in the title", async () => {
		const m = await mountForm();
		const study = await m.app.categories.create("Study");
		const parent = (await m.app.tasks.create({ title: "Parent", categoryId: study.id })).task;
		m.unmount();
		const m2 = await mountForm({ app: m.app, preset: { parentId: parent.id } });
		await typeInto(titleInput(m2.root), "sub @Typo");
		expect(chips(m2.root)[0]!.textContent).toContain("A subtask stays in its parent's list");
		await pressKey(titleInput(m2.root), "Enter");
		expect(m2.root.querySelector(".cp-qa-panel")).toBeNull();
		const child = formTasks(m2).find((t) => t.parentId === parent.id)!;
		expect(child.title).toBe("sub @Typo");
		expect(child.categoryId).toBe(study.id);
	});

	it("picking an existing category from the picker applies it", async () => {
		const m = await mountForm();
		const study = await m.app.categories.create("Study");
		await typeInto(titleInput(m.root), "Read @Hobbies");
		await pressKey(titleInput(m.root), "Enter");
		await choose(panelField(m.root, "List"), "Study");
		await pressKey(panelField(m.root, "List"), "Enter");
		expect(formTasks(m)[0]!.categoryId).toBe(study.id);
		expect(formTasks(m)[0]!.title).toBe("Read");
	});

	it("a known category resolves without a prompt (matching ignores case and spaces)", async () => {
		const m = await mountForm();
		const c = await m.app.categories.create("Deep Work");
		await typeInto(titleInput(m.root), "Plan @deepwork");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.categoryId).toBe(c.id);
	});
});

describe("List and section", () => {
	async function workWithSections() {
		const qm = await quickModel();
		const work = await qm.h.app.categories.create("Work");
		const admin = await qm.h.app.sections.create(work.id, "Admin");
		const planning = await qm.h.app.sections.create(work.id, "Planning");
		return { ...qm, work, admin, planning };
	}

	it("#69: `@Work/Admin` saves the task into the Admin section of Work", async () => {
		const { h, m, work, admin } = await workWithSections();
		m.setInput("Report @Work/Admin");
		expect(m.result.chips[0]).toMatchObject({ kind: "category", status: "applied", categoryId: work.id, sectionId: admin.id });
		expect(await m.submit()).toBe("saved");
		expect([...h.app.store.state.tasks.values()][0]).toMatchObject({ title: "Report", categoryId: work.id, sectionId: admin.id });
	});

	it("#69: a typed section beats the view's preset section", async () => {
		const qm = await workWithSections();
		const { m } = await quickModel({ h: qm.h, preset: { categoryId: qm.work.id, sectionId: qm.planning.id } });
		m.setInput("Report @Work/Admin");
		expect(await m.submit()).toBe("saved");
		expect([...qm.h.app.store.state.tasks.values()][0]).toMatchObject({ categoryId: qm.work.id, sectionId: qm.admin.id });
	});

	it.each([
		{ typed: "Report @Work/Admin", label: "List: Work / Admin" },
		{ typed: "Report @Work/Nope", label: "Unknown section: Work/Nope" },
	])("#69: the chip of $typed names the list and its section, or the unknown section", async ({ typed, label }) => {
		const { h, m } = await workWithSections();
		const env = { zone: "Europe/Berlin", today: "2026-10-01", categories: h.app.categories.list(), sections: h.app.store.state.sections, tags: h.app.store.state.tags };
		m.setInput(typed);
		expect(chipLabel(m.result.chips[0]!, env)).toBe(label);
	});

	it("#69: an unknown section blocks saving and says why", async () => {
		const { h, m } = await workWithSections();
		m.setInput("Report @Work/Nope");
		expect(await m.submit()).toBe("invalid");
		expect(m.message).toBe("No section named Nope in Work");
		expect(h.app.store.state.tasks.size).toBe(0);
	});
});

describe("Manual precedence", () => {
	it("a manual date stays; typing 'friday' shows 'Replace date?'; accepting replaces it", async () => {
		const m = await mountForm();
		const date = m.root.querySelector<HTMLInputElement>('.cp-quick-add-fields input[type="date"]')!;
		date.value = "2026-10-20";
		date.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		await typeInto(titleInput(m.root), "Meet friday");
		const chip = chips(m.root)[0]!;
		expect(chip.getAttribute("data-status")).toBe("suggestion");
		expect(chip.textContent).toContain("Replace date?");
		expect(date.value).toBe("2026-10-20");
		chipMain(chip).click();
		await settle();
		expect(chips(m.root)[0]!.getAttribute("data-status")).toBe("applied");
		expect(date.value).toBe("2026-10-02");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.title).toBe("Meet");
		expect(formTasks(m)[0]!.scheduled).toEqual({ kind: "date", date: "2026-10-02" });
	});

	it("without accepting, the manual date is saved and 'friday' stays in the title", async () => {
		const m = await mountForm();
		const date = m.root.querySelector<HTMLInputElement>('.cp-quick-add-fields input[type="date"]')!;
		date.value = "2026-10-20";
		date.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		await typeInto(titleInput(m.root), "Meet friday");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.title).toBe("Meet friday");
		expect(formTasks(m)[0]!.scheduled).toEqual({ kind: "date", date: "2026-10-20" });
	});

	it("a parsed date fills the date field when nothing is manual, and the preset date is only a default", async () => {
		const m = await mountForm({ preset: { date: "2026-10-05" } });
		const date = m.root.querySelector<HTMLInputElement>('.cp-quick-add-fields input[type="date"]')!;
		expect(date.value).toBe("2026-10-05");
		await typeInto(titleInput(m.root), "Meet tomorrow");
		expect(date.value).toBe("2026-10-02");
		await typeInto(titleInput(m.root), "Meet");
		expect(date.value).toBe("2026-10-05");
	});

	it("subtask: the category is fixed, so '@Study' never replaces it", async () => {
		const m = await mountForm();
		const study = await m.app.categories.create("Study");
		const parent = (await m.app.tasks.create({ title: "Parent", categoryId: study.id })).task;
		const other = await m.app.categories.create("Other");
		m.unmount();
		const m2 = await mountForm({ app: m.app, preset: { parentId: parent.id } });
		await typeInto(titleInput(m2.root), "Child @Other");
		const chip = chips(m2.root)[0]!;
		expect(chip.getAttribute("data-status")).toBe("suggestion");
		expect(chip.textContent).not.toContain("Replace list?");
		expect(chip.textContent).toContain("subtask");
		await pressKey(titleInput(m2.root), "Enter");
		const child = formTasks(m2).find((t) => t.parentId === parent.id)!;
		expect(child.categoryId).toBe(study.id);
		expect(child.categoryId).not.toBe(other.id);
	});
});

describe("Notes", () => {
	const resolve = (t: string) => (t === "Plan" ? ["A/Plan.md", "B/Plan.md"] : t === "Solo" ? ["Notes/Solo.md"] : []);

	it("two matches show '2 matches'; saving without choosing links no note and keeps the text", async () => {
		const m = await mountForm({ resolveNote: resolve });
		await typeInto(titleInput(m.root), "Draft [[Plan]]");
		const chip = chips(m.root)[0]!;
		expect(chip.getAttribute("data-status")).toBe("collision");
		expect(chip.textContent).toContain("2 matches");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)).toHaveLength(1);
		expect(formTasks(m)[0]!.descriptionNote).toBeNull();
		expect(formTasks(m)[0]!.title).toBe("Draft [[Plan]]");
	});

	it("choosing a candidate links that path and removes the text from the title", async () => {
		const m = await mountForm({ resolveNote: resolve });
		await typeInto(titleInput(m.root), "Draft [[Plan]]");
		chipMain(chips(m.root)[0]!).click();
		await settle();
		const field = panelField(m.root, "Note");
		const options = await openChoice(field);
		expect(options.map(text)).toEqual(["A/Plan.md", "B/Plan.md"]);
		expect(options.map((o) => o.querySelector<HTMLElement>("[title]")?.title)).toEqual(["A/Plan.md", "B/Plan.md"]);
		await choose(field, "B/Plan.md");
		// The closed field names its value by the element that shows it.
		expect(document.getElementById(field.getAttribute("aria-labelledby")!.split(" ")[1]!)!.title).toBe("B/Plan.md");
		m.root.querySelector<HTMLButtonElement>(".cp-qa-panel .cp-qa-apply")!.click();
		await settle();
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.descriptionNote?.path).toBe("B/Plan.md");
		expect(formTasks(m)[0]!.title).toBe("Draft");
	});

	it("#336: going back to the title right after a pick keeps the focus there, and Enter saves with the note linked", async () => {
		const m = await mountForm({ resolveNote: resolve });
		await typeInto(titleInput(m.root), "Draft [[Plan]]");
		await click(chipMain(chips(m.root)[0]!));
		q<HTMLButtonElement>(m.root, ".cp-qa-panel .cp-qa-apply").click();
		// The pick is drawn, and no frame has passed yet.
		await Promise.resolve();
		expect(m.root.querySelector(".cp-qa-panel")).toBeNull();
		expect(document.activeElement).toBe(chipMain(chips(m.root)[0]!));
		titleInput(m.root).focus();
		await settle();
		expect(document.activeElement).toBe(titleInput(m.root));
		await pressKey(document.activeElement!, "Enter");
		expect(formTasks(m)).toHaveLength(1);
		expect(formTasks(m)[0]).toMatchObject({ title: "Draft", descriptionNote: { path: "A/Plan.md" } });
	});

	it("a unique match links the note directly; a missing note stays in the title with a notice", async () => {
		const m = await mountForm({ resolveNote: resolve });
		await typeInto(titleInput(m.root), "See [[Solo]] and [[Ghost]]");
		expect(chips(m.root).map((c) => c.getAttribute("data-status"))).toEqual(["applied", "missing"]);
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.descriptionNote?.path).toBe("Notes/Solo.md");
		expect(formTasks(m)[0]!.title).toBe("See and [[Ghost]]");
	});
});

describe("Tags", () => {
	it("'#newtag' shows 'New tag: newtag'; saving creates the tag and one task", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Read #newtag");
		expect(chips(m.root)[0]!.textContent).toContain("New tag: newtag");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)).toHaveLength(1);
		expect(formTasks(m)[0]!.tagKeys).toEqual(["newtag"]);
		expect(formTasks(m)[0]!.title).toBe("Read");
		expect(m.app.tags.list().map((t) => t.key)).toEqual(["newtag"]);
	});

	it("a new tag keeps its typed name; the chip shows it; keys stay lowercase", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Do thing #NewTag #Other/Sub");
		expect(chips(m.root)[0]!.textContent).toContain("New tag: NewTag");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.tagKeys).toEqual(["newtag", "other/sub"]);
		const tags = m.app.tags.list();
		// The new child's parent is made with it.
		expect(tags.map((t) => t.displayName).sort()).toEqual(["NewTag", "Other", "Other/Sub"]);
		expect(tags.map((t) => t.key).sort()).toEqual(["newtag", "other", "other/sub"]);
	});

	it("dismissing the chip keeps '#newtag' in the title and creates no tag", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Read #newtag");
		chips(m.root)[0]!.querySelector<HTMLButtonElement>(".cp-qa-chip-remove")!.click();
		await settle();
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.title).toBe("Read #newtag");
		expect(formTasks(m)[0]!.tagKeys).toEqual([]);
		expect(m.app.tags.list()).toHaveLength(0);
	});

	it("'#LEARNING' resolves the existing 'Learning' tag instead of creating one", async () => {
		const m = await mountForm();
		await m.app.tags.create("Learning");
		await typeInto(titleInput(m.root), "Study #LEARNING");
		expect(chips(m.root)[0]!.textContent).toContain("#Learning");
		expect(chips(m.root)[0]!.textContent).not.toContain("New tag");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.tagKeys).toEqual(["learning"]);
		expect(m.app.tags.list()).toHaveLength(1);
	});

	it("manual tags, preset tags and parsed tags are combined once", async () => {
		const app = (await appHarness()).app;
		await app.tags.create("work");
		await app.tags.create("home");
		const m = await mountForm({ app, preset: { tagKeys: ["work"] } });
		await typeInto(titleInput(m.root), "Mop #home #work");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.tagKeys.slice().sort()).toEqual(["home", "work"]);
	});
});

describe("Choices and suggestions", () => {
	it("a meridiem-less hour is a choice; picking 17:00 applies it", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Call at 5");
		const chip = chips(m.root)[0]!;
		expect(chip.getAttribute("data-status")).toBe("choice");
		chipMain(chip).click();
		await settle();
		const field = panelField(m.root, "Value");
		const labels = (await openChoice(field)).map(text);
		const later = labels.find((label) => label.includes("17:00"))!;
		await choose(field, later);
		expect(chips(m.root)[0]!.getAttribute("data-status")).toBe("choice");
		await pressKey(field, "Enter");
		expect(chips(m.root)[0]!.getAttribute("data-status")).toBe("applied");
		await pressKey(titleInput(m.root), "Enter");
		const task = formTasks(m)[0]!;
		expect(task.title).toBe("Call");
		expect(task.scheduled).toMatchObject({ kind: "datetime", local: "2026-10-01T17:00" });
	});

	it("a low-confidence word is a suggestion and is not applied until accepted", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Fix next month");
		expect(chips(m.root)[0]!.getAttribute("data-status")).toBe("suggestion");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.title).toBe("Fix next month");
		expect(formTasks(m)[0]!.scheduled).toBeNull();
	});
});

describe("Save", () => {
	it("a title that is only recognized text is kept in full with one warning", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "tomorrow");
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)[0]!.title).toBe("tomorrow");
		expect(m.warnings[0]).toEqual(["Title was empty after removing recognized items; kept the full text"]);
	});

	// The spring-forward gap in New York: 2:30am and the leading-zero 02:30 apply as 03:30 with a warning.
	it.each(["Standup 2026-03-08 2:30am", "Standup 2026-03-08 02:30"])("'%s' warns on the chip, and a warning reported again by create shows once in the Added notice", async (input) => {
		const app = await berlinApp("America/New_York", "2026-03-01T15:00:00.000Z");
		const m = await mountForm({ app });
		await typeInto(titleInput(m.root), input);
		const chip = chips(m.root)[0]!;
		expect(chip.getAttribute("data-status")).toBe("applied");
		expect(chip.textContent).toContain("Adjusted for daylight saving");
		const original = app.tasks.create.bind(app.tasks);
		app.tasks.create = async (input) => {
			const r = await original(input);
			return { ...r, warnings: ["dst-gap", "dst-gap"] };
		};
		await pressKey(titleInput(m.root), "Enter");
		expect(m.saved).toHaveLength(1);
		expect(m.warnings[0]).toEqual(["Adjusted for daylight saving"]);
		expect(formTasks(m)[0]!.scheduled).toMatchObject({ kind: "datetime", local: "2026-03-08T03:30", tz: "America/New_York" });
	});

	it("parsed duration, deadline and flags reach the task", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Write report for 1h30m by friday");
		await pressKey(titleInput(m.root), "Enter");
		const t = formTasks(m)[0]!;
		expect(t.title).toBe("Write report");
		expect(t.plannedDurationMin).toBe(90);
		expect(t.deadline).toEqual({ kind: "date", date: "2026-10-02" });
	});

	it("an error shows once and nothing is retried", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "x".repeat(10));
		const original = m.app.tasks.create.bind(m.app.tasks);
		let calls = 0;
		m.app.tasks.create = () => {
			calls++;
			return Promise.reject(new Error("boom"));
		};
		await pressKey(titleInput(m.root), "Enter");
		expect(calls).toBe(1);
		expect(m.errors).toHaveLength(1);
		expect(m.closed.n).toBe(0);
		m.app.tasks.create = original;
	});

	it("keep open: saving resets the input, decisions and manual fields", async () => {
		const m = await mountForm({ keepOpen: true });
		const date = m.root.querySelector<HTMLInputElement>('.cp-quick-add-fields input[type="date"]')!;
		date.value = "2026-10-20";
		date.dispatchEvent(new Event("input", { bubbles: true }));
		await typeInto(titleInput(m.root), "Call mom tomorrow");
		chips(m.root)[0]!.querySelector<HTMLButtonElement>(".cp-qa-chip-remove")!.click();
		await settle();
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)).toHaveLength(1);
		expect(m.closed.n).toBe(0);
		expect(titleInput(m.root).value).toBe("");
		expect(date.value).toBe("");
		await typeInto(titleInput(m.root), "Call mom tomorrow");
		expect(chips(m.root)).toHaveLength(1);
		expect(chips(m.root)[0]!.getAttribute("data-status")).toBe("applied");
	});

	it("#130: text typed while a task saves is kept for the next task; the field clears only when it still holds the saved text", async () => {
		for (const keepOpen of [true, false]) {
			const { h, m, saved, warnings, closed } = await quickModel({ keepOpen });
			const create = h.app.tasks.create.bind(h.app.tasks);
			let release!: () => void;
			const gate = new Promise<void>((r) => (release = r));
			h.app.tasks.create = async (input) => {
				await gate;
				return create(input);
			};
			m.setDate("2026-10-20");
			m.setInput("Task one");
			const first = m.submit();
			m.setInput("tomorrow");
			release();
			expect(await first).toBe("saved");
			// The notice describes the task that was saved, not the text typed since.
			expect(saved).toEqual(["Task one"]);
			expect(warnings).toEqual([[]]);
			expect(closed.n).toBe(0);
			expect(m.input).toBe("tomorrow");
			// The date picked for the saved task does not carry over.
			expect(m.dateInputs().date).toBe("2026-10-02");
			h.app.tasks.create = create;
			m.setInput("Task two tomorrow");
			expect(await m.submit()).toBe("saved");
			expect([...h.app.store.state.tasks.values()].map((t) => [t.title, t.scheduled])).toEqual([
				["Task one", { kind: "date", date: "2026-10-20" }],
				["Task two", { kind: "date", date: "2026-10-02" }],
			]);
			expect(m.input).toBe(keepOpen ? "" : "Task two tomorrow");
			expect(closed.n).toBe(keepOpen ? 0 : 1);
		}
	});
});

describe("Keyboard", () => {
	it("the first chip is the Tab stop after the input; arrows move between chips", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Call tomorrow for 45m");
		const mains = chips(m.root).map(chipMain);
		expect(mains).toHaveLength(2);
		expect(mains.map((b) => b.tabIndex)).toEqual([0, -1]);
		mains[0]!.focus();
		await pressKey(mains[0]!, "ArrowRight");
		expect(document.activeElement).toBe(chipMain(chips(m.root)[1]!));
		await pressKey(document.activeElement as HTMLElement, "ArrowLeft");
		expect(document.activeElement).toBe(chipMain(chips(m.root)[0]!));
		await pressKey(document.activeElement as HTMLElement, "ArrowLeft");
		expect(document.activeElement).toBe(chipMain(chips(m.root)[0]!));
	});

	it("Enter in the input saves exactly once, even when pressed twice quickly", async () => {
		const m = await mountForm({ keepOpen: true });
		await typeInto(titleInput(m.root), "Buy milk");
		const input = titleInput(m.root);
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		await settle();
		expect(formTasks(m)).toHaveLength(1);
	});

	it("Enter is ignored while the suggester is open", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Buy milk");
		m.suggest.open = true;
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)).toHaveLength(0);
		m.suggest.open = false;
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)).toHaveLength(1);
	});

	it("Enter is ignored when the suggester just closed in the same key press", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Read @Study");
		m.suggest.onBind!({ span: { start: 5, end: 11 }, text: "@Study", kind: "category", categoryId: INBOX_ID });
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)).toHaveLength(0);
	});

	it("Enter inside the title with a composition in progress does not save", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Buy milk");
		await pressKey(titleInput(m.root), "Enter", { isComposing: true });
		expect(formTasks(m)).toHaveLength(0);
	});

	it("#4: Enter held since a pick gave the focus back to the title does not save the task", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Buy milk");
		expect((await pressKey(titleInput(m.root), "Enter", { repeat: true })).defaultPrevented).toBe(true);
		expect(formTasks(m)).toHaveLength(0);
		await pressKey(titleInput(m.root), "Enter");
		expect(formTasks(m)).toHaveLength(1);
	});

	it("Escape in a chip picker closes the picker and leaves the form open", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Read @Hobbies");
		await pressKey(titleInput(m.root), "Enter");
		const evt = await pressKey(panelField(m.root, "List"), "Escape");
		expect(m.root.querySelector(".cp-qa-panel")).toBeNull();
		expect(evt.defaultPrevented).toBe(true);
		expect(formTasks(m)).toHaveLength(0);
	});
});

describe("The short lists of the Quick Add window", () => {
	const fieldsOf = (root: HTMLElement) => q(root, ".cp-quick-add-fields");

	it.each<[place: string, open: (m: { root: HTMLElement }) => Promise<HTMLButtonElement>]>([
		["List in All fields", async (m) => choiceField(fieldsOf(m.root), "List")],
		[
			"a chip's panel",
			async (m) => {
				await typeInto(titleInput(m.root), "Read @Hobbies");
				await pressKey(titleInput(m.root), "Enter");
				return panelField(m.root, "List");
			},
		],
		[
			"the repeat picker",
			async (m) => {
				await click(q(m.root, ".cp-repeat-button"));
				await click(q(m.root, '[data-option="custom"]'));
				await click(q(m.root, '.cp-segmented [data-option="monthly"]'));
				return choiceField(fieldsOf(m.root), "Weekday");
			},
		],
		[
			"the note field of All fields",
			async (m) => q<HTMLButtonElement>(m.root, ".cp-quick-add-note .cp-field-action"),
		],
		[
			"the note row of the more menu",
			async (m) => {
				await click(q(m.root, '.cp-qa-tool[data-tool="more"]'));
				return q<HTMLButtonElement>(m.root, '.cp-pop-row[data-row="note"]');
			},
		],
	])("Escape closes only the card of %s, and gives its field the focus back", async (_place, open) => {
		const m = await mountForm({ notePaths: () => ["Budget.md"] });
		const field = await open(m);
		await click(field);
		expect(m.root.querySelector(".cp-line-pop")).not.toBeNull();

		expect(m.closeOverlay()).toBe(true);
		await settle();

		expect(field.parentElement!.querySelector('[role="dialog"]')).toBeNull();
		expect(field.isConnected).toBe(true);
		expect(document.activeElement).toBe(field);
	});

	it("Enter on an option of the open card of a chip's panel does not apply the panel", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Read @Hobbies");
		await pressKey(titleInput(m.root), "Enter");
		await openChoice(panelField(m.root, "List"));

		await pressFocused("Enter");

		expect(m.root.querySelector(".cp-qa-panel")).not.toBeNull();
		expect(formTasks(m)).toHaveLength(0);
	});

	it("List shows each list with its icon, and is disabled for a subtask", async () => {
		const m = await mountForm();
		const study = await m.app.categories.create("Study", "book-open");
		const parent = (await m.app.tasks.create({ title: "Parent", categoryId: study.id })).task;
		await settle();
		const options = await openChoice(choiceField(fieldsOf(m.root), "List"));
		expect(options.find((o) => text(o) === "Study")!.querySelector('[data-icon="book-open"]')).not.toBeNull();
		m.unmount();

		const sub = await mountForm({ app: m.app, preset: { parentId: parent.id } });
		const field = choiceField(fieldsOf(sub.root), "List");
		expect(labelledBy(field)).toBe("List Study");
		expect(field.disabled).toBe(true);
	});
});

describe("Focus moves of Quick Add", () => {
	it.each([
		["the more menu", async (_root: HTMLElement) => undefined, '[data-tool="more"]'],
		["a submenu of the more menu", async (root: HTMLElement) => click(q(root, '[data-tool="more"]')), ".cp-more-pop .cp-pop-row"],
		["the Time field", async (root: HTMLElement) => click(dateTool(root)), '.cp-pop-row[data-row="time"]'],
		["the Deadline field", async (root: HTMLElement) => click(dateTool(root)), '.cp-pop-row[data-row="deadline"]'],
	])("#336: opening %s moves the focus at once, so going back to the title right after it keeps the focus there", async (_name, before, opener) => {
		const m = await mountForm();
		await before(m.root);
		q(m.root, opener).click();
		// Drawn, and no frame has passed yet.
		await Promise.resolve();
		expect(q(m.root, ".cp-pop").contains(document.activeElement)).toBe(true);
		titleInput(m.root).focus();
		await settle();
		expect(document.activeElement).toBe(titleInput(m.root));
	});

	const openRepeat = async (root: HTMLElement) => {
		await click(dateTool(root));
		await click(q(root, '.cp-pop-row[data-row="repeat"]'));
	};
	const openCustom = async (root: HTMLElement) => {
		await openRepeat(root);
		await click(q(root, '.cp-date-pop [data-option="custom"]'));
	};
	const endOption = (root: HTMLElement) => qa(root, ".cp-repeat-custom button").find((b) => b.textContent === "Ends on")!;
	it.each<[string, (root: HTMLElement) => Promise<unknown>, (root: HTMLElement) => HTMLElement, string]>([
		["the date popover opens", async () => undefined, dateTool, '.cp-cal-day[data-date="2026-10-01"]'],
		["the repeat presets open", async (root) => click(dateTool(root)), (root) => q(root, '.cp-pop-row[data-row="repeat"]'), '[data-option="never"]'],
		["the custom repeat opens", openRepeat, (root) => q(root, '.cp-date-pop [data-option="custom"]'), '.cp-repeat-custom input[aria-label="Interval"]'],
		["the presets come back from the custom repeat", openCustom, (root) => q(root, ".cp-repeat-back"), '[data-option="custom"]'],
		["the month of a repeat's end opens", openCustom, endOption, '.is-end .cp-cal-day[tabindex="0"]'],
		[
			"the custom repeat comes back from the month of its end",
			async (root) => {
				await openCustom(root);
				await click(endOption(root));
			},
			(root) => q(root, ".cp-repeat-back"),
			".cp-repeat-end",
		],
		[
			"the Repeat field closes",
			async (root) => click(q(root, ".cp-repeat-button")),
			(root) => q(root, '.cp-repeat-field [data-option="daily"]'),
			".cp-repeat-button",
		],
	])("#336: when %s the focus moves at once, so going back to the title right after it keeps the focus there", async (_name, before, action, takes) => {
		const m = await mountForm();
		await before(m.root);
		action(m.root).click();
		await drawn();
		expect(document.activeElement).toBe(q(m.root, takes));
		titleInput(m.root).focus();
		await settle();
		expect(document.activeElement).toBe(titleInput(m.root));
	});

	it("#336: a save that keeps the form open does not focus the title again when it has the focus", async () => {
		// Focusing makes the browser lay out what the save just redrew.
		const m = await mountForm({ keepOpen: true });
		await typeInto(titleInput(m.root), "Call the bank");
		titleInput(m.root).focus();
		const focus = vi.spyOn(titleInput(m.root), "focus");
		await pressKey(titleInput(m.root), "Enter");
		expect(m.saved).toEqual(["Call the bank"]);
		expect(focus).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(titleInput(m.root));
	});

	describe("after the note picker", () => {
		const MORE = '.cp-qa-tool[data-tool="more"]';
		const ROW = '.cp-pop-row[data-row="note"]';
		const LINK = ".cp-quick-add-note .cp-field-action";
		const NOTE = '.cp-qa-manual[data-kind="note"]';
		/** The form with its note picker open, from the more menu or from the button of All fields. */
		async function openPicker(from: "menu" | "field") {
			const m = await mountForm({ notePaths: () => ["Budget.md"] });
			if (from === "menu") await click(q(m.root, MORE));
			const opener = q(m.root, from === "menu" ? ROW : LINK);
			opener.focus();
			await click(opener);
			expect(document.activeElement).toBe(pickerField(m.root));
			return m;
		}

		it.each([
			["a pick from the more menu, which closes", "menu", "pick", MORE],
			["a cancel from the more menu, which stays open", "menu", "cancel", ROW],
			["a pick from All fields, whose button is gone", "field", "pick", MORE],
			["a cancel from All fields, back on its button", "field", "cancel", LINK],
		] as const)("#4: the focus is not lost after %s", async (_name, from, end, focus) => {
			const m = await openPicker(from);
			if (end === "pick") await click(pickerRow(m.root, "Budget.md"));
			else await pressFocused("Escape");
			await settle();
			expect(m.root.querySelector(".cp-picker-pop")).toBeNull();
			expect(m.root.querySelector(NOTE) !== null).toBe(end === "pick");
			expect(document.activeElement).toBe(q(m.root, focus));
		});

		it.each([
			["the button that takes its place", "", LINK],
			["the title, when the note typed there takes its place", "Read [[Plan]]", ".cp-quick-add-title"],
		])("#351: removing the note link moves the focus to %s", async (_name, typed, focus) => {
			const m = await mountForm({ notePaths: () => ["Budget.md"], resolveNote: () => ["Plan.md"] });
			await typeInto(titleInput(m.root), typed);
			await click(q(m.root, MORE));
			await click(q(m.root, ROW));
			await click(pickerRow(m.root, "Budget.md"));
			const remove = q<HTMLButtonElement>(m.root, '[aria-label="Remove note link"]');
			remove.focus();
			await click(remove);
			expect(document.activeElement).toBe(q(m.root, focus));
		});

		it("#4: the focus moved elsewhere closes the picker without a pick, and stays there", async () => {
			const m = await openPicker("menu");
			titleInput(m.root).focus();
			await settle();
			expect([m.root.querySelector(".cp-picker-pop"), m.root.querySelector(NOTE)]).toEqual([null, null]);
			expect(document.activeElement).toBe(titleInput(m.root));
		});
	});
});

describe("Suggester binding", () => {
	it("a bound multi-word category applies after the input event, without being dropped", async () => {
		const m = await mountForm();
		const c = await m.app.categories.create("Deep work");
		const input = titleInput(m.root);
		await typeInto(input, "Plan @Deep");
		// What QuickAddSuggest does: replace the token, dispatch input, then report the binding.
		input.value = "Plan @Deep work";
		input.dispatchEvent(new Event("input", { bubbles: true }));
		m.suggest.onBind!({ span: { start: 5, end: 15 }, text: "@Deep work", kind: "category", categoryId: c.id });
		await settle();
		expect(chips(m.root)[0]!.getAttribute("data-status")).toBe("applied");
		await pressKey(input, "Enter");
		expect(formTasks(m)[0]!.categoryId).toBe(c.id);
		expect(formTasks(m)[0]!.title).toBe("Plan");
	});

	it("attaches the suggester to the input and disposes it on unmount", async () => {
		const m = await mountForm();
		expect(m.suggest.input).toBe(titleInput(m.root));
		m.unmount();
		expect(m.suggest.disposed).toBe(1);
	});
});

describe("Inline add bar", () => {
	it("'Buy milk tomorrow' in the Inbox view saves 'Buy milk' scheduled for tomorrow", async () => {
		const { h, root } = await mountApp();
		root.querySelector<HTMLElement>(".cp-sidebar")!;
		const inbox = [...root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((e) => e.textContent?.includes("Inbox"))!;
		inbox.click();
		await settle();
		const input = root.querySelector<HTMLInputElement>('.cp-add-bar input[aria-label="Add task"]')!;
		await typeInto(input, "Buy milk tomorrow");
		expect(root.querySelectorAll(".cp-add-bar .cp-qa-chip")).toHaveLength(1);
		await pressKey(input, "Enter");
		const [task] = [...h.app.store.state.tasks.values()];
		expect(task!.title).toBe("Buy milk");
		expect(task!.scheduled).toEqual({ kind: "date", date: "2026-10-02" });
		expect(task!.categoryId).toBe(INBOX_ID);
		expect(input.value).toBe("");
	});

	it("the view's preset is a default, a parsed value wins, and an unresolved category blocks Enter", async () => {
		const { h, root } = await mountApp();
		const input = root.querySelector<HTMLInputElement>('.cp-add-bar input[aria-label="Add task"]')!;
		// Default view is Today: the preset date is today.
		await typeInto(input, "Plain");
		await pressKey(input, "Enter");
		expect([...h.app.store.state.tasks.values()][0]!.scheduled).toEqual({ kind: "date", date: "2026-10-01" });
		await typeInto(input, "Later @Nowhere");
		await pressKey(input, "Enter");
		expect(h.app.store.state.tasks.size).toBe(1);
		const field = panelField(q(root, ".cp-add-bar"), "List");
		expect(document.activeElement).toBe(field);
		await pressKey(field, "Enter");
		expect(h.app.store.state.tasks.size).toBe(2);
	});
});

// Priority in the Quick Add model: the typed token, the manual setter (the "more menu"), and
// the manual-value rule: a manual value turns a typed token into a suggestion, accepting replaces it.

describe("Whether the add bar holds a draft", () => {
	const DAILY = { rule: plainRule("daily"), end: NEVER_END };
	const PRESET = { date: "2026-10-05", tagKeys: ["home", "work"], urgent: true };
	it.each<[what: string, preset: QuickAddPreset, change: (m: QuickAddModel) => void, isDraft: boolean]>([
		["nothing done", {}, () => undefined, false],
		["nothing done, with a preset", PRESET, () => undefined, false],
		["text", {}, (m) => m.setInput("Pay rent"), true],
		["text taken out again", {}, (m) => (m.setInput("Pay rent !1"), m.setInput("")), false],
		["a date", {}, (m) => m.setDate("2026-10-09"), true],
		["a date taken out again", {}, (m) => (m.setDate("2026-10-09"), m.setDate("")), false],
		["another date than the preset's", PRESET, (m) => m.setDate("2026-10-09"), true],
		["the preset's own date", PRESET, (m) => m.setDate("2026-10-05"), false],
		["the preset's date cleared", PRESET, (m) => m.setDate(""), true],
		["a time on the preset's date", PRESET, (m) => m.setTime("18:00"), true],
		["a deadline", {}, (m) => m.setDeadline("2026-10-09"), true],
		["a duration", {}, (m) => m.setDuration("45"), true],
		["a repeat", {}, (m) => m.setRepeat(DAILY), true],
		["a repeat set back to never", {}, (m) => (m.setRepeat(DAILY), m.setRepeat(null)), false],
		["never picked over a typed repeat that is gone", {}, (m) => (m.setInput("Pay rent every day"), m.setRepeat(null), m.setInput("")), false],
		["a priority", {}, (m) => m.setPriority(1), true],
		["a priority set back to none", {}, (m) => (m.setPriority(1), m.setPriority(0)), false],
		["another list", {}, (m) => m.setCategory(m.env.app.categories.list().at(-1)!.id), true],
		["the list it starts with", {}, (m) => m.setCategory(m.categoryValue()), false],
		["a note", {}, (m) => m.setNote("Budget.md"), true],
		["a note taken out again", {}, (m) => (m.setNote("Budget.md"), m.setNote(null)), false],
		["a tag", {}, (m) => m.setTags(["home"]), true],
		["the only tag taken out again", {}, (m) => (m.setTags(["home"]), m.setTags([])), false],
		["a tag of the preset taken out", PRESET, (m) => m.setTags(["work"]), true],
		["a tag of the preset taken out and picked again", PRESET, (m) => (m.setTags(["work"]), m.setTags(["work", "home"])), false],
		["a flag", {}, (m) => m.setFlag("important", true), true],
		["a flag taken out again", {}, (m) => (m.setFlag("important", true), m.setFlag("important", false)), false],
		["a flag of the preset taken out", PRESET, (m) => m.setFlag("urgent", false), true],
	])("#4: %s", async (_what, preset, change, isDraft) => {
		const h = await appHarness();
		await h.app.categories.create("Work");
		for (const tag of ["home", "work"]) await h.app.tags.create(tag);
		const { m } = await quickModel({ h, preset });
		change(m);
		expect(m.hasDraft).toBe(isDraft);
	});

	it("#4: the list of a subtask is its parent's, not a draft", async () => {
		const h = await appHarness();
		const { task } = await h.app.tasks.create({ title: "Move house" });
		const { m } = await quickModel({ h, preset: { parentId: task.id } });
		expect(m.hasDraft).toBe(false);
		m.setPriority(1);
		expect(m.hasDraft).toBe(true);
	});
});

describe("QuickAddModel priority", () => {
	it("saves the typed priority and removes the accepted span from the title", async () => {
		const { h, m, saved } = await quickModel();
		m.setInput("Pay rent !high");
		expect(await m.submit()).toBe("saved");
		expect(saved).toEqual(["Pay rent"]);
		const task = [...h.app.store.state.tasks.values()][0]!;
		expect(task).toMatchObject({ title: "Pay rent", priority: 1 });
	});

	it("a task without a token saves with priority 0", async () => {
		const { h, m } = await quickModel();
		m.setInput("Pay rent");
		await m.submit();
		expect([...h.app.store.state.tasks.values()][0]!.priority).toBe(0);
	});

	it("dismissing the chip keeps the text and saves no priority", async () => {
		const { h, m } = await quickModel();
		m.setInput("Pay rent !1");
		m.dismiss(m.result.chips[0]!);
		expect(m.priorityValue()).toBe(0);
		await m.submit();
		expect([...h.app.store.state.tasks.values()][0]).toMatchObject({ title: "Pay rent !1", priority: 0 });
	});

	it("the last typed token wins and the earlier one stays in the title", async () => {
		const { h, m } = await quickModel();
		m.setInput("Pay !1 rent !3");
		expect(m.priorityValue()).toBe(3);
		await m.submit();
		expect([...h.app.store.state.tasks.values()][0]).toMatchObject({ title: "Pay !1 rent", priority: 3 });
	});

	it("pattern: a manual priority wins over a typed token, which becomes a suggestion; accepting replaces the manual value", async () => {
		const { h, m } = await quickModel();
		m.setInput("Pay rent !1");
		m.setPriority(3);
		expect(m.priorityValue()).toBe(3);
		const chip = m.result.chips[0]!;
		expect(chip).toMatchObject({ kind: "priority", status: "suggestion", notice: "Replace priority?" });
		m.accept(chip);
		expect(m.priorityValue()).toBe(1);
		expect(m.result.chips[0]).toMatchObject({ status: "applied" });
		await m.submit();
		expect([...h.app.store.state.tasks.values()][0]).toMatchObject({ title: "Pay rent", priority: 1 });
	});

	it("a manual none overrides a typed token and is saved as none", async () => {
		const { h, m } = await quickModel();
		m.setInput("Pay rent !1");
		m.setPriority(0);
		expect(m.priorityValue()).toBe(0);
		await m.submit();
		expect([...h.app.store.state.tasks.values()][0]).toMatchObject({ priority: 0 });
	});

	it("reset after a save clears the manual priority", async () => {
		const { m } = await quickModel();
		m.setInput("A");
		m.setPriority(1);
		await m.submit();
		expect(m.priorityValue()).toBe(0);
		expect(m.manual.has("priority")).toBe(false);
	});

	it("rejects an invalid manual priority", async () => {
		const { m } = await quickModel();
		expect(() => m.setPriority(9 as never)).toThrow();
	});
});

describe("the week start setting in Quick Add", () => {
	it.each([
		["MO", "2026-10-11"],
		["SU", "2026-10-10"],
		["SA", "2026-10-09"],
	] as const)("#324: a week that starts on %s ends on %s, in the text and in the line of a repeat's end date", async (weekStart, date) => {
		const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
		(h.app as unknown as { settings: { weekStart: () => string } }).settings.weekStart = () => weekStart;
		m.setInput("Report end of week");
		expect(m.result.fields.deadline).toEqual({ kind: "date", date });
		expect(m.repeatEnv().readDate("last day of week")?.spec).toEqual({ kind: "date", date });
	});
});

describe("the Quick Add modal", () => {
	// The modal's Escape rules. Obsidian's own Escape handler runs before anything registered
	// on the modal scope and calls close(), so close() itself must close an open popover first
	// (found by e2e for chip pickers). `obsidian` is the stub from tests/app/obsidian-stub.ts.

	const superClose = vi.fn();
	beforeAll(() => {
		(Modal as unknown as { prototype: { close: () => void } }).prototype.close = superClose;
	});
	afterEach(() => {
		superClose.mockClear();
		document.body.replaceChildren();
	});

	async function openModal(accent: "theme" | "purple" = "theme", eveningTime = DEFAULT_SETTINGS.eveningTime) {
		const h = await appHarness();
		const plugin = { app: {}, settings: { ...DEFAULT_SETTINGS, accent, eveningTime } };
		const modal = new QuickAddModal(plugin as never, { app: h.app } as never, {});
		const m = modal as unknown as { modalEl: ObsidianElement; contentEl: ObsidianElement; scope: { register: () => void }; setTitle: () => void };
		m.modalEl = obsidianElement();
		m.contentEl = obsidianElement();
		m.modalEl.appendChild(m.contentEl);
		document.body.appendChild(m.modalEl);
		m.scope = { register: () => undefined };
		m.setTitle = () => undefined;
		modal.onOpen();
		await settle();
		return { modal, modalEl: m.modalEl };
	}

	describe("QuickAddModal", () => {
		it("puts the accent class on the modal element next to its own class", async () => {
			const { modalEl } = await openModal("purple");
			expect(modalEl.classList.contains("checkpoint-quick-add-modal")).toBe(true);
		expect(modalEl.classList.contains("cp-root")).toBe(true);
			expect(modalEl.classList.contains("cp-accent-purple")).toBe(true);
		});

		it("close() with a popover open closes the popover and keeps the modal open", async () => {
			const { modal, modalEl } = await openModal();
			modalEl.querySelector<HTMLButtonElement>('.cp-qa-tool[aria-label="Date"]')!.click();
			await new Promise((r) => setTimeout(r, 0));
			expect(modalEl.querySelector(".cp-date-pop")).not.toBeNull();
			modal.close();
			await new Promise((r) => setTimeout(r, 0));
			expect(modalEl.querySelector(".cp-date-pop")).toBeNull();
			expect(superClose).not.toHaveBeenCalled();
			modal.close();
			expect(superClose).toHaveBeenCalledTimes(1);
		});

		it("a capture-phase Escape on the modal closes only the popover", async () => {
			const { modalEl } = await openModal();
			modalEl.querySelector<HTMLButtonElement>('.cp-qa-tool[aria-label="Priority, list, tags and note"]')!.click();
			await new Promise((r) => setTimeout(r, 0));
			const evt = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
			modalEl.querySelector(".cp-quick-add-title")!.dispatchEvent(evt);
			await new Promise((r) => setTimeout(r, 0));
			expect(modalEl.querySelector(".cp-more-pop")).toBeNull();
			expect(evt.defaultPrevented).toBe(true);
			expect(superClose).not.toHaveBeenCalled();
		});

		it("#4: Escape that cancels a composition closes neither the popover nor the modal", async () => {
			const { modal, modalEl } = await openModal();
			const scopes: unknown[] = [];
			(modal as unknown as { app: unknown }).app = { keymap: { pushScope: (s: unknown) => scopes.push(s), popScope: () => scopes.pop() } };
			await click(dateTool(modalEl));
			const title = titleInput(modalEl);
			title.dispatchEvent(new Event("compositionstart", { bubbles: true }));
			// Obsidian asks this scope for the key and not the modal's own, which would close it.
			expect(scopes).toHaveLength(1);
			expect((await pressKey(title, "Escape", { isComposing: true })).defaultPrevented).toBe(false);
			expect(datePop(modalEl)).not.toBeNull();
			title.dispatchEvent(new Event("compositionend", { bubbles: true }));
			expect(scopes).toEqual([]);
			expect((await pressKey(title, "Escape")).defaultPrevented).toBe(true);
			expect(datePop(modalEl)).toBeNull();
		});

		it("the Tonight quick pick uses the evening time setting", async () => {
			const { modalEl } = await openModal("theme", "17:10");
			modalEl.querySelector<HTMLButtonElement>('.cp-qa-tool[aria-label="Date"]')!.click();
			await new Promise((r) => setTimeout(r, 0));
			const tonight = [...modalEl.querySelectorAll<HTMLButtonElement>(".cp-quick button")].find((b) => b.textContent?.includes("Tonight"))!;
			tonight.click();
			await new Promise((r) => setTimeout(r, 0));
			expect(modalEl.querySelector('.cp-pop-row[data-row="time"] .cp-pop-val')!.textContent).toBe("17:10");
		});
	});
});

describe("repeats in Quick Add", () => {
	// The repeat in Quick Add: the date popover's Repeat row, the "All fields" Repeat field,
	// the pills and chips, and the save. Real services and parser, a fake host. The harness clock is 2026-10-01T10:00Z
	// (Thursday), zone Europe/Berlin.

	const repeatRow = (root: HTMLElement) => q<HTMLButtonElement>(root, '.cp-pop-row[data-row="repeat"]');
	const opt = (root: ParentNode, id: string) => q<HTMLButtonElement>(root, `[data-option="${id}"]`);
	const pills = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".cp-qa-manual-label")].map((p) => p.textContent);

	describe("the date popover's Repeat row", () => {
		it("is one row after Time and Deadline, showing Never; it opens the presets in place", async () => {
			const m = await mountForm();
			await click(dateTool(m.root));
			const rows = [...m.root.querySelectorAll<HTMLElement>(".cp-pop-row")].map((r) => r.dataset.row);
			expect(rows).toEqual(["time", "deadline", "repeat"]);
			expect(repeatRow(m.root).querySelector(".cp-pop-val")?.textContent).toBe("Never");
			expect(repeatRow(m.root).querySelector('[data-icon="rotate-cw"]')).not.toBeNull();
			expect(repeatRow(m.root).getAttribute("aria-expanded")).toBe("false");
			await click(repeatRow(m.root));
			expect(repeatRow(m.root).getAttribute("aria-expanded")).toBe("true");
			const list = q(m.root, '.cp-date-pop [role="listbox"]');
			expect(list.querySelectorAll('[role="option"]')).toHaveLength(7);
			expect(document.activeElement).toBe(opt(m.root, "never"));
		});

		it("picks a preset: the row shows it, a purple pill names it, and the task is saved repeating from the picked date", async () => {
			const m = await mountForm();
			await click(dateTool(m.root));
			await click(popDay(m.root, "2026-10-05"));
			await click(repeatRow(m.root));
			expect(opt(m.root, "weekly").querySelector("small")?.textContent).toBe("on Monday");
			await click(opt(m.root, "weekday"));
			expect(m.root.querySelector(".cp-opts")).toBeNull();
			expect(repeatRow(m.root).querySelector(".cp-pop-val")?.textContent).toBe("every weekday");
			expect(pills(m.root)).toContain("Repeat: every weekday");
			expect(q(m.root, '.cp-qa-manual[data-kind="recurrence"]').querySelector('[data-icon="rotate-cw"]')).not.toBeNull();
			await typeInto(titleInput(m.root), "Standup");
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			const [t] = formTasks(m);
			expect(t?.title).toBe("Standup");
			expect(t?.scheduled).toEqual({ kind: "date", date: "2026-10-05" });
			expect(savedRepeat(t)?.start).toBe("2026-10-05");
			expect(savedRepeat(t)?.rule).toMatchObject({ freq: "weekly", interval: 1, weekdays: ["MO", "TU", "WE", "TH", "FR"] });
			expect(savedRepeat(t)?.end).toEqual({ kind: "never" });
		});

		it("repeats from today when no date was picked", async () => {
			const m = await mountForm();
			await click(dateTool(m.root));
			await click(repeatRow(m.root));
			await click(opt(m.root, "daily"));
			await typeInto(titleInput(m.root), "Water plants");
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			expect(savedRepeat(formTasks(m)[0])?.start).toBe("2026-10-01");
		});

		it("Custom… swaps the popover for the editor; Done returns to the date face with the rule set, with its end", async () => {
			const m = await mountForm();
			await click(dateTool(m.root));
			await click(popDay(m.root, "2026-10-05"));
			await click(repeatRow(m.root));
			await click(opt(m.root, "custom"));
			const pop = q(m.root, ".cp-date-pop");
			expect(labelledBy(pop)).toBe("Custom repeat");
			expect(m.root.querySelector(".cp-cal-day")).toBeNull();
			for (const d of ["MO", "WE"]) await click(q(pop, `.cp-repeat-day[data-day="${d}"]`));
			await click(opt(pop, "count"));
			await typeInto(q<HTMLInputElement>(pop, 'input[aria-label="Times"]'), "6");
			await click(q(pop, ".cp-repeat-done"));
			expect(m.root.querySelector(".cp-repeat-custom")).toBeNull();
			expect(m.root.querySelector(".cp-cal-day")).not.toBeNull();
			expect(repeatRow(m.root).querySelector(".cp-pop-val")?.textContent).toBe("every Mon, Wed · ends after 6 times");
			expect(document.activeElement).toBe(repeatRow(m.root));
			await typeInto(titleInput(m.root), "Gym");
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			const rec = savedRepeat(formTasks(m)[0]);
			expect(rec?.rule).toMatchObject({ weekdays: ["MO", "WE"] });
			expect(rec?.end).toEqual({ kind: "count", count: 6 });
		});

		it("#247: Back from the editor returns to the presets of the date face unchanged, on Custom…", async () => {
			const m = await mountForm();
			await click(dateTool(m.root));
			await click(repeatRow(m.root));
			await click(opt(m.root, "custom"));
			await click(q(m.root, ".cp-repeat-back"));
			expect(m.root.querySelector(".cp-cal-day")).not.toBeNull();
			expect(document.activeElement).toBe(opt(m.root, "custom"));
			expect(repeatRow(m.root).querySelector(".cp-pop-val")?.textContent).toBe("Never");
			expect(pills(m.root)).toEqual([]);
		});

		it("Clear in the popover removes the repeat with the date", async () => {
			const m = await mountForm();
			await click(dateTool(m.root));
			await click(repeatRow(m.root));
			await click(opt(m.root, "daily"));
			expect(pills(m.root)).toContain("Repeat: every day");
			await click(q(m.root, ".cp-pop-clear"));
			expect(pills(m.root)).toEqual([]);
			expect(repeatRow(m.root).querySelector(".cp-pop-val")?.textContent).toBe("Never");
		});

		it("removing the pill drops the manual repeat", async () => {
			const m = await mountForm();
			await click(dateTool(m.root));
			await click(repeatRow(m.root));
			await click(opt(m.root, "monthly"));
			await click(q(m.root, '.cp-qa-manual[data-kind="recurrence"] .cp-qa-manual-remove'));
			expect(pills(m.root)).toEqual([]);
		});

		it("Escape closes the popover and nothing else", async () => {
			const m = await mountForm();
			await click(dateTool(m.root));
			await click(repeatRow(m.root));
			keydown(opt(m.root, "never"), "Escape");
			await settle();
			expect(m.root.querySelector(".cp-date-pop")).toBeNull();
		});

		it("a subtask's bar has no Repeat row", async () => {
			const m0 = await mountForm();
			const parent = (await m0.app.tasks.create({ title: "Parent" })).task;
			m0.unmount();
			const m = await mountForm({ preset: { parentId: parent.id }, app: m0.app });
			await click(dateTool(m.root));
			expect(m.root.querySelector('.cp-pop-row[data-row="repeat"]')).toBeNull();
			expect(m.root.querySelector(".cp-pop-row[data-row=deadline]")).not.toBeNull();
		});
	});

	describe("a typed repeat", () => {
		it("applies as a purple chip and saves the task repeating, with the words out of the title", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Water plants every day");
			const chip = q(m.root, '.cp-qa-chip[data-kind="recurrence"]');
			expect(chip.dataset.status).toBe("applied");
			expect(chip.textContent).toContain("Repeat: every day");
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			const [t] = formTasks(m);
			expect(t?.title).toBe("Water plants");
			expect(savedRepeat(t)?.rule).toMatchObject({ freq: "daily", interval: 1 });
			expect(savedRepeat(t)?.start).toBe("2026-10-01");
		});

		it("the date popover shows it, and picking Never by hand overrides the chip like the other manual fields", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Water plants every day");
			await click(dateTool(m.root));
			expect(repeatRow(m.root).querySelector(".cp-pop-val")?.textContent).toBe("every day");
			await click(repeatRow(m.root));
			await click(opt(m.root, "never"));
			expect(repeatRow(m.root).querySelector(".cp-pop-val")?.textContent).toBe("Never");
			await click(dateTool(m.root));
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			expect(savedRepeat(formTasks(m)[0])).toBeNull();
		});

		it("x on the chip keeps the words as the title and does not repeat", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Water plants every day");
			await click(q(m.root, '.cp-qa-chip[data-kind="recurrence"] .cp-qa-chip-remove'));
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			expect(formTasks(m)[0]?.title).toBe("Water plants every day");
			expect(savedRepeat(formTasks(m)[0])).toBeNull();
		});

		it("a deadline on a repeating task is dropped on save: the task repeats, the notice says so", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Report every week");
			await click(dateTool(m.root));
			await click(repeatRow(m.root));
			await click(opt(m.root, "daily"));
			await click(q(m.root, '.cp-pop-row[data-row="deadline"]'));
			await typeInto(q<HTMLInputElement>(m.root, 'input[aria-label="Deadline"]'), "2026-10-12");
			expect(q(m.root, ".cp-date-pop .cp-pop-empty").textContent).toBe("A repeating task has no deadline.");
			await click(dateTool(m.root));
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			expect(m.errors).toEqual([]);
			expect(formTasks(m)).toHaveLength(1);
			expect(formTasks(m)[0]?.title).toBe("Report every week");
			expect(savedRepeat(formTasks(m)[0])).not.toBeNull();
			expect(formTasks(m)[0]?.deadline).toBeNull();
			expect(m.warnings).toEqual([[DEADLINE_CLEARED_TEXT]]);
		});

		it("a typed deadline with a typed repeat saves the repeating task without the deadline", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Pay rent every month by friday");
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			expect(m.errors).toEqual([]);
			expect(formTasks(m)).toHaveLength(1);
			expect(formTasks(m)[0]?.title).toBe("Pay rent");
			expect(savedRepeat(formTasks(m)[0])?.rule).toMatchObject({ freq: "monthly" });
			expect(formTasks(m)[0]?.deadline).toBeNull();
			expect(m.warnings).toEqual([[DEADLINE_CLEARED_TEXT]]);
		});

		it("a repeat without a deadline adds no notice", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Water plants every day");
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			expect(formTasks(m)).toHaveLength(1);
			expect(m.warnings).toEqual([[]]);
		});

		it("a failed write keeps what was typed and the deadline", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Report every week by friday");
			const create = m.app.tasks.create.bind(m.app.tasks);
			m.app.tasks.create = () => Promise.reject(new Error("disk full"));
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			m.app.tasks.create = create;
			expect(m.errors).toHaveLength(1);
			expect(formTasks(m)).toHaveLength(0);
			expect(titleInput(m.root).value).toBe("Report every week by friday");
			expect(m.warnings).toEqual([]);
		});

		it("a subtask still cannot repeat: it says so and writes nothing", async () => {
			const { app } = await appHarness();
			const parent = (await app.tasks.create({ title: "Parent" })).task;
			const m = await mountForm({ preset: { parentId: parent.id }, app });
			await typeInto(titleInput(m.root), "Child every day");
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			expect(formTasks(m).filter((t) => t.parentId !== null)).toHaveLength(0);
			expect(q(m.root, ".cp-form-message").textContent).toContain("A subtask cannot repeat");
		});
	});

	describe("a typed repeat with a bare hour", () => {
		const chipOf = (root: HTMLElement) => q(root, '.cp-qa-chip[data-kind="recurrence"]');
		/** The values the panel offers; its card is closed again. */
		async function panelOptions(root: HTMLElement) {
			const options = (await openChoice(panelField(root, "Value"))).map(text);
			await pressKey(document.activeElement!, "Escape");
			return options;
		}

		it("asks 09:00 or 21:00 in the same picker a date's bare hour uses", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Gym tomorrow at 9");
			await click(q(m.root, '.cp-qa-chip[data-kind="scheduled"] .cp-qa-chip-main'));
			const forDate = await panelOptions(m.root);
			await typeInto(titleInput(m.root), "Gym every monday at 9");
			expect(chipOf(m.root).dataset.status).toBe("choice");
			await click(q(chipOf(m.root), ".cp-qa-chip-main"));
			expect(forDate).toEqual(["09:00", "21:00"]);
			expect(await panelOptions(m.root)).toEqual(forDate);
			expect(q(m.root, ".cp-qa-panel-title").textContent).toBe('Choose a value for "every monday at 9"');
		});

		it("choosing 21:00 repeats at 21:00 in the zone and takes the words out of the title", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Gym every monday at 9");
			await click(q(chipOf(m.root), ".cp-qa-chip-main"));
			await choose(panelField(m.root, "Value"), "21:00");
			await click(q(m.root, ".cp-qa-panel .cp-qa-apply"));
			expect(chipOf(m.root).dataset.status).toBe("applied");
			expect(chipOf(m.root).textContent).toContain("Repeat: every Mon");
			await pressKey(titleInput(m.root), "Enter");
			expect(formTasks(m)[0]?.title).toBe("Gym");
			expect(savedRepeat(formTasks(m)[0])?.rule).toMatchObject({ freq: "weekly", weekdays: ["MO"], time: "21:00", tz: "Europe/Berlin" });
		});

		it("the first option is preselected, so Apply alone gives 09:00", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Gym every day at 9");
			await click(q(chipOf(m.root), ".cp-qa-chip-main"));
			await click(q(m.root, ".cp-qa-panel .cp-qa-apply"));
			await pressKey(titleInput(m.root), "Enter");
			expect(savedRepeat(formTasks(m)[0])?.rule).toMatchObject({ freq: "daily", time: "09:00" });
		});

		it("Enter without choosing saves nothing and opens the choice; Apply there saves with the chosen hour", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Gym every monday at 9");
			await pressKey(titleInput(m.root), "Enter");
			expect(formTasks(m)).toHaveLength(0);
			expect(q(m.root, ".cp-qa-panel-title").textContent).toBe('Choose a value for "every monday at 9"');
			await click(q(m.root, ".cp-qa-panel .cp-qa-apply"));
			await settle();
			expect(formTasks(m)[0]?.title).toBe("Gym");
			expect(savedRepeat(formTasks(m)[0])?.rule).toMatchObject({ freq: "weekly", weekdays: ["MO"], time: "09:00" });
		});

		it("a chosen reading replaces a repeat picked by hand, like a chosen date does", async () => {
			const m = await mountForm();
			await typeInto(titleInput(m.root), "Gym every monday at 9");
			await click(dateTool(m.root));
			await click(repeatRow(m.root));
			await click(opt(m.root, "daily"));
			await click(dateTool(m.root));
			expect(chipOf(m.root).textContent).toContain("Replace repeat?");
			await click(q(chipOf(m.root), ".cp-qa-chip-main"));
			await click(q(m.root, ".cp-qa-panel .cp-qa-apply"));
			await pressKey(titleInput(m.root), "Enter");
			expect(savedRepeat(formTasks(m)[0])?.rule).toMatchObject({ freq: "weekly", weekdays: ["MO"], time: "09:00" });
		});

		it("explicit hours never ask", async () => {
			for (const [text, time] of [["9am", "09:00"], ["9pm", "21:00"], ["21:00", "21:00"], ["09:00", "09:00"]] as const) {
				const m = await mountForm();
				await typeInto(titleInput(m.root), `Gym every day at ${text}`);
				expect(chipOf(m.root).dataset.status, text).toBe("applied");
				expect(m.root.querySelector(".cp-qa-panel")).toBeNull();
				await pressKey(titleInput(m.root), "Enter");
				expect(savedRepeat(formTasks(m)[0])?.rule, text).toMatchObject({ time });
				m.unmount();
			}
		});
	});

	describe("All fields", () => {
		it("has a Repeat field: Never, then a pick shows a pill and saves", async () => {
			const m = await mountForm();
			const field = q(m.root, ".cp-quick-add-fields .cp-repeat-field");
			expect(q(field, ".cp-repeat-button").textContent).toBe("Never");
			await click(q(field, ".cp-repeat-button"));
			await click(opt(field, "weekly"));
			expect(q(m.root, ".cp-repeat-button").textContent).toBe("every Thu");
			expect(pills(m.root)).toContain("Repeat: every Thu");
			await typeInto(titleInput(m.root), "Review");
			titleInput(m.root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await settle();
			expect(savedRepeat(formTasks(m)[0])?.rule).toMatchObject({ freq: "weekly", weekdays: ["TH"] });
		});

		it("the modal's Escape closes the open repeat picker first, and puts focus back on its button", async () => {
			const m = await mountForm();
			const button = q<HTMLButtonElement>(m.root, ".cp-repeat-button");
			await click(button);
			expect(m.root.querySelector(".cp-repeat-pop")).not.toBeNull();
			expect(m.closeOverlay()).toBe(true);
			await settle();
			expect(m.root.querySelector(".cp-repeat-pop")).toBeNull();
			expect(document.activeElement).toBe(button);
			// Nothing left to close: the modal may close itself now.
			expect(m.closeOverlay()).toBe(false);
		});

		it("is disabled for a subtask", async () => {
			const m0 = await mountForm();
			const parent = (await m0.app.tasks.create({ title: "Parent" })).task;
			m0.unmount();
			const m = await mountForm({ preset: { parentId: parent.id }, app: m0.app });
			const button = q<HTMLButtonElement>(m.root, ".cp-repeat-button");
			expect(button.disabled).toBe(true);
			expect(button.title).toBe("A subtask cannot repeat");
		});
	});
});

describe("the repeat picker says what Quick Add will save", () => {
	// Thursday 2026-10-01, Europe/Berlin. Once a repeat is picked by hand the text is read again: a typed date or end may then mean something else.

	type Model = Awaited<ReturnType<typeof quickModel>>["m"];
	const onDate = (date: string): RepeatEnd => ({ kind: "date", date });
	const opened = (m: Model): RepeatDraft => {
		const env = m.repeatEnv();
		return draftOf(m.repeatValue(), env.anchor, env.end);
	};
	const edited = (patch: Partial<RepeatDraft>) => (m: Model) => choiceOfDraft({ ...opened(m), ...patch });
	const preset = (id: "daily" | "weekday" | "weekly" | "monthly" | "yearly") => (m: Model) => presetChoice(id, m.repeatValue())!;

	/** What the picker, the row and the pill say of a choice, and then what the task saved with it says. */
	async function saidAndSaved(text: string, choose: (m: Model) => RepeatChoice, before: (m: Model) => void = () => undefined, hint?: PresetId) {
		const { h, m } = await quickModel();
		m.setInput(text);
		before(m);
		const { today } = h.app.queryContext();
		const env = m.repeatEnv();
		const choice = choose(m);
		const dates = env.datesOf(choice, 3);
		const short = shortRuleText(choice, env.anchor, "MO");
		m.setRepeat(choice);
		const said = { hint: hint === undefined ? null : presetHint(hint, env.anchor), short, dates, row: m.repeatText(), pill: manualPills(m).find((p) => p.kind === "recurrence")?.label };
		// An hour that is still asked for is chosen before the save.
		const asked = m.result.chips.find((c) => c.status === "choice" && c.kind === "scheduled");
		if (asked !== undefined) m.setChipDate(asked, asked.alternatives![0]!.value!);
		// Refused by the form, which says why, or by the service.
		let refusal: string | null = null;
		const outcome = await m.submit().catch((err: Error) => {
			refusal = err.message;
			return "error" as const;
		});
		const task = [...h.app.store.state.tasks.values()][0];
		const rec = savedRepeat(task);
		if (task === undefined || rec === null) return { said, saved: { ...said, dates: refusal ?? m.message }, outcome, title: null, end: null };
		// A timed date gives the saved rule its time, which the picker does not name: the date's own row does.
		const stored = { rule: { ...rec.rule, time: choice.rule.time }, end: rec.end };
		const row = repeatLine(stored, rec.start, today);
		const saved = {
			hint: hint === undefined ? null : presetHint(hint, rec.start),
			short: shortRuleText(stored, rec.start, "MO"),
			dates: datesAhead(task.repeat!, task.scheduled!, 3, h.app.recurrence.moment()),
			row,
			pill: `Repeat: ${row}`,
		};
		return { said, saved, outcome, title: task.title, end: rec.end };
	}

	const PRESETS = ["daily", "weekday", "weekly", "monthly", "yearly"] as const;
	const CHOICES: [string, (m: Model) => RepeatChoice, PresetId?][] = [
		["the editor as it opens", edited({})],
		...PRESETS.map((id): [string, (m: Model) => RepeatChoice, PresetId] => [id, preset(id), id]),
		["every 3 days", edited({ freq: "daily", interval: "3" })],
		["every month", edited({ freq: "monthly" })],
		["every 2 weeks on Monday and Wednesday", edited({ freq: "weekly", interval: "2", days: ["MO", "WE"] })],
		["the last Friday of the month", edited({ freq: "monthly", monthKind: "nth", nthN: -1, nthWeekday: "FR" })],
		["2 weeks after done", edited({ freq: "weekly", interval: "2", after: true })],
		["never ending", edited({ endKind: "never" })],
		["ending on another date", edited({ endKind: "date", endDate: "2026-11-20" })],
		["ending before it starts", edited({ endKind: "date", endDate: "2026-09-20" })],
		["ending after 2 times", edited({ endKind: "count", endCount: "2" })],
	];

	const pickWeekly = (m: Model) => m.setRepeat(preset("weekly")(m));
	const useOffer = (kind: Chip["kind"]) => (m: Model) => {
		pickWeekly(m);
		m.accept(m.result.chips.find((c) => c.kind === kind && c.status === "suggestion")!);
	};

	it.each<[string, string, ((m: Model) => void)?]>([
		["no date", "Gym"],
		["a date", "Gym oct 20"],
		["a timed date", "Gym oct 20 5pm"],
		["a date whose hour is asked for", "Gym oct 20 at 5"],
		["a time late today", "Gym 11pm"],
		["a timed date near midnight", "Gym tomorrow 11pm"],
		["a range until a date", "Gym oct 20 until dec 1"],
		["a range to a date", "Gym oct 20 to nov 3"],
		["a date and an end", "Gym oct 20, until dec 1"],
		["an end", "Gym until dec 1"],
		["an end the next day", "Gym until friday"],
		["a number of times", "Gym for 3 times"],
		["a start", "Gym starting oct 12"],
		["a start and an end", "Gym from oct 12 until dec 1"],
		["a repeat with an end", "Gym every day until dec 1"],
		["a repeat with a start", "Gym every tue starting oct 12"],
		["a timed repeat", "Gym every mon at 5pm"],
		["a yearly repeat", "Gym every year on May 5"],
		["a monthly repeat", "Gym every month on the 31st"],
		["a repeat picked while the date is only offered", "Gym oct 20 until dec 1", pickWeekly],
		["an offered range that is used", "Gym oct 20 until dec 1", useOffer("scheduled")],
		["an offered range “to” a date that is used", "Gym oct 20 to nov 3", useOffer("scheduled")],
		["a typed repeat that is used again", "Gym every tue starting oct 12", useOffer("recurrence")],
		["a date picked by hand", "Gym", (m) => m.setDate("2026-10-20")],
		["a date and time picked by hand", "Gym", (m) => (m.setDate("2026-10-20"), m.setTime("17:00"))],
		["a date picked by hand over a typed one", "Gym oct 20", (m) => m.setDate("2026-11-02")],
		["a date picked by hand after the typed end", "Gym until oct 12", (m) => m.setDate("2026-10-20")],
	])("#247: with %s (“%s”), each choice", async (_name, text, before) => {
		for (const [name, choose, id] of CHOICES) {
			const { said, saved, outcome } = await saidAndSaved(text, choose, before, id);
			expect(said, name).toEqual(saved);
			expect(outcome === "saved", name).toBe(typeof said.dates !== "string");
		}
	});

	it.each([
		["Gym every month oct 20", "monthly on the 20th"],
		["Gym every month starting oct 12", "monthly on the 12th"],
		["Gym every week", "every Thu"],
		["Gym every year from nov 3 until dec 1 2029", "yearly on Nov 3"],
	])("#247: the chip and the row of a typed repeat name the day it is saved with: “%s”", async (text, rule) => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), text);
		const chip = () => chips(m.root).find((c) => c.textContent?.startsWith("Repeat: ") === true && !c.textContent.includes("ends"))?.textContent;
		expect(chip()).toContain(`Repeat: ${rule}`);
		expect(q(m.root, ".cp-repeat-button-text").textContent).toContain(rule);
		await pressKey(titleInput(m.root), "Enter");
		await settle();
		const rec = savedRepeat(formTasks(m)[0])!;
		expect(ruleText(rec, rec.start)).toBe(rule);
	});

	it("#247: a date that is no date yet is a problem of the repeat, as it is when saving, and never breaks the form", async () => {
		const { said, saved, outcome } = await saidAndSaved("Gym", preset("weekly"), (m) => m.setDate("20266-10-20"), "weekly");
		expect([said.dates, said.row, outcome]).toEqual(["The date is not valid.", "every Thu", "error"]);
		expect(saved.dates).toBe(said.dates);
	});

	it("#247: the chip that offers the typed repeat again names the day it would be saved with", async () => {
		const { m } = await quickModel();
		m.setInput("Gym every month starting oct 12");
		m.setRepeat(preset("daily")(m));
		const chip = m.result.chips.find((c) => c.kind === "recurrence")!;
		expect([chip.status, m.chipRepeatStart(chip)]).toEqual(["suggestion", "2026-10-12"]);
		m.accept(chip);
		expect(m.repeatText()).toBe("monthly on the 12th");
	});

	it("#247: a range typed with a repeat picked by hand: hint, row, pill and field name the weekday that is saved", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Gym oct 20 until dec 1");
		await click(dateTool(m.root));
		await click(q(m.root, '.cp-pop-row[data-row="repeat"]'));
		expect(q(m.root, '[data-option="weekly"]').textContent).toBe("Weeklyon Thursday");
		await click(q(m.root, '[data-option="weekly"]'));
		expect(q(m.root, '.cp-pop-row[data-row="repeat"] .cp-pop-val').textContent).toBe("every Thu");
		expect(q(m.root, ".cp-repeat-button-text").textContent).toBe("every Thu");
		expect(m.root.textContent).toContain("Repeat: every Thu");
	});

	it.each([
		["a range typed without a repeat is only offered then: the repeat starts today", "Gym oct 20 until dec 1", { dates: ["2026-10-01", "2026-10-08", "2026-10-15"], last: null }, "Gym oct 20 until dec 1"],
		["the same with “to”", "Gym oct 20 to nov 3", { dates: ["2026-10-01", "2026-10-08", "2026-10-15"], last: null }, "Gym oct 20 to nov 3"],
		["a typed date stays the start", "Gym oct 20", { dates: ["2026-10-20", "2026-10-27", "2026-11-03"], last: null }, "Gym"],
		["a typed end is the end the editor opens with, and stays out of the title", "Gym until dec 1", { dates: ["2026-10-01", "2026-10-08", "2026-10-15"], last: "2026-11-26" }, "Gym"],
	])("#247: %s", async (_name, text, dates, title) => {
		const r = await saidAndSaved(text, edited({}));
		expect([r.said.dates, r.saved.dates, r.title]).toEqual([dates, dates, title]);
	});

	it.each<[string, Partial<RepeatDraft>, RepeatEnd]>([
		["another date", { endKind: "date", endDate: "2026-11-20" }, onDate("2026-11-20")],
		["a number of times", { endKind: "count", endCount: "2" }, { kind: "count", count: 2 }],
		["the typed one", {}, onDate("2026-12-01")],
	])("#247: a typed end changed in the editor to %s is what is saved", async (_name, patch, end) => {
		expect((await saidAndSaved("Gym until dec 1", edited(patch))).end).toEqual(end);
	});

	it("#247: the editor of the date popover shows a typed end, and Done keeps it", async () => {
		const m = await mountForm();
		await typeInto(titleInput(m.root), "Gym until dec 1");
		await click(dateTool(m.root));
		await click(q(m.root, '.cp-pop-row[data-row="repeat"]'));
		await click(q(m.root, '[data-option="custom"]'));
		expect(q(m.root, '.cp-segmented [data-option="date"]').getAttribute("aria-pressed")).toBe("true");
		expect(q(m.root, ".cp-repeat-end").textContent).toBe("Tue, Dec 1, 2026");
		expect(q(m.root, ".cp-repeat-sum").textContent).toBe("Every ThursdayNext Oct 1, 8, 15 … Nov 26");
		await click(q(m.root, ".cp-repeat-done"));
		expect(q(m.root, '.cp-pop-row[data-row="repeat"] .cp-pop-val').textContent).toBe("every Thu · ends Dec 1");
	});
});

describe("a repeat's end", () => {
	// #12: a typed repeat end is saved with the repeat, follows it under a repeat picked by hand,
	// and goes with the date popover's Clear. Europe/Berlin, Wednesday 2026-10-07.

	const weekly = { freq: "weekly" as const, interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null };

	describe("Quick Add repeat end (#12)", () => {
		it("#12: saves the typed end with the repeat", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Pills every day until Dec 1");
			expect(m.repeatValue()?.end).toEqual({ kind: "date", date: "2026-12-01" });
			expect(await m.submit()).toBe("saved");
			const task = [...h.app.store.state.tasks.values()][0]!;
			expect(task.title).toBe("Pills");
			expect(savedRepeat(task)).toMatchObject({ start: "2026-10-07", end: { kind: "date", date: "2026-12-01" } });
		});

		it("#12: saves a count end", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Pills every day for 5 times");
			expect(await m.submit()).toBe("saved");
			expect(savedRepeat([...h.app.store.state.tasks.values()][0])?.end).toEqual({ kind: "count", count: 5 });
		});

		it("#12: using the end chip under a repeat picked by hand brings back the typed repeat with its end", async () => {
			const { m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Pills every day until Dec 1");
			m.setRepeat({ rule: weekly, end: { kind: "never" } });
			expect(m.repeatValue()?.rule.freq).toBe("weekly");
			const end = m.result.chips.find((c) => c.kind === "repeatEnd")!;
			expect(end.status).toBe("suggestion");
			m.accept(end);
			expect(m.repeatValue()).toMatchObject({ rule: { freq: "daily" }, end: { kind: "date", date: "2026-12-01" } });
		});

		it("#12: an invalid end blocks saving with the shared message", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Gym every friday until Oct 8");
			expect(await m.submit()).toBe("invalid");
			expect(m.message).toBe("Ends before its first date.");
			expect(h.app.store.state.tasks.size).toBe(0);
		});

		it("#12: `for N …` counts from a date picked by hand", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setDate("2026-10-20");
			m.setInput("Stretch daily for 2 weeks");
			expect(m.repeatValue()?.end).toEqual({ kind: "date", date: "2026-11-02" });
			expect(await m.submit()).toBe("saved");
			expect(savedRepeat([...h.app.store.state.tasks.values()][0])).toMatchObject({ start: "2026-10-20", end: { kind: "date", date: "2026-11-02" } });
		});

		it.each<[name: string, input: string, pick: boolean]>([
			["typed", "Report every day Oct 12 EOD", false],
			["picked by hand", "Report Oct 12 EOD", true],
		])("#324: a repeat %s starts on the day next to EOD, with no deadline to drop", async (_name, input, pick) => {
			const { h, m, warnings } = await quickModel({ at: WEDNESDAY_CLOCK });
			if (pick) m.setRepeat({ rule: { ...weekly, freq: "daily" }, end: { kind: "never" } });
			m.setInput(input);
			expect(await m.submit()).toBe("saved");
			const task = [...h.app.store.state.tasks.values()][0];
			expect(task).toMatchObject({ title: "Report", deadline: null });
			expect(savedRepeat(task)).toMatchObject({ start: "2026-10-12", end: { kind: "never" } });
			expect(warnings).toEqual([[]]);
		});

		it("#12: a typed end applies to a repeat picked by hand that has none", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setRepeat({ rule: { ...weekly, freq: "daily" }, end: { kind: "never" } });
			m.setInput("Pills until Dec 1");
			expect(m.result.fields.deadline).toBeUndefined();
			expect(await m.submit()).toBe("saved");
			const task = [...h.app.store.state.tasks.values()][0]!;
			expect(task).toMatchObject({ title: "Pills", deadline: null });
			expect(savedRepeat(task)?.end).toEqual({ kind: "date", date: "2026-12-01" });
		});

		it("#105: after Never is picked, a typed end left without its typed repeat is a deadline, as with no repeat", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Water plants every day until Dec 1");
			m.setRepeat(null);
			m.dismiss(m.result.chips.find((c) => c.kind === "recurrence")!);
			const end = m.result.chips.find((c) => c.text === "until Dec 1")!;
			expect(end).toMatchObject({ kind: "deadline", status: "applied" });
			expect(m.result.title).toBe("Water plants every day");
			expect(m.repeatValue()).toBeNull();
			expect(await m.submit()).toBe("saved");
			const task = [...h.app.store.state.tasks.values()][0]!;
			expect(task).toMatchObject({ title: "Water plants every day", repeat: null, deadline: { kind: "date", date: "2026-12-01" } });
		});

		it("#12: a typed end over a repeat picked by hand with its own end is a suggestion; using it replaces the end", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setRepeat({ rule: { ...weekly, freq: "daily" }, end: { kind: "count", count: 5 } });
			m.setInput("Pills until Dec 1");
			const end = m.result.chips.find((c) => c.kind === "repeatEnd")!;
			expect(end).toMatchObject({ status: "suggestion", notice: "Replace repeat end?" });
			expect(m.result.title).toBe("Pills until Dec 1");
			expect(m.repeatValue()?.end).toEqual({ kind: "count", count: 5 });
			m.accept(end);
			expect(m.repeatValue()).toMatchObject({ rule: { freq: "daily" }, end: { kind: "date", date: "2026-12-01" } });
			expect(m.result.title).toBe("Pills");
			expect(await m.submit()).toBe("saved");
			expect(savedRepeat([...h.app.store.state.tasks.values()][0])?.end).toEqual({ kind: "date", date: "2026-12-01" });
		});

		it("#12: picking a repeat again after using a typed end forgets that use: the new pick's end wins", async () => {
			const { m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setRepeat({ rule: { ...weekly, freq: "daily" }, end: { kind: "count", count: 5 } });
			m.setInput("Pills until Dec 1");
			m.accept(m.result.chips.find((c) => c.kind === "repeatEnd")!);
			expect(m.repeatValue()?.end).toEqual({ kind: "date", date: "2026-12-01" });
			m.setRepeat({ rule: { ...weekly, freq: "daily" }, end: { kind: "count", count: 10 } });
			expect(m.repeatValue()?.end).toEqual({ kind: "count", count: 10 });
			expect(m.result.chips.find((c) => c.kind === "repeatEnd")).toMatchObject({ status: "suggestion", notice: "Replace repeat end?" });
		});

		it("#12: picking a date again after using a typed date makes it a suggestion again", async () => {
			const { m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Call tomorrow");
			m.setDate("2026-10-20");
			const chip = m.result.chips.find((c) => c.kind === "scheduled")!;
			expect(chip.status).toBe("suggestion");
			m.accept(chip);
			expect(m.result.chips.find((c) => c.kind === "scheduled")?.status).toBe("applied");
			m.setDate("2026-10-21");
			expect(m.result.chips.find((c) => c.kind === "scheduled")).toMatchObject({ status: "suggestion", notice: "Replace date?" });
			expect(m.result.title).toBe("Call tomorrow");
		});

		it("#12: a cleared date in a view with a preset counts from today, as the save does", async () => {
			for (const [input, end] of [
				["Stretch daily for 2 weeks", { kind: "date", date: "2026-10-20" }],
				["Stretch daily until Oct 15", { kind: "date", date: "2026-10-15" }],
			] as const) {
				const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK, preset: { date: "2026-10-20" } });
				m.setDate("");
				m.setInput(input);
				expect(m.repeatValue()?.end, input).toEqual(end);
				expect(await m.submit(), input).toBe("saved");
				expect(savedRepeat([...h.app.store.state.tasks.values()][0]), input).toMatchObject({ start: "2026-10-07", end });
			}
		});

		it("#12: a typed end before the first date of a repeat picked by hand is refused and blocks saving", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setRepeat({ rule: { ...weekly, weekdays: ["FR"] }, end: { kind: "never" } });
			m.setInput("Gym until Oct 8");
			expect(m.result.chips.find((c) => c.kind === "repeatEnd")).toMatchObject({ status: "invalid", notice: "Ends before its first date." });
			expect(await m.submit()).toBe("invalid");
			expect(h.app.store.state.tasks.size).toBe(0);
			m.setInput("Gym until Oct 9");
			expect(await m.submit()).toBe("saved");
			expect(savedRepeat([...h.app.store.state.tasks.values()][0])?.end).toEqual({ kind: "date", date: "2026-10-09" });
		});

		it("#12: a date picked by hand after choosing a typed date's hour wins: the chip is offered again and its text stays", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Call tomorrow at 5");
			const chip = m.result.chips.find((c) => c.kind === "scheduled")!;
			m.setChipDate(chip, chip.alternatives![1]!.value!);
			expect(m.result.chips.find((c) => c.kind === "scheduled")?.status).toBe("applied");
			m.setDate("2026-10-20");
			expect(m.result.chips.find((c) => c.kind === "scheduled")).toMatchObject({ status: "choice", notice: "Replace date?" });
			expect(m.result.title).toBe("Call tomorrow at 5");
			expect(await m.submit()).toBe("saved");
			// The popover showed the chosen 17:00 when the date was picked, so the hand pick keeps that time.
			expect([...h.app.store.state.tasks.values()][0]).toMatchObject({ title: "Call tomorrow at 5", scheduled: { kind: "datetime", local: "2026-10-20T17:00" } });
		});

		it("#12: a repeat picked by hand after choosing a typed repeat's hour wins: the chip is offered again and its text stays", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Gym every monday at 7");
			const chip = m.result.chips.find((c) => c.kind === "recurrence")!;
			m.setChipRule(chip, chip.alternatives![0]!.rule!);
			expect(m.result.chips.find((c) => c.kind === "recurrence")?.status).toBe("applied");
			m.setRepeat({ rule: { ...weekly, freq: "daily" }, end: { kind: "never" } });
			expect(m.result.chips.find((c) => c.kind === "recurrence")).toMatchObject({ status: "choice", notice: "Replace repeat?" });
			expect(m.result.title).toBe("Gym every monday at 7");
			expect(m.repeatValue()?.rule.freq).toBe("daily");
			expect(await m.submit()).toBe("saved");
			const task = [...h.app.store.state.tasks.values()][0]!;
			expect(task.title).toBe("Gym every monday at 7");
			expect(savedRepeat(task)?.rule).toMatchObject({ freq: "daily", time: null });
		});

		it("#12: the pill of a repeat picked by hand shows the typed end that will be saved, not only the picked value", async () => {
			const { m } = await quickModel({ at: WEDNESDAY_CLOCK });
			const friday = { ...weekly, weekdays: ["FR" as const] };
			m.setRepeat({ rule: friday, end: { kind: "never" } });
			m.setInput("Gym until Dec 1");
			expect(m.repeatValue()).toEqual({ rule: friday, end: { kind: "date", date: "2026-12-01" } });
			const pill = manualPills(m).find((p) => p.kind === "recurrence")!;
			expect(pill.label).toBe("Repeat: every Fri · ends Dec 1");
		});

		it("#12: an end typed after a repeat's hour that is a choice waits for the hour and saves with it", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Gym every day at 7 until Dec 1");
			expect(await m.submit()).toBe("blocked");
			const chip = m.result.chips.find((c) => c.kind === "recurrence")!;
			m.setChipRule(chip, chip.alternatives![0]!.rule!);
			await vi.waitFor(() => expect([...h.app.store.state.tasks.values()]).toHaveLength(1));
			expect(savedRepeat([...h.app.store.state.tasks.values()][0])).toMatchObject({ end: { kind: "date", date: "2026-12-01" }, rule: { freq: "daily", time: "07:00" } });
		});

		it.each([
			["a valid end", "Pills every day until Dec 1", ["recurrence/applied", "repeatEnd/applied"], []],
			["an invalid end", "Gym every friday until Oct 8", ["recurrence/applied", "repeatEnd/invalid"], []],
			["an end that waits for the repeat's time", "Gym every monday at 9 until Dec 1", ["recurrence/choice", "repeatEnd/suggestion"], ["recurrence/choice"]],
		])("#12: Clear in the date popover dismisses %s; the words stay text and never become a deadline", async (_end, input, typed, left) => {
			const { m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput(input);
			expect(m.result.chips.map((c) => `${c.kind}/${c.status}`)).toEqual(typed);
			m.clearDateFields();
			expect(m.result.chips.map((c) => `${c.kind}/${c.status}`)).toEqual(left);
			expect(m.result.fields.deadline).toBeUndefined();
			// Only a repeat whose hour is still a choice blocks saving.
			expect(m.result.blocking).toEqual(m.result.chips.filter((c) => c.status === "choice").map((c) => c.id));
			expect(m.result.title).toBe(input);
			expect(m.repeatValue()).toBeNull();
		});
	});
});

describe("a typed repeat whose hour is a choice", () => {
	// #12: `every year on <date>` starts on that date. While the date's hour is still a choice,
	// Enter does not save: it opens the chip's alternatives (like an unknown list), and the choice saves the task anchored
	// on the chosen date, never on today. Europe/Berlin, Wednesday 2026-10-07.

	describe("a yearly repeat whose start is a choice (#12)", () => {
		it.each(["Birthday every year on May 5 at 7", "Birthday every year on Feb 29 at 9"])("#12: %s: Enter opens the choice, choosing saves on the chosen date", async (input) => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput(input);
			const start = m.result.chips.find((c) => c.kind === "scheduled")!;
			expect(start.status).toBe("choice");
			expect(await m.submit()).toBe("blocked");
			expect(m.openChipId).toBe(start.id);
			expect(m.panelKind(start)).toBe("alternatives");
			expect([...h.app.store.state.tasks.values()]).toHaveLength(0);
			// The second choice (19:00 / 21:00) saves the task on that date and time.
			const value = start.alternatives![1]!.value!;
			m.setChipDate(start, value);
			await vi.waitFor(() => expect([...h.app.store.state.tasks.values()]).toHaveLength(1));
			const tasks = [...h.app.store.state.tasks.values()];
			expect(tasks[0]!.title).toBe("Birthday");
			expect(savedRepeat(tasks[0])).toMatchObject({ start: value.kind === "datetime" ? value.local.slice(0, 10) : value.date, rule: { freq: "yearly", time: value.kind === "datetime" ? value.local.slice(11, 16) : null } });
		});

		it("#12: a date picked by hand saves at once; the typed start is a 'Replace date?' offer, not a block", async () => {
			const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
			m.setInput("Birthday every year on May 5 at 7");
			m.setDate("2026-11-01");
			expect(m.result.blocking).toEqual([]);
			expect(m.result.chips.find((c) => c.kind === "scheduled")).toMatchObject({ status: "choice", notice: "Replace date?" });
			expect(await m.submit()).toBe("saved");
			await vi.waitFor(() => expect([...h.app.store.state.tasks.values()]).toHaveLength(1));
			const task = [...h.app.store.state.tasks.values()][0]!;
			expect(savedRepeat(task)).toMatchObject({ start: "2026-11-01", rule: { freq: "yearly" } });
			// The typed start stays an offer, so its text stays in the title.
			expect(task.title).toBe("Birthday May 5 at 7");
		});
	});

	it.each([
		{
			what: "a typed repeat's hour",
			input: "Gym every monday at 9",
			kind: "recurrence",
			choose: (m: QuickAddModel, chip: Chip) => m.setChipRule(chip, chip.alternatives![1]!.rule!),
			chosen: (m: QuickAddModel) => m.repeatValue()?.rule.time,
			value: "21:00",
		},
		{
			what: "a yearly start's hour",
			input: "Birthday every year on May 5 at 7",
			kind: "scheduled",
			choose: (m: QuickAddModel, chip: Chip) => m.setChipDate(chip, chip.alternatives![0]!.value!),
			chosen: (m: QuickAddModel) => m.result.fields.scheduled,
			value: { kind: "datetime", local: "2027-05-05T07:00", tz: "Europe/Berlin" },
		},
	])("#12: choosing $what from a chip the user opened only applies it: nothing saves by itself, and saving is no longer blocked", async ({ input, kind, choose, chosen, value }) => {
		const { h, m } = await quickModel({ at: WEDNESDAY_CLOCK });
		m.setInput(input);
		const chip = m.result.chips.find((c) => c.kind === kind)!;
		m.activate(chip);
		choose(m, chip);
		await Promise.resolve();
		expect([...h.app.store.state.tasks.values()]).toHaveLength(0);
		expect(chosen(m)).toEqual(value);
		expect(m.result.blocking).toEqual([]);
		expect(await m.submit()).toBe("saved");
	});
});

// Issue 27: a list that cannot be found is called "Inbox" everywhere, the Quick Add manual pill included.

function fakeModel(categoryId: string): QuickAddModel {
	return {
		manual: new Set(["category"]),
		parent: undefined,
		tagKeys: null,
		urgent: false,
		important: false,
		vals: { categoryId },
		env: { app: { settings: { zone: () => "UTC" }, queryContext: () => ({ today: "2026-01-01" }), categories: { list: () => [] }, tags: { list: () => [] } } },
		revertManual: () => undefined,
	} as unknown as QuickAddModel;
}

describe("missing list name", () => {
	it("#27: is Inbox in the manual category pill", () => {
		const pill = manualPills(fakeModel("deleted-list")).find((p) => p.kind === "category");
		expect(pill?.label).toBe(`List: ${INBOX_NAME}`);
		expect(pill?.label).toBe("List: Inbox");
	});
});

describe("All fields", () => {
	// Quick Add's "All fields": one card with a line per field in fixed order, real native controls
	// with accessible names, Time sharing the Date line with its own name and hint.

	const fields = (root: HTMLElement) => root.querySelector<HTMLElement>(".cp-quick-add-fields")!;
	const timeInput = (root: HTMLElement) => root.querySelector<HTMLInputElement>('.cp-quick-add-fields input[type="time"]')!;
	const dateInput = (root: HTMLElement) => root.querySelector<HTMLInputElement>('.cp-quick-add-fields input[type="date"]')!;

	/** Resolves the accessible name of a form control from its label, aria-labelledby, aria-label or text. */
	const accessibleName = (root: ParentNode, el: HTMLElement): string => {
		const ariaLabel = el.getAttribute("aria-label");
		if (ariaLabel !== null) return ariaLabel.trim();
		const by = el.getAttribute("aria-labelledby");
		if (by !== null) return labelledBy(el) ?? "";
		if (el.id !== "") {
			const explicit = root.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(el.id)}"]`);
			if (explicit !== null) return explicit.textContent?.trim() ?? "";
		}
		const wrapping = el.closest("label");
		if (wrapping !== null) {
			const span = wrapping.querySelector(":scope > span");
			return (span?.textContent ?? wrapping.textContent ?? "").trim();
		}
		return el.textContent?.trim() ?? "";
	};

	it("#247: the lines of All fields appear in order and every control has its accessible name, Time included", async () => {
		const { root } = await mountQuickForm();
		const rows = [...fields(root).querySelectorAll<HTMLElement>(":scope > .cp-field")];
		expect(rows.map((r) => r.querySelector(":scope > label, :scope > span")?.textContent?.trim())).toEqual([
			"Date",
			"Deadline",
			"Repeat",
			"Duration (min)",
			"List",
			"Matrix",
			"Tags",
			"Note",
		]);
		const controls: [string, HTMLElement][] = [
			["Date", rows[0]!.querySelector<HTMLElement>('input[type="date"]')!],
			["Time", rows[0]!.querySelector<HTMLElement>('input[type="time"]')!],
			["Deadline", rows[1]!.querySelector<HTMLElement>('input[type="date"]')!],
			["Repeat Never", rows[2]!.querySelector<HTMLElement>("button.cp-repeat-button")!],
			["Duration (min)", rows[3]!.querySelector<HTMLElement>('input[type="number"]')!],
			["List Inbox", rows[4]!.querySelector<HTMLElement>("button")!],
			["Urgent", rows[5]!.querySelectorAll<HTMLElement>('input[type="checkbox"]')[0]!],
			["Important", rows[5]!.querySelectorAll<HTMLElement>('input[type="checkbox"]')[1]!],
			["Add tag", rows[6]!.querySelector<HTMLElement>('input[type="text"]')!],
			["Link existing note", rows[7]!.querySelector<HTMLElement>("button")!],
		];
		for (const [expected, el] of controls) {
			expect(el, expected).not.toBeNull();
			expect(accessibleName(root, el), expected).toBe(expected);
		}
	});

	it("#85: Time is disabled until there is a date and says why", async () => {
		const { root } = await mountQuickForm();
		let time = timeInput(root);
		expect(time.disabled).toBe(true);
		expect(time.getAttribute("title")).toBe("Pick a date first");
		const describedBy = time.getAttribute("aria-describedby");
		expect(describedBy).not.toBeNull();
		const hint = root.querySelector<HTMLElement>(`#${CSS.escape(describedBy!)}`);
		expect(hint).not.toBeNull();
		expect(hint!.textContent).toContain("needs a date");

		await typeInto(dateInput(root), "2026-10-20");
		time = timeInput(root);
		expect(time.disabled).toBe(false);
		expect(root.querySelector(".cp-quick-add-fields .cp-field-hint")).toBeNull();
		expect(time.hasAttribute("aria-describedby")).toBe(false);
		// Preact clears an unset title to "", which shows no tooltip.
		expect(time.getAttribute("title") ?? "").toBe("");
	});

	it("#247: Duration shows the placeholder min and date inputs clamp years to four digits", async () => {
		const { root } = await mountQuickForm();
		const duration = root.querySelector<HTMLInputElement>('.cp-quick-add-fields input[type="number"]')!;
		expect(duration.placeholder).toBe("min");
		const dateInputs = [...root.querySelectorAll<HTMLInputElement>('.cp-quick-add-fields input[type="date"]')];
		expect(dateInputs.map((i) => i.max)).toEqual(["9999-12-31", "9999-12-31"]);
	});
});

describe("the keys of the panel that edits a chip", () => {
	const panelOf = (root: HTMLElement) => root.querySelector<HTMLElement>(".cp-qa-panel");
	/** Opens the panel of the date chip in "Pay rent friday 6pm". */
	const openPanel = async () => {
		const m = await mountQuickForm();
		await typeInto(titleInput(m.root), "Pay rent friday 6pm");
		const chip = q(m.root, '.cp-qa-chip[data-kind="scheduled"] .cp-qa-chip-main');
		await click(chip);
		expect(panelOf(m.root)).not.toBeNull();
		return { ...m, chip: () => q(m.root, '.cp-qa-chip[data-kind="scheduled"] .cp-qa-chip-main') };
	};

	it.each([
		{ name: "its title", part: ".cp-qa-panel-title" },
		{ name: "a gap in it", part: ".cp-qa-panel" },
	])("#4: a press on $name gives it the focus: Enter saves nothing, Escape closes it and goes back to the chip", async ({ part }) => {
		const m = await openPanel();
		await pressPlain(q(m.root, part));
		expect(document.activeElement).toBe(panelOf(m.root));
		await pressFocused("Enter");
		expect([panelOf(m.root) !== null, m.saved]).toEqual([true, []]);
		await pressFocused("Escape");
		expect([panelOf(m.root), document.activeElement, m.closed.n]).toEqual([null, m.chip(), 0]);
	});

	it("#4: Enter that ends a composition in a field of it applies nothing", async () => {
		const m = await openPanel();
		await pressKey(q(panelOf(m.root)!, "input"), "Enter", { isComposing: true });
		expect(panelOf(m.root)).not.toBeNull();
	});

	it("#4: Enter still held from the chip applies nothing; the next press does", async () => {
		const m = await openPanel();
		for (const part of ["input", ".cp-qa-apply"]) {
			const held = await pressKey(q(panelOf(m.root)!, part), "Enter", { repeat: true });
			expect([held.defaultPrevented, panelOf(m.root) !== null, m.saved]).toEqual([true, true, []]);
		}
		await pressKey(q(panelOf(m.root)!, "input"), "Enter");
		expect(panelOf(m.root)).toBeNull();
	});

	it.each([".cp-qa-apply", ".cp-qa-cancel"])("#4: Escape on the button %s closes the panel, and Enter there is only a click", async (button) => {
		const m = await openPanel();
		const seen: string[] = [];
		m.root.addEventListener("keydown", (e) => seen.push(e.key));
		q(m.root, button).focus();
		const enter = await pressFocused("Enter");
		expect([enter.defaultPrevented, panelOf(m.root) !== null, m.saved]).toEqual([false, true, []]);
		await pressFocused("Escape");
		expect([panelOf(m.root), document.activeElement, seen]).toEqual([null, m.chip(), []]);
	});
});

it.each<[what: string, warnings: string[], text: string]>([
	["the title alone", [], 'Added "Pay rent"'],
	["the title, then every warning", ["Moved to 03:00", "Deadline cleared"], 'Added "Pay rent" (Moved to 03:00; Deadline cleared)'],
])("the notice of a saved task says %s", (_what, warnings, text) => {
	expect(addedText("Pay rent", warnings)).toBe(text);
});
