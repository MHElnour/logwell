import type { Ref } from "preact";
import type { LocalDate } from "../domain/types";
import { readDateText } from "../parsing";
import { Icon, type IconHost, SrOnly } from "./common";
import type { UiHost } from "./host";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";

/** What a typed text is as a date, read as Quick Add reads it; null when it is none. */
export type ReadDate = (text: string) => ReturnType<typeof readDateText>;

/** Reads date texts with the settings and the clock of the view. */
export function dateReader(host: UiHost, zone: string): ReadDate {
	const { dateLocale, eveningTime, weekStart } = host.settings();
	return (text) => readDateText(text, { now: host.app.clock.now(), zone, locale: dateLocale, eveningTime, weekStart });
}

export const NOT_A_DATE_TEXT = "This is not a date.";
export const DATE_WITHOUT_TIME_TEXT = "This date has no time.";

/** What a text is where only a day can be taken: the day, or why it is none; both null for no text. */
export function readDay(read: ReadDate, text: string): { day: LocalDate | null; problem: string | null } {
	if (text.trim() === "") return { day: null, problem: null };
	const spec = read(text)?.spec;
	if (spec?.kind === "date") return { day: spec.date, problem: null };
	return { day: null, problem: spec === undefined ? NOT_A_DATE_TEXT : DATE_WITHOUT_TIME_TEXT };
}

/** What a line of a date popover says of a wrong text: a red ring shows it, so that nothing moves. `id` is that of the text that says why. */
export const problemProps = (problem: string | null, id: string) => ({
	"aria-invalid": problem !== null,
	"aria-describedby": problem === null ? undefined : id,
	title: problem ?? undefined,
});

/** The line of a date popover to type a date in. */
export function DateField(props: {
	host: IconHost;
	inputRef: Ref<HTMLInputElement>;
	/** The accessible name of the line; "Type a date" without it. */
	label?: string;
	placeholder: string;
	text: string;
	/** Why the text cannot be used, or null. */
	problem: string | null;
	onText: (text: string) => void;
	onEnter: () => void;
}) {
	const { problem } = props;
	const problemId = useUniqueId("cp-date-problem");
	return (
		<div class={`cp-details-field${problem !== null ? " is-bad" : ""}`}>
			<Icon host={props.host} icon={ICON.railCalendar} />
			<input
				ref={props.inputRef}
				type="text"
				aria-label={props.label ?? "Type a date"}
				placeholder={props.placeholder}
				autocomplete="off"
				spellcheck={false}
				value={props.text}
				{...problemProps(problem, problemId)}
				onFocus={(e) => e.currentTarget.select()}
				onInput={(e) => props.onText(e.currentTarget.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter" && !e.isComposing) props.onEnter();
				}}
			/>
			{problem !== null && <SrOnly id={problemId}>{problem}</SrOnly>}
		</div>
	);
}

/** A letter or digit on a day of the month starts a new text in the date line, which the browser then types it into. */
export function typeFromDay(e: KeyboardEvent, field: HTMLInputElement | null): void {
	if (/^[a-z0-9]$/i.test(e.key) && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.target as HTMLElement).matches(".cp-cal-day")) field?.focus();
}
