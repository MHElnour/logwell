// Lucide icon names used by the UI. One set,
// one stroke width, sized by CSS: 15 px page icons (18 px in the phone bar), 20 px sidebar, 16 px meta.

export const ICON = {
	// Page icons. `railFocus` is also the focus chip and button icon.
	railTasks: "square-check",
	railCalendar: "calendar",
	railFocus: "target",
	railHabits: "flame",
	railMatrix: "layout-grid",
	railSearch: "search",
	railData: "database",
	// Sidebar.
	today: "sun",
	upcoming: "calendar-days",
	inbox: "inbox",
	completed: "circle-check",
	trash: "trash-2",
	add: "plus",
	list: "list",
	board: "kanban",
	/** A repeating task (clockwise arrow). */
	repeat: "rotate-cw",
	/** One date of a repeating task that was moved to another day or time. */
	moved: "arrow-right",
	/** A list synced with TickTick. */
	sync: "refresh-cw",
	// Calendar header.
	calPrev: "chevron-left",
	calNext: "chevron-right",
	calToday: "calendar-check",
	calUnscheduled: "list-todo",
	// Chevrons.
	chevronDown: "chevron-down",
	chevronUp: "chevron-up",
	// Popovers and meta.
	/** Priority only; a deadline is `deadline`. */
	flag: "flag",
	/** A deadline, never a priority. */
	deadline: "alarm-clock",
	clock: "clock",
	/** A planned duration, in the details. */
	duration: "timer",
	note: "file-text",
	linkNote: "link",
	createNote: "file-plus",
	/** Subtasks done, in a row or card meta. */
	subtasks: "list-checks",
	openNote: "external-link",
	// Habits.
	check: "check",
	bell: "bell",
	more: "more-horizontal",
	edit: "pencil",
	remove: "trash-2",
	archive: "archive",
	restore: "rotate-ccw",
	// Focus page. The Focus setting's icon is `railFocus`; Today's tile is `today`.
	focusRounds: "repeat",
	focusBreak: "coffee",
	focusLongBreak: "sofa",
	focusAllTime: "sigma",
} as const;

type StoredIcon = { kind: "lucide"; name: string } | { kind: "emoji"; text: string };

/**
 * A category's stored icon: a Lucide name renders through setIcon, a legacy
 * emoji stays text, none falls back to `fallback` (default: the list icon).
 */
export function categoryIcon(stored: string | null | undefined, fallback: string = ICON.list): StoredIcon {
	if (stored === null || stored === undefined || stored === "") return { kind: "lucide", name: fallback };
	if (/^[a-z0-9-]+$/.test(stored)) return { kind: "lucide", name: stored };
	return { kind: "emoji", text: stored };
}

/** The emoji a new database seeds Inbox with (persistence/schema); the design shows the Lucide inbox instead. */
const SEEDED_INBOX_ICON = "\u{1F4E5}";

/** A list's own icon, or the one it has without any; no list is Inbox. */
export function listIcon(list: { icon: string | null; isInbox: boolean } | undefined): StoredIcon {
	const isInbox = list?.isInbox ?? true;
	const stored = isInbox && list?.icon === SEEDED_INBOX_ICON ? null : list?.icon;
	return categoryIcon(stored, isInbox ? ICON.inbox : ICON.list);
}

/** The curated Lucide names offered for a list icon. */
export const LIST_ICONS: readonly string[] = [
	"list", "book-open", "briefcase", "home", "dumbbell", "heart", "star", "code", "graduation-cap", "shopping-cart",
	"plane", "music", "camera", "wallet", "leaf", "coffee", "gamepad-2", "palette", "wrench", "users",
	"folder", "bookmark", "lightbulb", "target", "flag", "calendar", "inbox", "archive", "activity", "zap",
];

/**
 * A list's name for text-only places (native <select> options, suggestions, menus).
 * A list icon is a Lucide name drawn with setIcon, so it is never put in text:
 * printing it would show "book-open Study".
 */
export function categoryText(category: { name: string }): string {
	return category.name;
}

