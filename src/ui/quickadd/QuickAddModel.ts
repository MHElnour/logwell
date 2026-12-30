import type { CheckpointApp } from "../../app/App";
import { DST_WARNING_TEXT } from "../../app/TaskService";
import { SUBTASK_REPEAT_TEXT, plainRule } from "../../domain/recurrence";
import { datesAhead } from "../../domain/repeat";
import { tagLabel, tagLeaf } from "../../domain/tags";
import { DURATION_RANGE_MESSAGE, durationMinutesOf } from "../../domain/tasks";
import { dateSpecWallDate } from "../../domain/time";
import { type DateSpec, type ID, INBOX_ID, type LocalDate, type Priority, type Repeat, type RepeatRule, type Tag, type Task, isPriority } from "../../domain/types";
import {
	type Chip,
	type DateLocale,
	type ParsedField,
	type ParseResult,
	type SpanDecision,
	choiceDay,
	parseQuickAdd,
	readDateText,
	rebaseDecisions,
} from "../../parsing";
import { type DateInputs, SUBTASK_LIST_TEXT, specFromInputs, specInputs } from "../format";
import { NEVER_END, type RepeatChoice, repeatLine, sameChoice } from "../repeat";
import type { PickerEnv } from "../RepeatPicker";
import { DEADLINE_CLEARED_TEXT } from "../repeatActions";
import type { QuickAddPreset } from "../host";

// The Quick Add controller: input text, decisions about spans, manual
// fields and the parse result, shared by the modal form and the inline add bar.
// Plain TypeScript: the Preact components only render it and forward events.
// Every task is saved through `app.tasks.create`, so the command queue and
// undo stay in the app layer.

export interface QuickAddEnv {
	app: CheckpointApp;
	/** The defaults of the place Quick Add was opened from. They are not manual values. */
	preset: QuickAddPreset;
	locale(): DateLocale;
	/** What "tonight" means ("HH:mm"); the parser default when absent. */
	eveningTime?(): string;
	resolveNote(linktext: string): string[];
	/** Called once per saved task. `warnings` has no duplicates. */
	onSaved(title: string, warnings: string[]): void;
	onError(err: unknown): void;
	/** Whether to stay open and reset after a save. */
	keepOpen(): boolean;
	onClose(): void;
}

const TITLE_FALLBACK_TEXT = "Title was empty after removing recognized items; kept the full text";

/**
 * Where focus should go after the next render. A `value` is the × of the value set by hand at that place in the row.
 * With `ifLost` a tool takes the focus only when that render leaves it on nothing.
 */
export type FocusTarget =
	| { kind: "input" }
	| { kind: "panel" }
	| { kind: "chip"; id: string }
	| { kind: "value"; index: number }
	/** The button of All fields that links a note. */
	| { kind: "noteLink" }
	| { kind: "tool"; tool: PopoverKind; ifLost?: boolean };

/** The add bar's two popovers. At most one is open. */
export type PopoverKind = "date" | "more";

export type PanelKind = "alternatives" | "categories" | "candidates" | "edit";

export type SubmitOutcome = "saved" | "blocked" | "invalid" | "busy" | "error";

export type ManualFieldName = Extract<ParsedField, "scheduled" | "deadline" | "duration" | "category" | "note" | "priority" | "recurrence">;

const MANUAL_FIELDS: ReadonlySet<string> = new Set<ManualFieldName>(["scheduled", "deadline", "duration", "category", "note", "priority", "recurrence"]);
/** A chip of these kinds stands for the manual field of the same name. */
const isManualField = (kind: Chip["kind"]): kind is ManualFieldName => MANUAL_FIELDS.has(kind);

export class QuickAddModel {
	input = "";
	decisions: SpanDecision[] = [];
	result: ParseResult;
	/** Fields the user set by hand. The parser only suggests them. */
	readonly manual = new Set<ParsedField>();
	/** The manual values; only the fields in `manual` are used. */
	vals = {
		date: "",
		time: "",
		deadline: "",
		duration: "",
		categoryId: null as ID | null,
		notePath: null as string | null,
		priority: 0 as Priority,
		/** The repeat picked by hand; null (with "recurrence" in `manual`) is an explicit "Never". */
		repeat: null as RepeatChoice | null,
	};
	/** Manually chosen tags; null means "the preset's tags". */
	tagKeys: string[] | null = null;
	/** The tags the picked tags' pills were last drawn with, to name a tag that is gone as its pill did. */
	private shownTags: ReadonlyMap<string, Tag> | null = null;
	/** The "Pick it again" message while it shows, so picking tags clears it and nothing else. */
	private goneTagsMessage: string | null = null;
	urgent = false;
	important = false;
	message: string | null = null;
	saving = false;
	/** The chip whose picker or editor is open, and whether choosing should also save. */
	openChipId: string | null = null;
	saveAfterPick = false;
	/** The open popover of the add bar (date popover or more menu), or null. */
	popover: PopoverKind | null = null;
	focus: FocusTarget | null = null;
	focusTick = 0;
	/** Set by the input component: true while the suggester owns Enter, arrows and Escape. */
	suggesterBusy: () => boolean = () => false;
	private justBound = false;

	private disposed = false;

	constructor(
		public env: QuickAddEnv,
		private readonly notify: () => void,
	) {
		this.resetManual();
		this.result = this.parse();
	}

	dispose(): void {
		this.disposed = true;
	}

	/** The parent of a subtask being added, read live so a category change of the parent is seen. */
	get parent(): Task | undefined {
		const id = this.env.preset.parentId;
		return id === undefined ? undefined : this.env.app.store.state.tasks.get(id);
	}

	/** Whether it holds something of the user's: text, or a value that a fresh form with this preset does not have. */
	get hasDraft(): boolean {
		return this.input !== "" || this.valuesKey() !== new QuickAddModel(this.env, () => undefined).valuesKey();
	}

	/** Every value the task would get besides its title, to compare two forms. */
	private valuesKey(): string {
		return JSON.stringify([
			this.dateInputs(),
			this.deadlineInput(),
			this.durationInput(),
			this.repeatValue(),
			this.categoryValue(),
			this.notePathValue(),
			this.priorityValue(),
			this.tagKeysValue().sort(),
			this.urgent,
			this.important,
		]);
	}

	// -- Parsing ------------------------------------------------------------------

	private zone(): string {
		return this.env.app.settings.zone();
	}

	/** The time "Tonight" means, "HH:mm" (settings, default 20:00). */
	eveningTime(): string {
		return this.env.eveningTime?.() ?? "20:00";
	}

	private today(): LocalDate {
		return this.env.app.queryContext().today;
	}

	/** How a typed date is read: the same in the input and in the repeat picker. */
	private dateEnv() {
		return { now: this.env.app.clock.now(), zone: this.zone(), locale: this.env.locale(), eveningTime: this.eveningTime(), weekStart: this.env.app.queryContext().weekStart };
	}

	private parse(): ParseResult {
		const app = this.env.app;
		return parseQuickAdd(this.input, {
			...this.dateEnv(),
			categories: app.categories.list().map((c) => ({ id: c.id, name: c.name })),
			sections: [...app.store.state.sections.values()].map((x) => ({ id: x.id, categoryId: x.categoryId, name: x.name })),
			tags: app.tags.list().map((t) => ({ key: t.key, displayName: t.displayName, createdAt: t.createdAt })),
			resolveNote: (t) => this.env.resolveNote(t),
			decisions: this.decisions,
			manual: this.manual,
			// A typed repeat end counts from the date picked by hand, else the preset's (else today).
			...(this.startDate() === null ? {} : { startDate: this.startDate()! }),
			// A typed end over a repeat picked by hand that has its own end is a "Replace repeat end?" suggestion.
			pickedEnd: this.manual.has("recurrence") && this.vals.repeat !== null && this.vals.repeat.end.kind !== "never",
			// A typed end of a repeat picked by hand is checked against that repeat.
			...(this.manual.has("recurrence") && this.vals.repeat !== null ? { pickedRule: this.vals.repeat.rule } : {}),
			// Never picked by hand is no repeat for a typed end: `until Dec 1` is then a deadline.
			pickedNever: this.manual.has("recurrence") && this.vals.repeat === null,
		});
	}

	private startDate(): LocalDate | null {
		// A date cleared by hand saves without one (today is the start), so the preset no longer counts.
		return this.manual.has("scheduled") ? this.vals.date || null : this.presetDate();
	}

	/** Reparses after any change and tells the view. */
	private update(): void {
		if (this.disposed) return;
		this.result = this.parse();
		if (this.openChipId !== null && !this.result.chips.some((c) => c.id === this.openChipId)) {
			this.openChipId = null;
			this.saveAfterPick = false;
		}
		this.notify();
	}

	/** Re-reads categories, tags and notes (they changed elsewhere). */
	refresh(): void {
		// A picked tag renamed or deleted elsewhere leaves the pills, and the message says to pick it again.
		const tags = this.env.app.store.state.tags;
		if (this.tagKeys !== null) {
			const gone = this.tagKeys.filter((k) => !tags.has(k));
			if (gone.length > 0) {
				this.tagKeys = this.tagKeys.filter((k) => tags.has(k));
				// Named as the pill showed it, from the tags it was drawn with.
				const shown = this.shownTags ?? tags;
				const names = gone.map((k) => `"${shown.has(k) ? tagLabel(shown, k) : tagLeaf(k)}"`).join(", ");
				this.message = gone.length === 1 ? `The tag ${names} was renamed or deleted. Pick it again.` : `The tags ${names} were renamed or deleted. Pick them again.`;
				this.goneTagsMessage = this.message;
			}
		}
		this.shownTags = tags;
		this.update();
	}

	setInput(next: string): void {
		if (next === this.input) return;
		this.decisions = rebaseDecisions(this.input, next, this.decisions);
		this.input = next;
		this.message = null;
		this.update();
	}

	chip(id: string): Chip | undefined {
		return this.result.chips.find((c) => c.id === id);
	}

	// -- Decisions ----------------------------------------------------------------

	private decide(d: SpanDecision): void {
		this.decisions = [...this.decisions.filter((x) => x.span.start !== d.span.start || x.span.end !== d.span.end), d];
	}

	requestFocus(target: FocusTarget): void {
		this.focus = target;
		this.focusTick++;
	}

	/**
	 * A value picked by hand for `field`. The hand pick wins again over the typed chips of that field: an earlier "use
	 * it" (accept) of one of them, or a reading chosen or edited on it (a date, a repeat's hour), is forgotten, so the chip
	 * is a "Replace …?" offer again and its text stays in the title (a repeat end belongs to the repeat).
	 */
	private pickManual(field: ManualFieldName): void {
		this.manual.add(field);
		const spans = this.result.chips.filter((c) => (c.kind === "repeatEnd" ? "recurrence" : c.kind) === field).map((c) => c.span);
		const chosen = (d: SpanDecision): boolean => d.kind === "accept" || d.kind === "date" || d.kind === "rule";
		this.decisions = this.decisions.filter((d) => !chosen(d) || !spans.some((s) => s.start === d.span.start && s.end === d.span.end));
	}

	private clearManual(field: ManualFieldName): void {
		if (field === "category" && this.parent !== undefined) return; // fixed by the parent task
		this.manual.delete(field);
		if (field === "scheduled") {
			this.vals.date = "";
			this.vals.time = "";
		} else if (field === "deadline") this.vals.deadline = "";
		else if (field === "duration") this.vals.duration = "";
		else if (field === "category") this.vals.categoryId = null;
		else if (field === "priority") this.vals.priority = 0;
		else if (field === "recurrence") this.vals.repeat = null;
		else this.vals.notePath = null;
	}

	/**
	 * A choice from the suggester: a bound category, tag or note. The suggester dispatches `input` first.
	 * `win` is the input's window, so the timer runs in a pop-out window too.
	 */
	bind(d: SpanDecision, win: Pick<Window, "setTimeout"> = window): void {
		this.decide(d);
		if (d.kind === "category") this.clearManual("category");
		else if (d.kind === "note") this.clearManual("note");
		this.justBound = true;
		win.setTimeout(() => {
			this.justBound = false;
		}, 0);
		this.update();
	}

	/** True while Enter belongs to the suggester (it may have closed in this same key press). */
	inSuggester(): boolean {
		return this.justBound || this.suggesterBusy();
	}

	/** Keeps the chip's text as plain title text. */
	dismiss(chip: Chip): void {
		const index = this.result.chips.findIndex((c) => c.id === chip.id);
		const rest = this.result.chips.filter((c) => c.id !== chip.id);
		const next = rest[Math.min(index, rest.length - 1)];
		this.decide({ span: chip.span, text: chip.text, kind: "literal" });
		this.closePanel();
		this.requestFocus(next === undefined ? { kind: "input" } : { kind: "chip", id: next.id });
		this.update();
	}

	/**
	 * The date popover's Clear: removes the manual date, time, deadline, duration and repeat, and keeps
	 * the text of any applied typed date, deadline, duration or repeat chip literal (like x on the chip). A repeat end
	 * goes with its repeat whatever its status (invalid, waiting), so it never comes back as a deadline on its own.
	 * Focus stays where it is.
	 */
	clearDateFields(): void {
		for (const chip of this.result.chips) {
			const dated = chip.kind === "scheduled" || chip.kind === "deadline" || chip.kind === "duration" || chip.kind === "recurrence";
			if (chip.kind === "repeatEnd" || (dated && chip.status === "applied")) this.decide({ span: chip.span, text: chip.text, kind: "literal" });
		}
		for (const field of ["scheduled", "deadline", "duration", "recurrence"] as const) this.clearManual(field);
		this.update();
	}

	/** Applies a suggestion, replacing a manual value. */
	accept(chip: Chip): void {
		if (this.isFixedCategory(chip)) return;
		this.decide({ span: chip.span, text: chip.text, kind: "accept" });
		// A typed repeat end belongs to the typed repeat: using it brings that repeat back over one picked by hand. Without a
		// typed repeat it only replaces the picked repeat's end (repeatValue), so the picked repeat stays.
		const field = chip.kind !== "repeatEnd" ? chip.kind : this.result.chips.some((c) => c.kind === "recurrence") ? "recurrence" : null;
		if (field !== null && isManualField(field)) this.clearManual(field);
		this.requestFocus({ kind: "chip", id: chip.id });
		this.update();
	}

	/** A chosen alternative or an edited date or time for a date chip. Opened by Enter on a blocking choice, the pick saves. */
	setChipDate(chip: Chip, value: DateSpec): void {
		const save = this.saveAfterPick && this.openChipId === chip.id;
		this.decide({ span: chip.span, text: chip.text, kind: "date", value });
		if (isManualField(chip.kind)) this.clearManual(chip.kind);
		this.closePanel();
		this.requestFocus({ kind: "chip", id: chip.id });
		this.update();
		if (save) void this.submit();
	}

	/**
	 * The chosen reading of a typed repeat's bare hour ("09:00" or "21:00"): like a chosen date, it replaces a manual
	 * repeat. The choice blocks saving, so Enter opens it and the pick saves.
	 */
	setChipRule(chip: Chip, rule: RepeatRule): void {
		const save = this.saveAfterPick && this.openChipId === chip.id;
		this.decide({ span: chip.span, text: chip.text, kind: "rule", rule });
		this.clearManual("recurrence");
		this.closePanel();
		this.requestFocus({ kind: "chip", id: chip.id });
		this.update();
		if (save) void this.submit();
	}

	/** The picker of an unresolved category chip. */
	pickCategory(chip: Chip, categoryId: ID): void {
		this.decide({ span: chip.span, text: chip.text, kind: "category", categoryId });
		this.clearManual("category");
		this.afterPick(chip);
	}

	/** The picker of a collision chip. */
	pickNote(chip: Chip, path: string): void {
		this.decide({ span: chip.span, text: chip.text, kind: "note", path });
		this.clearManual("note");
		this.afterPick(chip);
	}

	private afterPick(chip: Chip): void {
		const save = this.saveAfterPick;
		this.openChipId = null;
		this.saveAfterPick = false;
		this.requestFocus({ kind: "chip", id: chip.id });
		this.update();
		// The second Enter applies the choice and saves.
		if (save) void this.submit();
	}

	/** The category an unresolved chip's picker starts on: the manual category, else Inbox. */
	pickerCategory(): ID {
		return this.manual.has("category") && this.vals.categoryId !== null ? this.vals.categoryId : INBOX_ID;
	}

	/** Subtasks always stay in the parent's category. */
	isFixedCategory(chip: Chip): boolean {
		return chip.kind === "category" && this.parent !== undefined;
	}

	/** The notice shown with a chip (the parser's, adjusted for a subtask's fixed category). */
	noticeFor(chip: Chip): string | undefined {
		if (this.isFixedCategory(chip) && (chip.status === "suggestion" || chip.status === "unresolved" || chip.status === "invalid")) return SUBTASK_LIST_TEXT;
		return chip.notice;
	}

	// -- Pickers ------------------------------------------------------------------

	panelKind(chip: Chip): PanelKind | null {
		if (chip.status === "choice") return "alternatives";
		if (chip.status === "unresolved") return this.isFixedCategory(chip) ? null : "categories";
		if (chip.status === "collision") return "candidates";
		if (chip.status === "applied" && (chip.kind === "scheduled" || chip.kind === "deadline")) return "edit";
		return null;
	}

	/** Enter or click on a chip: accept, open its picker or editor, or do nothing. */
	activate(chip: Chip): void {
		if (this.panelKind(chip) !== null) {
			this.openChipId = chip.id;
			this.saveAfterPick = false;
			this.requestFocus({ kind: "panel" });
			this.notify();
		} else if (chip.status === "suggestion") {
			this.accept(chip);
		}
	}

	/** Closes an open picker. Returns whether there was one (so Escape does not also close the form). */
	closePanel(): boolean {
		if (this.openChipId === null) return false;
		const id = this.openChipId;
		this.openChipId = null;
		this.saveAfterPick = false;
		if (!this.disposed) {
			this.requestFocus({ kind: "chip", id });
			this.notify();
		}
		return true;
	}

	// -- Popovers ------------------------------------------------------------------

	/** The bar's tool buttons: opens that popover, or closes it when it is the open one. */
	togglePopover(kind: PopoverKind): void {
		if (this.popover === kind) {
			this.closePopover(true);
			return;
		}
		this.popover = kind;
		this.openChipId = null;
		this.saveAfterPick = false;
		this.notify();
	}

	/**
	 * Closes the open popover. Returns whether there was one, so Escape in the modal or the view
	 * closes only the popover. `refocus` puts focus back on its tool button.
	 */
	closePopover(refocus: boolean): boolean {
		if (this.popover === null) return false;
		const tool = this.popover;
		this.popover = null;
		if (!this.disposed) {
			if (refocus) this.requestFocus({ kind: "tool", tool });
			this.notify();
		}
		return true;
	}

	/** Drops a manual value, so the text or the preset applies again (the pills' remove button). */
	revertManual(field: ManualFieldName): void {
		this.clearManual(field);
		this.update();
	}

	// -- Manual fields -------------------------------------------------------------

	private presetDate(): LocalDate | null {
		return this.env.preset.date ?? null;
	}

	/** The date and time input values: the manual ones, else what the text or the preset gives. */
	dateInputs(): DateInputs {
		if (this.manual.has("scheduled")) return { date: this.vals.date, time: this.vals.time };
		const parsed = this.result.fields.scheduled;
		if (parsed !== undefined) return specInputs(parsed, this.zone());
		return { date: this.presetDate() ?? "", time: "" };
	}

	/** The date the task will get, or the start of its repeat. */
	private scheduledValue(): DateSpec | null {
		if (this.manual.has("scheduled")) return specFromInputs(this.vals.date, this.vals.time, this.zone());
		const preset = this.presetDate();
		return this.result.fields.scheduled ?? (preset === null ? null : { kind: "date", date: preset });
	}

	deadlineInput(): string {
		if (this.manual.has("deadline")) return this.vals.deadline;
		const parsed = this.result.fields.deadline;
		return parsed === undefined ? "" : specInputs(parsed, this.zone()).date;
	}

	durationInput(): string {
		if (this.manual.has("duration")) return this.vals.duration;
		const parsed = this.result.fields.plannedDurationMin;
		return parsed === undefined ? "" : String(parsed);
	}

	/**
	 * The repeat the task will get. A manual choice (the date popover, All fields; null is an explicit
	 * "Never") wins; otherwise the typed `every …` chip when it is applied; otherwise none. A typed chip has no
	 * end and no date of its own: the service makes the scheduled date, or today, the anchor.
	 */
	repeatValue(): RepeatChoice | null {
		const typedEnd = this.result.fields.recurrenceEnd;
		if (this.manual.has("recurrence")) {
			// A typed end (`until Dec 1`) ends a repeat picked by hand: at once when it has no end of its own, else once
			// the "Replace repeat end?" suggestion is used (the parser applies the chip only then).
			const picked = this.vals.repeat;
			return picked !== null && typedEnd !== undefined ? { rule: picked.rule, end: typedEnd } : picked;
		}
		const parsed = this.result.fields.recurrence;
		return parsed === undefined ? null : { rule: parsed, end: typedEnd ?? NEVER_END };
	}

	/**
	 * The repeat the task would be saved with, or null when it would not repeat: as the form stands, or with `choice` picked
	 * by hand. This is the one answer to when a repeat starts and ends here. Picking a repeat makes Quick Add read the text
	 * again, and a typed date or end may then mean something else ("oct 20 until dec 1" is only offered), so `choice` is
	 * read on a copy of the form with that pick, and the service that saves it makes the repeat. `problem`: why it would not
	 * be saved.
	 */
	private savedRepeat(choice?: RepeatChoice): { repeat: Repeat; problem: string | null } | null {
		const form = choice === undefined ? this : this.withRepeat(choice);
		const value = form.repeatValue();
		if (value === null) return null;
		// A typed date whose hour is still asked for has its day.
		const day = choiceDay(form.result.chips, this.zone());
		const { repeat, problem } = this.env.app.tasks.previewRepeat(day === undefined ? form.scheduledValue() : { kind: "date", date: day }, value);
		return { repeat, problem: form.refusedEnd()?.notice ?? problem };
	}

	/** The form as it would be with `choice` picked by hand, or with `chip` used. */
	private withRepeat(step: RepeatChoice | Chip): QuickAddModel {
		const copy = new QuickAddModel(this.env, () => undefined);
		copy.input = this.input;
		copy.decisions = this.decisions;
		for (const field of this.manual) copy.manual.add(field);
		copy.vals = { ...this.vals };
		copy.result = this.result;
		if ("span" in step) copy.accept(step);
		else copy.setRepeat(step);
		return copy;
	}

	/** The chip of a typed end that leaves the repeat no date: saving waits until it is changed. */
	private refusedEnd(): Chip | undefined {
		return this.result.chips.find((c) => c.kind === "repeatEnd" && c.status === "invalid");
	}

	/** The Repeat row, field and pill: "every Fri · ends Dec 1", or "Never". */
	repeatText(): string {
		const today = this.today();
		return repeatLine(this.repeatValue(), this.repeatStart() ?? today, today);
	}

	/** The first date of the repeat as the form stands. */
	private repeatStart(): LocalDate | undefined {
		const saved = this.savedRepeat();
		return saved === null ? undefined : dateSpecWallDate(saved.repeat.start);
	}

	/** The first date of the repeat a chip stands for: the one that is saved, or would be once the chip is used. */
	chipRepeatStart(chip: Chip): LocalDate | undefined {
		return (chip.status === "applied" ? this : this.withRepeat(chip)).repeatStart();
	}

	/**
	 * What the repeat picker needs besides the repeat. A preset names the day a repeat picked now would start on, and the
	 * editor opens with the end the text gives it.
	 */
	repeatEnv(): Pick<PickerEnv, "anchor" | "today" | "end" | "datesOf" | "readDate"> {
		const picked = this.withRepeat({ rule: plainRule("weekly"), end: NEVER_END });
		return {
			anchor: picked.repeatStart()!,
			today: this.today(),
			end: picked.refusedEnd()?.end ?? picked.repeatValue()!.end,
			datesOf: (choice, n) => {
				const { repeat, problem } = this.savedRepeat(choice)!;
				return problem ?? datesAhead(repeat, repeat.start, n, this.env.app.recurrence.moment());
			},
			readDate: (text) => readDateText(text, this.dateEnv()),
		};
	}

	categoryValue(): ID {
		if (this.parent !== undefined) return this.parent.categoryId;
		if (this.manual.has("category") && this.vals.categoryId !== null) return this.vals.categoryId;
		return this.result.fields.categoryId ?? this.env.preset.categoryId ?? INBOX_ID;
	}

	/**
	 * The section the task goes to: a typed `@list/section` while its list is the task's, else the preset's. Null for a
	 * subtask (it follows its parent).
	 */
	private sectionValue(): ID | null {
		const { categoryId, sectionId } = this.result.fields;
		if (this.parent !== undefined) return null;
		if (sectionId !== undefined && this.categoryValue() === categoryId) return sectionId;
		return this.presetSectionId();
	}

	/** The preset section, or null when the task goes to another list or is a subtask (it follows its parent). */
	private presetSectionId(): ID | null {
		const { sectionId, categoryId } = this.env.preset;
		if (sectionId === undefined || sectionId === null || this.parent !== undefined) return null;
		return this.categoryValue() === categoryId ? sectionId : null;
	}

	notePathValue(): string | null {
		if (this.manual.has("note")) return this.vals.notePath;
		return this.result.fields.notePath ?? null;
	}

	/**
	 * The priority the task will get. A manual value (the more menu, including an explicit
	 * "none") wins; otherwise the last applied typed token; otherwise none. Same shape as
	 * `durationInput`/`categoryValue`.
	 */
	priorityValue(): Priority {
		if (this.manual.has("priority")) return this.vals.priority;
		return this.result.fields.priority ?? 0;
	}

	tagKeysValue(): string[] {
		const tags = this.env.app.store.state.tags;
		// A tag renamed or deleted while the form was open drops out, so the save does not refuse the task.
		return (this.tagKeys ?? this.env.preset.tagKeys ?? []).filter((k) => tags.has(k));
	}

	setDate(date: string): void {
		const before = this.dateInputs();
		this.pickManual("scheduled");
		this.vals.date = date;
		this.vals.time = date === "" ? "" : before.time;
		if (date === "" && this.presetDate() === null) this.manual.delete("scheduled");
		this.update();
	}

	setTime(time: string): void {
		const before = this.dateInputs();
		this.pickManual("scheduled");
		this.vals.date = before.date;
		this.vals.time = time;
		this.update();
	}

	setDeadline(date: string): void {
		this.vals.deadline = date;
		if (date === "") this.manual.delete("deadline");
		else this.pickManual("deadline");
		this.update();
	}

	/**
	 * The picker's choice (null = Never). It behaves like a manual date: a typed `every …` becomes a
	 * "Replace repeat?" suggestion instead of overriding it. Never with nothing typed to override is not a
	 * choice at all, so a later typed `every …` still applies. An end the text itself gives stays the text's, so the
	 * typed `until …` keeps applying and stays out of the title.
	 */
	setRepeat(choice: RepeatChoice | null): void {
		if (choice === null && !this.result.chips.some((c) => c.kind === "recurrence")) {
			this.manual.delete("recurrence");
			this.vals.repeat = null;
		} else {
			const open = choice === null || choice.end.kind === "never" ? null : { rule: choice.rule, end: NEVER_END };
			const isTypedEnd = open !== null && sameChoice(this.withRepeat(open).repeatValue(), choice);
			this.pickManual("recurrence");
			this.vals.repeat = isTypedEnd ? open : choice;
		}
		this.update();
	}

	setDuration(raw: string): void {
		this.vals.duration = raw;
		if (raw === "") this.manual.delete("duration");
		else this.pickManual("duration");
		this.update();
	}

	setCategory(id: ID): void {
		if (this.parent !== undefined) return;
		this.pickManual("category");
		this.vals.categoryId = id;
		this.update();
	}

	setNote(path: string | null): void {
		this.vals.notePath = path;
		if (path === null) this.manual.delete("note");
		else this.pickManual("note");
		this.update();
	}

	/**
	 * Links the note picked in a dialog of its own (`pick`, null when cancelled), over a closed popover. What opened it is
	 * gone by then, so the focus the dialog gives back goes to the more button, unless something has it.
	 */
	async linkPickedNote(pick: () => Promise<string | null>): Promise<void> {
		this.closePopover(false);
		const path = await pick();
		if (this.disposed) return;
		this.requestFocus({ kind: "tool", tool: "more", ifLost: true });
		if (path === null) this.notify();
		else this.setNote(path);
	}

	/**
	 * The more menu's priority pick. It behaves like a manual date: the value is manual, so a
	 * typed `!n` becomes a "Replace priority?" suggestion instead of overriding it, and accepting
	 * that chip clears the manual value. Choosing none is also a manual choice. The manual value
	 * lasts until the form is reset, a typed token is accepted, or the next setPriority.
	 */
	setPriority(priority: Priority): void {
		if (!isPriority(priority)) throw new RangeError("Priority must be 0, 1, 2 or 3");
		this.pickManual("priority");
		this.vals.priority = priority;
		this.update();
	}

	setTags(keys: string[]): void {
		this.tagKeys = keys;
		this.shownTags = this.env.app.store.state.tags;
		// Picking tags again answers "Pick it again"; any other message stays.
		if (this.goneTagsMessage !== null && this.message === this.goneTagsMessage) this.message = null;
		this.goneTagsMessage = null;
		this.notify();
	}

	setFlag(flag: "urgent" | "important", value: boolean): void {
		this[flag] = value;
		this.notify();
	}

	private resetManual(): void {
		this.manual.clear();
		this.vals = { date: "", time: "", deadline: "", duration: "", categoryId: null, notePath: null, priority: 0, repeat: null };
		this.tagKeys = null;
		this.goneTagsMessage = null;
		this.urgent = this.env.preset.urgent ?? false;
		this.important = this.env.preset.important ?? false;
		if (this.parent !== undefined) {
			this.manual.add("category");
			this.vals.categoryId = this.parent.categoryId;
		}
	}

	/**
	 * After a save with "keep open": back to an empty form, keeping only the preset. `typed` is text typed while the task
	 * was saving: it stays, with its decisions, for the next task.
	 */
	reset(typed?: { input: string; decisions: SpanDecision[] }): void {
		this.input = typed?.input ?? "";
		this.decisions = typed?.decisions ?? [];
		this.message = null;
		this.openChipId = null;
		this.saveAfterPick = false;
		this.popover = null;
		this.resetManual();
		this.requestFocus({ kind: "input" });
		this.update();
	}

	// -- Saving -------------------------------------------------------------------

	/**
	 * Enter in the input or a field. With an unresolved category it does not save: it opens
	 * that chip's picker with Inbox preselected, and choosing there saves.
	 */
	requestSave(): Promise<SubmitOutcome> {
		if (this.inSuggester()) return Promise.resolve("busy");
		return this.submit();
	}

	async submit(): Promise<SubmitOutcome> {
		if (this.saving) return "busy";
		if (this.input.trim() === "") {
			this.message = "A task needs a title.";
			this.requestFocus({ kind: "input" });
			this.notify();
			return "invalid";
		}
		// A subtask's category is fixed by its parent, so an unknown category stays literal text and never blocks.
		const blocking = this.result.chips.find((c) => this.result.blocking.includes(c.id) && !this.isFixedCategory(c));
		if (blocking?.status === "invalid") {
			// An invalid repeat end or an unknown section: its notice says why, and saving waits until it is fixed or dismissed.
			this.message = blocking.notice ?? null;
			this.requestFocus({ kind: "chip", id: blocking.id });
			this.notify();
			return "invalid";
		}
		if (blocking !== undefined) {
			this.openChipId = blocking.id;
			this.saveAfterPick = true;
			this.requestFocus({ kind: "panel" });
			this.notify();
			return "blocked";
		}
		const minutes = this.manual.has("duration") ? this.manualDuration() : (this.result.fields.plannedDurationMin ?? null);
		if (minutes === "invalid") {
			this.message = DURATION_RANGE_MESSAGE;
			this.notify();
			return "invalid";
		}
		const f = this.result.fields;
		const scheduled = this.scheduledValue();
		const typedDeadline = this.manual.has("deadline") ? specFromInputs(this.vals.deadline, "", this.zone()) : (f.deadline ?? null);
		const repeat = this.repeatValue();
		// A subtask does not repeat: say so here, before the write.
		if (repeat !== null && this.parent !== undefined) {
			this.message = SUBTASK_REPEAT_TEXT;
			this.notify();
			return "invalid";
		}
		// A repeating task has no deadline: the task saves as repeating without it, and the notice says so.
		const deadlineDropped = repeat !== null && typedDeadline !== null;
		const deadline = deadlineDropped ? null : typedDeadline;
		const manualTags = this.tagKeysValue();
		// The input stays editable while the task saves: what follows reads the text that was saved.
		const submitted = this.input;
		const result = this.result;
		this.saving = true;
		this.notify();
		try {
			const { task, warnings } = await this.env.app.tasks.create({
				title: result.title,
				categoryId: this.categoryValue(),
				parentId: this.parent?.id ?? null,
				// A typed section wins; the preset's only holds while the task stays in the preset's list (a typed @list leaves it).
				sectionId: this.sectionValue(),
				tagKeys: [...new Set([...manualTags, ...f.tagKeys])],
				newTags: f.newTags,
				scheduled,
				deadline,
				plannedDurationMin: minutes,
				urgent: this.urgent,
				important: this.important,
				priority: this.priorityValue(),
				notePath: this.notePathValue(),
				...(repeat === null ? {} : { repeat: { rule: repeat.rule, end: repeat.end } }),
			});
			// The parser already moved a time out of a DST gap; `create` sees a valid time.
			const chipWarnings = result.chips.flatMap((c) =>
				c.status === "applied" && c.warning !== undefined && !(deadlineDropped && c.kind === "deadline") ? [c.warning] : [],
			);
			const texts = [...chipWarnings, ...warnings].map((w) => DST_WARNING_TEXT[w]);
			if (deadlineDropped) texts.push(DEADLINE_CLEARED_TEXT);
			if (result.titleFallback) texts.push(TITLE_FALLBACK_TEXT);
			this.env.onSaved(task.title, [...new Set(texts)]);
			// Text typed during the save is kept for the next task: the field clears, or the window closes, only when it
			// still holds the saved text.
			if (this.input !== submitted) this.reset({ input: this.input, decisions: this.decisions });
			else if (this.env.keepOpen()) this.reset();
			else this.env.onClose();
			return "saved";
		} catch (err) {
			this.env.onError(err);
			return "error";
		} finally {
			this.saving = false;
			this.notify();
		}
	}

	private manualDuration(): number | "invalid" {
		return durationMinutesOf(this.vals.duration) ?? "invalid";
	}
}
