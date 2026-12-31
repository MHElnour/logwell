import type { DateSpec } from "../../src/domain/types";

// Event texts as a calendar app writes them back (#37).

const local = (spec: DateSpec): string => (spec.kind === "date" ? spec.date : spec.local).replace(/[-:]/gu, "");

/** What a calendar app changes in an event: `more` are whole lines, each in place of the one of that name. */
export interface EventEdit {
	title?: string;
	start?: DateSpec;
	end?: DateSpec;
	more?: string[];
}

/** The event text with other lines in place of its own, as a calendar app writes it back. */
export function edited(text: string, { title, start, end, more = [] }: EventEdit): string {
	const dated = (name: string, spec: DateSpec): string => (spec.kind === "date" ? `${name};VALUE=DATE:${local(spec)}` : `${name};TZID=${spec.tz}:${local(spec)}00`);
	const [zones, ...event] = text.split(/(?=^BEGIN:VEVENT)/mu);
	let out = event.join("");
	if (title !== undefined) out = out.replace(/^SUMMARY:.*$/mu, `SUMMARY:${title}`);
	if (start !== undefined) out = out.replace(/^DTSTART;.*$/mu, dated("DTSTART", start));
	if (end !== undefined) out = out.replace(/^DTEND;.*$/mu, dated("DTEND", end));
	for (const line of more) {
		out = out.replace(new RegExp(`^${line.split(/[:;]/u)[0]}[:;].*\r\n`, "mu"), "").replace("END:VEVENT", `${line}\r\nEND:VEVENT`);
	}
	return `${zones}${out}`;
}

/** The text without the mark of a send, as a calendar app that drops what it does not know writes it back. */
export const unmarked = (text: string): string => text.replace(/^X-LOGWELL-SENT:.*\r\n/mu, "");
