import { browser } from "@wdio/globals";
import {
	checkinHabit,
	completeOccurrence,
	completeTask,
	createCategory,
	createHabit,
	createRepeating,
	createSectionDirect,
	createTag,
	createTask,
	flush,
	freshDatabase,
	orderTasks,
	seedFocusSession,
	setFixedClock,
	setPluginSetting,
	writeNote,
} from "../helpers";

export const SCREENSHOT_NOW = "2026-10-06T10:20:00.000Z";
const SCREENSHOT_TODAY = "2026-10-06";
const SCREENSHOT_ZONE = "UTC";
const SCREENSHOT_DB_PATH = "Logwell.cpbase";
export const QUICK_ADD_SAMPLE_TEXT = "Call the vet tomorrow 4pm @Home #calls !1";

export const BLOCK_DASHBOARD_NOTE = "Notes/Autumn planning.md";
export const BLOCK_MEETING_NOTE = "Notes/Weekly check-in.md";
export const BLOCK_ERROR_NOTE = "Notes/Block error.md";
const REPORT_NOTE = "Task notes/Quarterly report.md";

export interface SeededIds {
	lists: {
		work: string;
		personal: string;
		home: string;
		health: string;
		learning: string;
	};
	tasks: {
		report: string;
		waterPlants: string;
	};
	matrixKeep: string[];
}

const dateOnly = (date: string) => ({ kind: "date", date });
const atTime = (date: string, time: string) => ({ kind: "datetime", local: `${date}T${time}`, tz: SCREENSHOT_ZONE });

function focusRecord(
	id: string,
	setId: string,
	setRounds: number,
	setRound: number,
	taskId: string,
	taskTitleSnapshot: string,
	start: string,
	end: string,
	plannedSec: number,
): Record<string, unknown> {
	return {
		id,
		deviceId: "d-screenshots",
		taskId,
		taskTitleSnapshot,
		plannedSec,
		status: "completed",
		segments: [{ start, end }],
		unobserved: [],
		splitFrom: null,
		setId,
		setRounds,
		setRound,
		startedAt: start,
		endedAt: end,
		finalizedAt: end,
	};
}

/**
 * Seeds one cohesive, deterministic dataset for screenshots at
 * Tuesday, 6 October 2026, 10:20 UTC in `Logwell.cpbase`.
 * Habits are seeded separately via `seedScreenshotHabits()` so Today can be
 * captured both without and with the habits strip.
 */
export async function seedScreenshotData(): Promise<SeededIds> {
	await freshDatabase({ vault: true, dbPath: SCREENSHOT_DB_PATH });

	await setPluginSetting("timeZone", SCREENSHOT_ZONE);
	await setPluginSetting("weekStart", "MO");
	await setPluginSetting("dateLocale", "en");
	await setPluginSetting("eveningTime", "20:00");
	await setPluginSetting("upcomingDays", 14);
	await setPluginSetting("accent", "theme");
	await setPluginSetting("keepQuickAddOpen", false);

	// Description note omits the H1 heading because the details card already prints the note title.
	await writeNote(
		REPORT_NOTE,
		[
			"## Goals",
			"",
			"- Keep the summary to one page",
			"- Confirm travel and office figures",
			"",
			"## Steps",
			"",
			"1. Gather monthly figures",
			"2. Check travel expenses",
			"3. Write summary page",
			"",
		].join("\n"),
	);

	await writeNote(
		BLOCK_DASHBOARD_NOTE,
		[
			"# Autumn planning",
			"",
			"Goals for this week and the open work.",
			"",
			"## Open tasks",
			"",
			"```logwell",
			"list: Work",
			"section: Planning",
			"scheduled: this week",
			"```",
			"",
			"Next review on Friday.",
			"",
		].join("\n"),
	);

	await writeNote(
		BLOCK_MEETING_NOTE,
		[
			"# Weekly check-in",
			"",
			"Agreed to move the print deadline to Friday.",
			"",
			"## Action items",
			"",
			"```logwell",
			"linked: this note",
			"```",
			"",
			"Next check-in on Monday.",
			"",
		].join("\n"),
	);

	await writeNote(
		BLOCK_ERROR_NOTE,
		[
			"# Autumn planning",
			"",
			"Goals for this week and the open work.",
			"",
			"## Open tasks",
			"",
			"```logwell",
			"list: Wrok",
			"due: this week",
			"```",
			"",
			"Next review on Friday.",
			"",
		].join("\n"),
	);

	// Seed lists, sections, and tags on Sep 20 so timestamps stay deterministic.
	await setFixedClock("2026-09-20T08:00:00.000Z");

	const work = await createCategory("Work", "briefcase", "blue");
	const personal = await createCategory("Personal", "star", "purple");
	const home = await createCategory("Home", "home", "orange");
	const health = await createCategory("Health", "heart", "red");
	const learning = await createCategory("Learning", "book-open", "green");

	// Work sections (docs board: 4 columns — No section, Planning, In progress, Review).
	const planning = await createSectionDirect(work, "Planning");
	const inProgress = await createSectionDirect(work, "In progress");
	const review = await createSectionDirect(work, "Review");

	// Home sections (showcase board: 3 columns — No section, House, Garden).
	const house = await createSectionDirect(home, "House");
	const gardenSec = await createSectionDirect(home, "Garden");

	const errands = await createTag("Errands", "orange");
	const calls = await createTag("Calls", "cyan");
	const tagHome = await createTag("Home", "green");
	const garden = await createTag("Home/Garden", "yellow");
	const bills = await createTag("Home/Bills", "red");
	const reading = await createTag("Reading", "purple");

	// Repeating task anchored on Tuesday Sep 29 with two completed occurrences so Oct 6 is current.
	await setFixedClock("2026-09-29T08:00:00.000Z");
	const waterPlants = await createRepeating(
		"Water plants",
		{
			freq: "weekly",
			interval: 1,
			weekdays: ["TU", "FR"],
			monthly: null,
			afterCompletion: false,
			time: null,
			tz: null,
		},
		{
			categoryId: home,
			sectionId: gardenSec,
			scheduled: dateOnly("2026-09-29"),
			tagKeys: [garden],
		},
	);
	await completeOccurrence(waterPlants, "2026-09-29");
	await setFixedClock("2026-10-02T09:00:00.000Z");
	await completeOccurrence(waterPlants, "2026-10-02");

	// Eight completed tasks across Oct 3–6 morning (newest first in Completed view).
	const completedSeed: { when: string; title: string; extra: Record<string, unknown> }[] = [
		{ when: "2026-10-03T11:00:00.000Z", title: "Buy potting soil", extra: { categoryId: home, sectionId: gardenSec, scheduled: dateOnly("2026-10-03"), tagKeys: [garden] } },
		{ when: "2026-10-03T16:45:00.000Z", title: "Return library books", extra: { categoryId: personal, scheduled: dateOnly("2026-10-03"), tagKeys: [errands] } },
		{ when: "2026-10-04T10:20:00.000Z", title: "Clean balcony windows", extra: { categoryId: home, sectionId: house, scheduled: dateOnly("2026-10-04"), tagKeys: [tagHome] } },
		{ when: "2026-10-04T15:00:00.000Z", title: "Book eye checkup", extra: { categoryId: health, scheduled: dateOnly("2026-10-04"), tagKeys: [calls] } },
		{ when: "2026-10-05T11:40:00.000Z", title: "Order printer paper", extra: { categoryId: work, sectionId: planning, scheduled: dateOnly("2026-10-05") } },
		{ when: "2026-10-05T16:10:00.000Z", title: "Pay water bill", extra: { categoryId: home, sectionId: house, scheduled: dateOnly("2026-10-05"), tagKeys: [bills] } },
		{ when: "2026-10-06T08:30:00.000Z", title: "Drop off dry cleaning", extra: { categoryId: personal, scheduled: dateOnly(SCREENSHOT_TODAY), tagKeys: [errands] } },
		{ when: "2026-10-06T09:15:00.000Z", title: "Confirm venue booking", extra: { categoryId: work, sectionId: planning, scheduled: dateOnly(SCREENSHOT_TODAY), tagKeys: [calls] } },
	];
	for (const item of completedSeed) {
		await setFixedClock(item.when);
		const tid = await createTask(item.title, item.extra);
		await completeTask(tid, { includeSubtasks: true });
	}

	await setFixedClock("2026-10-06T09:30:00.000Z");

	// Overdue (2)
	const invoice = await createTask("Print shop invoice", {
		categoryId: work,
		sectionId: review,
		scheduled: dateOnly("2026-10-04"),
		priority: 1,
		urgent: true,
		important: true,
	});
	const libraryCard = await createTask("Renew library card", {
		categoryId: personal,
		scheduled: dateOnly("2026-10-05"),
		priority: 2,
		urgent: true,
		tagKeys: [errands],
	});

	// Today (6 including repeating "Water plants" above).
	// Quarterly report runs 09:30–11:30 so the 10:20 "now" line sits below its title.
	// All subtasks stay open so Work board and sidebar counts match exactly.
	const report = await createTask("Quarterly report", {
		categoryId: work,
		sectionId: inProgress,
		scheduled: atTime(SCREENSHOT_TODAY, "09:30"),
		deadline: dateOnly("2026-10-09"),
		plannedDurationMin: 120,
		priority: 1,
		urgent: true,
		important: true,
		notePath: REPORT_NOTE,
	});
	await createTask("Gather monthly figures", { parentId: report });
	await createTask("Check travel expenses", { parentId: report });
	await createTask("Write summary page", { parentId: report });

	const callBank = await createTask("Call the bank", {
		categoryId: personal,
		scheduled: atTime(SCREENSHOT_TODAY, "15:00"),
		plannedDurationMin: 30,
		priority: 1,
		urgent: true,
		important: true,
		tagKeys: [calls],
	});
	const readChapter = await createTask("Read chapter 3", {
		categoryId: learning,
		scheduled: atTime(SCREENSHOT_TODAY, "19:00"),
		plannedDurationMin: 45,
		priority: 3,
		important: true,
		tagKeys: [reading],
	});
	const groceries = await createTask("Buy groceries", {
		categoryId: home,
		scheduled: dateOnly(SCREENSHOT_TODAY),
		plannedDurationMin: 45,
		priority: 2,
		urgent: true,
		tagKeys: [errands],
	});
	const electricityBill = await createTask("Electricity bill", {
		categoryId: home,
		sectionId: house,
		scheduled: dateOnly(SCREENSHOT_TODAY),
		deadline: dateOnly("2026-10-08"),
		priority: 1,
		urgent: true,
		important: true,
		tagKeys: [bills],
	});

	// Wednesday Oct 7
	const annualBudget = await createTask("Annual budget", {
		categoryId: work,
		sectionId: planning,
		scheduled: atTime("2026-10-07", "09:30"),
		plannedDurationMin: 60,
		priority: 1,
		urgent: true,
		important: true,
	});
	const teamSlides = await createTask("Team slides", {
		categoryId: work,
		sectionId: planning,
		scheduled: atTime("2026-10-07", "11:00"),
		plannedDurationMin: 45,
		priority: 1,
		important: true,
	});
	await createTask("Draft slide outline", { parentId: teamSlides });
	await createTask("Collect monthly totals", { parentId: teamSlides });
	const dentist = await createTask("Book dentist", {
		categoryId: health,
		scheduled: atTime("2026-10-07", "12:30"),
		plannedDurationMin: 15,
		priority: 2,
		important: true,
		tagKeys: [calls],
	});
	const parcel = await createTask("Pick up parcel", {
		categoryId: personal,
		scheduled: atTime("2026-10-07", "14:00"),
		plannedDurationMin: 30,
		priority: 2,
		urgent: true,
		tagKeys: [errands],
	});
	const jog = await createTask("Evening jog", {
		categoryId: health,
		scheduled: atTime("2026-10-07", "18:00"),
		plannedDurationMin: 45,
		priority: 3,
		important: true,
	});
	const meetingNotes = await createTask("Meeting notes", {
		scheduled: dateOnly("2026-10-07"),
		priority: 2,
		notePath: BLOCK_MEETING_NOTE,
	});

	// Thursday Oct 8
	const autumnNewsletter = await createTask("Autumn newsletter", {
		categoryId: work,
		sectionId: inProgress,
		scheduled: atTime("2026-10-08", "10:00"),
		plannedDurationMin: 90,
		priority: 2,
		important: true,
	});
	const carService = await createTask("Book car service", {
		categoryId: home,
		sectionId: house,
		scheduled: atTime("2026-10-08", "13:30"),
		plannedDurationMin: 30,
		priority: 2,
		urgent: true,
		tagKeys: [calls],
	});
	const callSupplier = await createTask("Call the supplier", {
		categoryId: work,
		sectionId: planning,
		scheduled: atTime("2026-10-08", "15:00"),
		plannedDurationMin: 30,
		priority: 2,
		urgent: true,
		tagKeys: [calls],
	});
	const spanishLesson = await createTask("Spanish lesson", {
		categoryId: learning,
		scheduled: atTime("2026-10-08", "18:30"),
		plannedDurationMin: 60,
		priority: 3,
		important: true,
	});
	const budgetFollowUp = await createTask("Budget follow-up", {
		scheduled: dateOnly("2026-10-08"),
		priority: 0,
		tagKeys: [calls],
		notePath: BLOCK_MEETING_NOTE,
	});

	// Friday Oct 9
	const supplierContract = await createTask("Supplier contract", {
		categoryId: work,
		sectionId: review,
		scheduled: atTime("2026-10-09", "11:00"),
		plannedDurationMin: 60,
		priority: 1,
		urgent: true,
		important: true,
	});
	const projectSchedule = await createTask("Project schedule", {
		categoryId: work,
		sectionId: planning,
		scheduled: atTime("2026-10-09", "14:00"),
		plannedDurationMin: 30,
		priority: 3,
		important: true,
	});
	const organizePantry = await createTask("Organize pantry", {
		categoryId: home,
		sectionId: house,
		scheduled: dateOnly("2026-10-09"),
		priority: 3,
		tagKeys: [tagHome],
	});

	// Saturday Oct 10
	const farmersMarket = await createTask("Farmers market", {
		categoryId: home,
		scheduled: atTime("2026-10-10", "09:30"),
		plannedDurationMin: 60,
		priority: 3,
		tagKeys: [errands],
	});
	const pruneHerbs = await createTask("Prune herbs", {
		categoryId: home,
		sectionId: gardenSec,
		scheduled: dateOnly("2026-10-10"),
		priority: 0,
		tagKeys: [garden],
	});

	// Order Overdue, Today, and every Upcoming day so times ascend top to bottom.
	await orderTasks([
		invoice,
		libraryCard,
		report,
		callBank,
		readChapter,
		groceries,
		electricityBill,
		waterPlants,
		annualBudget,
		teamSlides,
		dentist,
		parcel,
		jog,
		meetingNotes,
		autumnNewsletter,
		carService,
		callSupplier,
		spanishLesson,
		budgetFollowUp,
		supplierContract,
		projectSchedule,
		organizePantry,
		farmersMarket,
		pruneHerbs,
	]);

	// Following week
	await createTask("November plan", {
		categoryId: personal,
		scheduled: atTime("2026-10-12", "10:00"),
		plannedDurationMin: 45,
		priority: 2,
		important: true,
	});
	await createTask("Home insurance", {
		categoryId: personal,
		scheduled: dateOnly("2026-10-13"),
		deadline: dateOnly("2026-10-16"),
		priority: 2,
		important: true,
		tagKeys: [bills],
	});
	await createTask("Project timeline", {
		scheduled: dateOnly("2026-10-14"),
		priority: 3,
		notePath: BLOCK_MEETING_NOTE,
	});

	// Unscheduled Work tasks (No section = 2, In progress +1, Review +1)
	await createTask("Office supplies list", {
		categoryId: work,
		priority: 3,
		urgent: true,
	});
	await createTask("Book meeting room", {
		categoryId: work,
		priority: 2,
		important: true,
	});
	await createTask("Team lunch poll", {
		categoryId: work,
		sectionId: inProgress,
		priority: 3,
		urgent: true,
	});
	await createTask("Proofread brochure", {
		categoryId: work,
		sectionId: review,
		priority: 2,
		important: true,
		tagKeys: [reading],
	});

	// Unscheduled Matrix Q4 ("Neither", >= 2 tasks)
	await createTask("Weekend train fares", { priority: 0 });
	await createTask("Sort travel photos", { categoryId: personal, priority: 3 });
	await createTask("Running shoes", { categoryId: health, priority: 0 });

	// Deterministic Focus history over Oct 3–6.
	const sessions = [
		focusRecord(
			"f0c00000-0000-4000-8000-000000000001",
			"s0c00000-0000-4000-8000-000000000001",
			1,
			1,
			annualBudget,
			"Annual budget",
			"2026-10-03T11:00:00.000Z",
			"2026-10-03T11:30:00.000Z",
			1800,
		),
		focusRecord(
			"f0c00000-0000-4000-8000-000000000002",
			"s0c00000-0000-4000-8000-000000000002",
			2,
			1,
			autumnNewsletter,
			"Autumn newsletter",
			"2026-10-04T14:00:00.000Z",
			"2026-10-04T14:25:00.000Z",
			1500,
		),
		focusRecord(
			"f0c00000-0000-4000-8000-000000000003",
			"s0c00000-0000-4000-8000-000000000002",
			2,
			2,
			autumnNewsletter,
			"Autumn newsletter",
			"2026-10-04T14:30:00.000Z",
			"2026-10-04T14:55:00.000Z",
			1500,
		),
		focusRecord(
			"f0c00000-0000-4000-8000-000000000004",
			"s0c00000-0000-4000-8000-000000000003",
			2,
			1,
			report,
			"Quarterly report",
			"2026-10-05T10:00:00.000Z",
			"2026-10-05T10:25:00.000Z",
			1500,
		),
		focusRecord(
			"f0c00000-0000-4000-8000-000000000005",
			"s0c00000-0000-4000-8000-000000000003",
			2,
			2,
			report,
			"Quarterly report",
			"2026-10-05T10:30:00.000Z",
			"2026-10-05T10:55:00.000Z",
			1500,
		),
		focusRecord(
			"f0c00000-0000-4000-8000-000000000006",
			"s0c00000-0000-4000-8000-000000000004",
			1,
			1,
			readChapter,
			"Read chapter 3",
			"2026-10-05T19:15:00.000Z",
			"2026-10-05T19:40:00.000Z",
			1500,
		),
		focusRecord(
			"f0c00000-0000-4000-8000-000000000007",
			"s0c00000-0000-4000-8000-000000000005",
			2,
			1,
			report,
			"Quarterly report",
			"2026-10-06T08:40:00.000Z",
			"2026-10-06T09:05:00.000Z",
			1500,
		),
		focusRecord(
			"f0c00000-0000-4000-8000-000000000008",
			"s0c00000-0000-4000-8000-000000000005",
			2,
			2,
			report,
			"Quarterly report",
			"2026-10-06T09:10:00.000Z",
			"2026-10-06T09:35:00.000Z",
			1500,
		),
	];
	for (const rec of sessions) await seedFocusSession(rec);

	await setFixedClock(SCREENSHOT_NOW);
	await flush();
	await browser.execute(() => {
		for (const el of Array.from(document.querySelectorAll(".notice"))) el.remove();
	});

	return {
		lists: { work, personal, home, health, learning },
		tasks: { report, waterPlants },
		matrixKeep: [
			// Q1 (Urgent and important, 3)
			invoice,
			report,
			callBank,
			// Q2 (Important, not urgent, 3)
			readChapter,
			teamSlides,
			dentist,
			// Q3 (Urgent, not important, 3 — two groups so showcase fits without clipping)
			groceries,
			parcel,
			carService,
			// Q4 (Neither, 3)
			waterPlants,
			meetingNotes,
			budgetFollowUp,
		],
	};
}

/**
 * Keeps only the specified top-level tasks directly via the store (and removes
 * completed tasks/occurrence records) so Trash stays empty and all four Matrix
 * quadrants show whole rows with no overflow or collapsed Completed toggles.
 */
export async function trimTasksForMatrix(keepIds: string[]): Promise<void> {
	await browser.executeObsidian(async ({ plugins }, keepList) => {
		const keep = new Set<string>(keepList);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const store = (plugins as any).logwell.session.app.store;
		const toRemove: string[] = [];
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		for (const t of store.state.tasks.values() as Iterable<any>) {
			if (!keep.has(t.id)) toRemove.push(t.id as string);
		}
		const occIds = [...(store.state.occurrenceRecords?.keys?.() ?? [])] as string[];
		if (toRemove.length === 0 && occIds.length === 0) return;
		await store.run(
			"Trim matrix screenshot",
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(tx: any) => {
				for (const id of toRemove) tx.remove("tasks", id);
				for (const id of occIds) tx.remove("occurrenceRecords", id);
			},
			{ undoable: false },
		);
	}, keepIds);
	await flush();
}

/**
 * Adds six habits with believable history from Sep 20 and per-day check-in
 * timestamps so no check-in displays "added later".
 */
export async function seedScreenshotHabits(): Promise<void> {
	await setFixedClock("2026-09-20T07:30:00.000Z");

	const walk = await createHabit({
		name: "Walk outside",
		icon: "leaf",
		color: "green",
		timeOfDay: "morning",
		reminder: { time: "08:00" },
		schedule: { kind: "weekdays", days: ["MO", "TU", "WE", "TH", "FR"] },
		goal: { type: "binary", target: 1, unit: null, period: "day" },
	});
	const spanish = await createHabit({
		name: "Practice Spanish",
		icon: "graduation-cap",
		color: "blue",
		timeOfDay: "afternoon",
		schedule: { kind: "weekdays", days: ["MO", "WE", "FR"] },
		goal: { type: "binary", target: 1, unit: null, period: "day" },
	});
	const readPages = await createHabit({
		name: "Read 20 pages",
		icon: "book-open",
		color: "purple",
		timeOfDay: "evening",
		schedule: { kind: "daily" },
		goal: { type: "quantity", target: 20, unit: "pages", period: "day" },
	});
	const journal = await createHabit({
		name: "Evening journal",
		icon: "bookmark",
		color: "pink",
		timeOfDay: "evening",
		schedule: { kind: "weekdays", days: ["MO", "WE", "FR"] },
		goal: { type: "binary", target: 1, unit: null, period: "day" },
	});
	const water = await createHabit({
		name: "Drink water",
		icon: "coffee",
		color: "cyan",
		timeOfDay: "anytime",
		schedule: { kind: "daily" },
		goal: { type: "count", target: 8, unit: "glasses", period: "day" },
	});

	// Create Stretch on Oct 1 so its 3 check-ins end cleanly inside the detail pane in showcase and docs.
	await setFixedClock("2026-10-01T07:30:00.000Z");
	const stretch = await createHabit({
		name: "Stretch",
		icon: "dumbbell",
		color: "orange",
		timeOfDay: "morning",
		schedule: { kind: "daily" },
		goal: { type: "binary", target: 1, unit: null, period: "day" },
	});

	const checkinAt = async (habitId: string, date: string, time: string, value?: number) => {
		await setFixedClock(`${date}T${time}:00.000Z`);
		await checkinHabit(habitId, date, value);
	};

	// Walk outside: miss Sep 25 -> current streak 7, total 11.
	for (const d of ["2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24", "2026-09-28", "2026-09-29", "2026-09-30", "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06"]) {
		await checkinAt(walk, d, "08:10");
	}
	// Stretch: 3 check-ins (Oct 1, Yesterday, Today) -> miss Oct 2–4, current streak 2, total 3.
	for (const d of ["2026-10-01", "2026-10-05", "2026-10-06"]) {
		await checkinAt(stretch, d, "07:45");
	}
	// Practice Spanish (Mon/Wed/Fri — not due Tuesday, keeps Today strip on one row).
	for (const d of ["2026-09-21", "2026-09-23", "2026-09-25", "2026-09-28", "2026-09-30", "2026-10-02", "2026-10-05"]) {
		await checkinAt(spanish, d, "13:30");
	}
	// Read 20 pages: miss Sep 26 and Oct 2, not done yet today at 10:20 AM.
	for (const d of [
		"2026-09-21",
		"2026-09-22",
		"2026-09-23",
		"2026-09-24",
		"2026-09-25",
		"2026-09-27",
		"2026-09-28",
		"2026-09-29",
		"2026-09-30",
		"2026-10-01",
		"2026-10-03",
		"2026-10-04",
		"2026-10-05",
	]) {
		await checkinAt(readPages, d, "20:30", 20);
	}
	// Evening journal (Mon/Wed/Fri — not due Tuesday). Miss Oct 2.
	for (const d of ["2026-09-21", "2026-09-23", "2026-09-25", "2026-09-28", "2026-09-30", "2026-10-05"]) {
		await checkinAt(journal, d, "21:15");
	}
	// Drink water: miss Sep 27 and Oct 2; 5 of 8 glasses so far today.
	for (const d of [
		"2026-09-21",
		"2026-09-22",
		"2026-09-23",
		"2026-09-24",
		"2026-09-25",
		"2026-09-26",
		"2026-09-28",
		"2026-09-29",
		"2026-09-30",
		"2026-10-01",
		"2026-10-03",
		"2026-10-04",
		"2026-10-05",
	]) {
		await checkinAt(water, d, "18:00", 8);
	}
	await checkinAt(water, "2026-10-06", "09:50", 5);

	await setFixedClock(SCREENSHOT_NOW);
	await flush();
	await browser.execute(() => {
		for (const el of Array.from(document.querySelectorAll(".notice"))) el.remove();
	});
}
