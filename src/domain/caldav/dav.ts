import { escapeXml, readXml, type XmlElement } from "./xml";

// What Logwell asks a calendar server and how it reads the answers (WebDAV, CalDAV). Pure.

const XML_HEADER = '<?xml version="1.0" encoding="utf-8"?>';
const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:s="http://calendarserver.org/ns/"';
const HTTP_STATUS_RE = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:\s|$)/u;

/** One thing the server answered about. */
export interface DavItem {
	href: string;
	/** The status of the whole item, or null when only its properties have one. */
	status: number | null;
	/** The properties the server gave (status 200), by name. */
	props: ReadonlyMap<string, XmlElement>;
}

function wrapBody(root: string, inner: string): string {
	return `${XML_HEADER}<${root} ${NS}>${inner}</${root}>`;
}

function parseStatus(el: XmlElement | undefined): number | null {
	if (el === undefined) return null;
	const m = HTTP_STATUS_RE.exec(el.text.trim());
	return m === null ? null : Number(m[1]);
}

/** Asks for properties, each with its prefix: d (WebDAV), c (CalDAV) or s (calendar server). */
export function propfindBody(props: readonly string[]): string {
	const tags = props.map((p) => `<${p}/>`).join("");
	return wrapBody("d:propfind", `<d:prop>${tags}</d:prop>`);
}

/** Makes a calendar that holds events only. */
export function mkcalendarBody(name: string): string {
	return wrapBody(
		"c:mkcalendar",
		`<d:set><d:prop><d:displayname>${escapeXml(name)}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set>`,
	);
}

/** Asks for the version and the text of the events at these paths. */
export function multigetBody(paths: readonly string[]): string {
	const hrefs = paths.map((p) => `<d:href>${escapeXml(p)}</d:href>`).join("");
	return wrapBody("c:calendar-multiget", `<d:prop><d:getetag/><c:calendar-data/></d:prop>${hrefs}`);
}

/** The first child with this name. */
export function childOf(el: XmlElement | undefined, name: string): XmlElement | undefined {
	return el?.children.find((c) => c.name === name);
}

/** The items of a multistatus answer, or null when the text is not one or an item cannot be read. */
export function readMultistatus(text: string): DavItem[] | null {
	const root = readXml(text);
	if (root === null || root.name !== "multistatus") return null;

	const items: DavItem[] = [];
	for (const response of root.children) {
		if (response.name !== "response") continue;
		const href = childOf(response, "href")?.text.trim() ?? "";
		if (href === "") return null;

		const statusEl = childOf(response, "status");
		const status = statusEl === undefined ? null : parseStatus(statusEl);
		if (statusEl !== undefined && status === null) return null;

		const props = new Map<string, XmlElement>();
		for (const ps of response.children) {
			if (ps.name !== "propstat") continue;
			const psStatus = parseStatus(childOf(ps, "status"));
			if (psStatus === null) return null;
			if (psStatus !== 200) continue;
			for (const prop of ps.children) {
				if (prop.name !== "prop") continue;
				for (const entry of prop.children) props.set(entry.name, entry);
			}
		}

		items.push({ href, status, props });
	}
	return items;
}
