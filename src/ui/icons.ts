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
	/** A tag. */
	hash: "hash",
	add: "plus",
	/** One less, beside `add`. */
	minus: "minus",
	close: "x",
	list: "list",
	board: "kanban",
	/** A repeating task (clockwise arrow). */
	repeat: "rotate-cw",
	/** One date of a repeating task that was moved to another day or time. */
	/** A list synced with TickTick. */
	sync: "refresh-cw",
	/** A task of such a list that does not sync. */
	notSynced: "cloud-off",
	/** A task's subtasks. */
	subtasks: "git-branch",
	// Calendar header.
	calToday: "calendar-check",
	calUnscheduled: "list-todo",
	// Chevrons.
	chevronDown: "chevron-down",
	chevronUp: "chevron-up",
	chevronLeft: "chevron-left",
	chevronRight: "chevron-right",
	/** Back to what a popover showed before. */
	back: "arrow-left",
	// Popovers and meta.
	/** Priority only; a deadline is `deadline`. */
	flag: "flag",
	/** A deadline, never a priority. */
	deadline: "alarm-clock",
	/** A time of day, never a planned duration. */
	clock: "clock",
	/** A planned duration. */
	duration: "timer",
	tag: "tag",
	note: "file-text",
	linkNote: "link",
	createNote: "file-plus",
	openNote: "external-link",
	// Habits.
	check: "check",
	bell: "bell",
	more: "more-horizontal",
	edit: "pencil",
	remove: "trash-2",
	archive: "archive",
	restore: "rotate-ccw",
	/** Start or resume a focus timer. */
	play: "play",
	/** "Pin" in the task menu. */
	pin: "pin",
	unpin: "pin-off",
	/** The button that chooses the companion of the pinned tasks. */
	companion: "smile",
} as const;

type StoredIcon = { kind: "lucide"; name: string } | { kind: "emoji"; text: string };

/** The emoji a new database seeds Inbox with (persistence/schema); the design shows the Lucide inbox instead. */
const SEEDED_INBOX_ICON = "\u{1F4E5}";

/**
 * A list's own icon, or the one it has without any; no list is Inbox. A Lucide name renders through setIcon, a legacy
 * emoji stays text.
 */
export function listIcon(list: { icon: string | null; isInbox: boolean } | undefined): StoredIcon {
	const isInbox = list?.isInbox ?? true;
	const stored = list?.icon ?? "";
	if (stored === "" || (isInbox && stored === SEEDED_INBOX_ICON)) return { kind: "lucide", name: isInbox ? ICON.inbox : ICON.list };
	return /^[a-z0-9-]+$/.test(stored) ? { kind: "lucide", name: stored } : { kind: "emoji", text: stored };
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

