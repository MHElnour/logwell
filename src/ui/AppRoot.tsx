import { type SidebarCounts, type TaskView, sidebarCounts } from "../app/views";
import { type TaskFilter, existingTagFilter } from "../domain/queries";
import type { ID, LocalDate } from "../domain/types";
import type { FunctionComponent } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { isDomainError } from "../domain/errors";
import { CalendarSection, type CalendarSectionState, initialCalendarState } from "./CalendarSection";
import { cancelMoveToSection } from "./actions";
import { ReadOnlyBanner } from "./Banners";
import { accentClass } from "./accent";
import { Icon, IconButton, SrOnly, isUndoKey } from "./common";
import { DataSection } from "./DataSection";
import { FocusSection } from "./FocusSection";
import { type HabitFocusRequest, HabitsSection, type HabitsSectionState, initialHabitsState } from "./HabitsSection";
import type { SectionId, UiHost } from "./host";
import { ICON } from "./icons";
import { undoneText } from "./format";
import { useActiveMemo, useAppState, useFollowedDay, useQueryContext, useUniqueId } from "./hooks";
import { MatrixSection, type MatrixSectionState, initialMatrixState } from "./MatrixSection";
import { hasOverlay } from "./overlays";
import { limitHeldEnter } from "./popoverKeys";
import { memoComponent } from "./rowMemo";
import { SearchSection, type SearchSectionState, initialSearchState } from "./SearchSection";
import { Sidebar } from "./Sidebar";
import { TasksSection, type TasksSectionState, initialTasksState, revealInTasks } from "./TasksSection";

export interface AppRootHandle {
	showSection(section: SectionId | "today"): void;
	/**
	 * Opens the Habits section with the habit selected (reminders, search). `focusControl` also focuses its
	 * check-in control once it shows. An archived habit opens in the archived list.
	 */
	showHabit(id: string, focusControl?: boolean): void;
	/** The task selected in the section on screen (the one the details pane shows), or null. */
	selectedTaskId(): string | null;
	/** Opens the Tasks section on `view`, with `selectedId` selected (its details open, on `day` when given), or nothing selected for null. */
	showTasks(view: TaskView, selectedId: ID | null, day?: LocalDate): void;
}

const MODE_SECTIONS: { id: SectionId; icon: string; label: string }[] = [
	{ id: "tasks", icon: ICON.railTasks, label: "Tasks" },
	{ id: "calendar", icon: ICON.railCalendar, label: "Calendar" },
	{ id: "focus", icon: ICON.railFocus, label: "Focus" },
	{ id: "habits", icon: ICON.railHabits, label: "Habits" },
	{ id: "matrix", icon: ICON.railMatrix, label: "Matrix" },
	{ id: "search", icon: ICON.railSearch, label: "Search" },
];

const NO_COUNTS: SidebarCounts = { today: 0, upcoming: 0, categories: new Map(), tags: new Map(), completed: 0, trash: 0 };

/**
 * A page that no change of the app draws while it stays hidden: it is drawn when it is shown, with everything of that
 * moment. What a page listens for itself still draws it (the focus timer, the clock of Habits). What must go on in a
 * hidden page and does not listen is done by the app (`useFollowedDay`).
 */
const drawnWhenShown = <P extends { visible: boolean }>(Section: FunctionComponent<P>) => memoComponent<P>(Section, (prev, next) => !prev.visible && !next.visible);
const CalendarPage = drawnWhenShown(CalendarSection);
const FocusPage = drawnWhenShown(FocusSection);
const HabitsPage = drawnWhenShown(HabitsSection);
const MatrixPage = drawnWhenShown(MatrixSection);
const SearchPage = drawnWhenShown(SearchSection);

/** Matches the 800 px container query in styles.css under which the sidebar collapses behind the menu button. */
const NARROW_SIDEBAR_PX = 800;

function databaseFileName(path: string): string {
	return (path.split(/[\\/]/).pop() ?? "").trim() || "Database";
}

/**
 * The full-page app: one compact sidebar shared by every page, the sections and a shared details pane.
 * Inactive sections stay mounted (hidden), so each keeps its state.
 */
export function AppRoot(props: { host: UiHost; initialSection: SectionId | "today" | null; handle: (h: AppRootHandle) => void }) {
	const { host } = props;
	const state = useAppState(host);
	const modeLabelId = useUniqueId("cp-mode-bar-label");
	const phoneNavLabelId = useUniqueId("cp-phone-nav-label");
	const ctx = useQueryContext(host);
	const initial = props.initialSection;
	const [section, setSection] = useState<SectionId>(initial === "today" || initial === null ? "tasks" : initial);
	const [tasksUi, setTasksUi] = useState<TasksSectionState>(initialTasksState);
	const [calendarUi, setCalendarUi] = useState<CalendarSectionState>(() => initialCalendarState(ctx.today));
	const [habitsUi, setHabitsUi] = useState<HabitsSectionState>(() => initialHabitsState(ctx.today));
	const [habitFocus, setHabitFocus] = useState<HabitFocusRequest | null>(null);
	const [matrixUi, setMatrixUi] = useState<MatrixSectionState>(initialMatrixState);
	const [searchUi, setSearchUi] = useState<SearchSectionState>(initialSearchState);
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const [collapsed, setCollapsed] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const appRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const el = appRef.current;
		if (el === null || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => setNarrow(el.clientWidth <= NARROW_SIDEBAR_PX));
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const sidebarShown = narrow ? sidebarOpen : !collapsed;
	const toggleSidebar = () => {
		const width = appRef.current?.clientWidth ?? Infinity;
		const isNarrow = width <= NARROW_SIDEBAR_PX && width !== 0;
		setNarrow(isNarrow);
		if (isNarrow) setSidebarOpen(!sidebarOpen);
		else setCollapsed(!collapsed);
	};

	const index = host.app.tasks.lists;
	const counts = useActiveMemo(
		sidebarShown,
		() => sidebarCounts(state, ctx, index),
		// `sidebarCounts` reads `tasks`, `trash` and, for a repeating task, `occurrenceRecords` and `occurrenceOverrides` (its moved dates); `ctx` only its day, zone and upcoming range (the week start moves a series' occurrence).
		[index, state.tasks, state.occurrenceRecords, state.occurrenceOverrides, state.trash, ctx.today, ctx.zone, ctx.upcomingDays, ctx.weekStart],
		NO_COUNTS,
	);

	useFollowedDay(host, tasksUi, setTasksUi);
	useFollowedDay(host, calendarUi, setCalendarUi);
	useFollowedDay(host, matrixUi, setMatrixUi);
	useFollowedDay(host, searchUi, setSearchUi);

	// The handle reads the selection through a ref, so it always sees the latest state.
	const live = useRef({ section, tasksUi, calendarUi, matrixUi, searchUi });
	live.current = { section, tasksUi, calendarUi, matrixUi, searchUi };

	// A pending "Move to section…" menu must not outlive the view.
	useEffect(() => cancelMoveToSection, []);

	// A renamed or deleted tag leaves every section's filter, so no view filters by a tag its menu cannot list.
	useEffect(() => {
		const prune = <S extends { filter: TaskFilter }>(s: S): S => {
			const filter = existingTagFilter(s.filter, state.tags);
			return filter === s.filter ? s : { ...s, filter };
		};
		setTasksUi(prune);
		setCalendarUi(prune);
		setMatrixUi(prune);
		setSearchUi(prune);
	}, [state.tags]);

	useEffect(() => {
		props.handle({
			showSection: (s) => {
				if (s === "today") {
					setSection("tasks");
					// Already on Today: keep the object, so the section is not rendered again for nothing.
					setTasksUi((ui) => (ui.view.kind === "today" ? ui : { ...ui, view: { kind: "today" } }));
				} else {
					setSection(s);
				}
			},
			showTasks: (view, selectedId, day) => {
				setSection("tasks");
				const task = selectedId === null ? undefined : host.app.store.state.tasks.get(selectedId);
				setTasksUi((ui) => revealInTasks(ui, view, selectedId, task, day));
			},
			showHabit: (id, focusControl = false) => {
				const habit = host.app.habits.list().find((h) => h.id === id);
				setSection("habits");
				setHabitsUi((ui) => ({ ...ui, selectedId: id, day: null, showArchived: habit !== undefined && habit.archivedAt !== null }));
				if (focusControl) setHabitFocus((cur) => ({ id, n: (cur?.n ?? 0) + 1 }));
			},
			selectedTaskId: () => {
				const l = live.current;
				switch (l.section) {
					case "tasks":
						return l.tasksUi.selectedId;
					case "calendar":
						return l.calendarUi.selectedId;
					case "matrix":
						return l.matrixUi.selectedId;
					case "search":
						return l.searchUi.selectedId;
					default:
						return null;
				}
			},
		});
	}, [props.handle]);

	useUndoKey(appRef, host);
	useLayoutEffect(() => limitHeldEnter(appRef.current!), []);

	const readOnly = host.app.store.readOnlyState;
	const dbName = databaseFileName(host.settings().activeDatabasePath);
	const setTasksView = (view: TaskView) => setTasksUi((s) => ({ ...s, view, text: "" }));
	const openSection = (id: SectionId) => {
		setSection(id);
		setSidebarOpen(false);
	};
	/** The open sidebar lies over the page, its menu button too: a click beside it closes it and does nothing else. */
	const closeSidebarOnly = (e: MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		setSidebarOpen(false);
	};
	const renderSidebarToggle = () => (
		<IconButton
			host={host}
			icon="menu"
			label={sidebarShown ? "Hide lists" : "Show lists"}
			cls="cp-sidebar-toggle"
			pressed={sidebarShown}
			onClick={toggleSidebar}
		/>
	);
	const renderModeButtons = () =>
		MODE_SECTIONS.map((s) => (
			<IconButton
				key={s.id}
				host={host}
				icon={s.icon}
				label={s.label}
				pressed={section === s.id}
				cls={section === s.id ? "is-active" : ""}
				onClick={() => openSection(s.id)}
			/>
		));
	return (
		<div
			ref={appRef}
			class={`cp-app cp-theme ${accentClass(host.settings())}${sidebarOpen ? " is-sidebar-open" : ""}${collapsed ? " is-sidebar-collapsed" : ""}`}
		>
			<div class="cp-app-row">
				<div class="cp-sidebar-pane">
					<SrOnly id={modeLabelId}>Sections</SrOnly>
					<nav class="cp-mode-bar" aria-labelledby={modeLabelId}>
						{renderModeButtons()}
					</nav>
					<div class="cp-sidebar-scroll">
						<Sidebar
							host={host}
							state={state}
							counts={counts}
							view={tasksUi.view}
							tasksShown={section === "tasks"}
							onView={(v) => {
								setTasksView(v);
								openSection("tasks");
							}}
							onViewMoved={setTasksView}
						/>
					</div>
					<div class="cp-db-footer">
						<span class="cp-db-name">{dbName}</span>
						{readOnly !== null && (
							<span class="cp-db-warning" role="status">
								Read-only
							</span>
						)}
						<button
							type="button"
							class={`cp-db-data-btn${section === "data" ? " is-active" : ""}`}
							aria-label="Data"
							aria-pressed={section === "data"}
							onClick={() => openSection("data")}
						>
							<Icon host={host} icon={ICON.railData} />
							<span aria-hidden="true">Data</span>
						</button>
					</div>
				</div>
				<div class="cp-body" onClickCapture={narrow && sidebarOpen ? closeSidebarOnly : undefined}>
					{readOnly !== null && (
						<ReadOnlyBanner
							state={readOnly}
							onRestore={() =>
								void host.app.store.restoreRecovered().catch((err: unknown) => host.error(err))
							}
							onOpenConflicts={() => openSection("data")}
						/>
					)}
					<div class="cp-section" hidden={section !== "tasks"}>
						<TasksSection
							host={host}
							state={state}
							ctx={ctx}
							ui={tasksUi}
							setUi={setTasksUi}
							visible={section === "tasks"}
							sidebarToggle={renderSidebarToggle()}
						/>
					</div>
					<div class="cp-section" hidden={section !== "calendar"}>
						<CalendarPage
							host={host}
							state={state}
							ctx={ctx}
							ui={calendarUi}
							setUi={setCalendarUi}
							visible={section === "calendar"}
							sidebarToggle={renderSidebarToggle()}
						/>
					</div>
					<div class="cp-section" hidden={section !== "focus"}>
						<FocusPage host={host} state={state} ctx={ctx} visible={section === "focus"} sidebarToggle={renderSidebarToggle()} />
					</div>
					<div class="cp-section" hidden={section !== "habits"}>
						<HabitsPage
							host={host}
							state={state}
							ctx={ctx}
							ui={habitsUi}
							setUi={setHabitsUi}
							focusRequest={habitFocus}
							visible={section === "habits"}
							sidebarToggle={renderSidebarToggle()}
						/>
					</div>
					<div class="cp-section" hidden={section !== "matrix"}>
						<MatrixPage
							host={host}
							state={state}
							ctx={ctx}
							ui={matrixUi}
							setUi={setMatrixUi}
							visible={section === "matrix"}
							sidebarToggle={renderSidebarToggle()}
						/>
					</div>
					<div class="cp-section" hidden={section !== "search"}>
						<SearchPage
							host={host}
							state={state}
							ctx={ctx}
							ui={searchUi}
							setUi={setSearchUi}
							visible={section === "search"}
							sidebarToggle={renderSidebarToggle()}
							onOpenCategory={(id) => {
								setTasksUi((ui) => ({ ...ui, view: { kind: "category", id }, selectedId: null, selectedDay: null }));
								openSection("tasks");
							}}
							onOpenHabit={(id) => {
								const habit = host.app.habits.list().find((h) => h.id === id);
								setHabitsUi((ui) => ({ ...ui, selectedId: id, day: null, showArchived: habit !== undefined && habit.archivedAt !== null }));
								openSection("habits");
							}}
						/>
					</div>
					<div class="cp-section" hidden={section !== "data"}>
						<DataSection host={host} ctx={ctx} visible={section === "data"} sidebarToggle={renderSidebarToggle()} />
					</div>
				</div>
			</div>
			<SrOnly id={phoneNavLabelId}>Sections</SrOnly>
			<nav class="cp-phone-nav" aria-labelledby={phoneNavLabelId}>
				{renderModeButtons()}
			</nav>
		</div>
	);
}

/**
 * Cmd/Ctrl+Z undoes the last change, from anywhere in the page but a text field, and with the focus on nothing (as after
 * a click on text) while the page is the one in front. What is open over the page (`hasOverlay`) keeps the key, and so
 * do an add bar with a draft in it and what took the key before, such as a hotkey. One listener on the document, so that
 * one press never undoes twice.
 */
function useUndoKey(ref: { current: HTMLElement | null }, host: UiHost): void {
	useEffect(() => {
		const root = ref.current!;
		const onKeyDown = (e: KeyboardEvent) => {
			if (!isUndoKey(e) || e.defaultPrevented) return;
			const target = e.target as HTMLElement;
			const doc = root.ownerDocument;
			if (target === doc.body ? !host.isActive() : !root.contains(target)) return;
			// A click on a checkbox leaves the focus on it, and it has nothing of its own to undo.
			if (target.matches('input:not([type="checkbox"]), textarea') || target.isContentEditable) return;
			if (hasOverlay(doc, root)) return;
			e.preventDefault();
			// Holding the key undoes one change only.
			if (e.repeat) return;
			void host.app.store.undo().then(
				(label) => host.notify(undoneText(label)),
				(err: unknown) => (isDomainError(err) ? host.notify(err.message) : host.error(err)),
			);
		};
		let detach = () => {};
		const attach = () => {
			detach();
			const doc = root.ownerDocument;
			doc.addEventListener("keydown", onKeyDown);
			detach = () => doc.removeEventListener("keydown", onKeyDown);
		};
		attach();
		// A tab moved to a window of its own is in another document.
		const offMigrated = root.onWindowMigrated?.(attach);
		return () => {
			offMigrated?.();
			detach();
		};
	}, [host]);
}
