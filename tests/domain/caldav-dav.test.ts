import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mkcalendarBody, multigetBody, propfindBody, readMultistatus } from "../../src/domain/caldav/dav";
import { cleanIcsText } from "../../src/domain/caldav/ics";
import { escapeXml, readXml, type XmlElement } from "../../src/domain/caldav/xml";

// The XML between Logwell and a calendar server (#37).

/** An element as nested lists, to compare. */
type Shape = [string, Record<string, string>, string, Shape[]];
const shape = (e: XmlElement): Shape => [e.name, Object.fromEntries(e.attributes), e.text, e.children.map(shape)];
const read = (xml: string): Shape | null => {
	const e = readXml(xml);
	return e === null ? null : shape(e);
};

describe("reading XML", () => {
	it.each<[string, string, Shape]>([
		["names without their prefix", '<d:a xmlns:d="DAV:"><c:b/><b/></d:a>', ["a", { d: "DAV:" }, "", [["b", {}, "", []], ["b", {}, "", []]]]],
		["single quotes, spaces and a slash in an attribute", "<a  x = 'https://b/c'\n y=\"it's\" />", ["a", { x: "https://b/c", y: "it's" }, "", []]],
		["a first line, comments and instructions", "\uFEFF<?xml version='1.0' encoding='utf-8'?>\n<!-- <b> --><a><!-- x --><?p <b> ?></a>\n<!-- end -->\n", ["a", {}, "", []]],
		["entities by name and number", '<a x="&lt;&quot;&#x41;">&amp;lt; &gt;&apos;&#13;&#10;&#x1F600;</a>', ["a", { x: '<"A' }, "&lt; >'\r\n😀", []]],
		["CDATA as it is", "<a>x<![CDATA[<b>&amp;]]]]><![CDATA[>]]></a>", ["a", {}, "x<b>&amp;]]>", []]],
		["only the text of the element itself", "<a>1<b>2</b>3</a>", ["a", {}, "13", [["b", {}, "2", []]]]],
		["line ends as one kind", "<a>x\r\ny\rz</a>", ["a", {}, "x\ny\nz", []]],
		["other scripts", "<a>Büro 日本</a>", ["a", {}, "Büro 日本", []]],
	])("takes %s", (_name, xml, expected) => {
		expect(read(xml)).toEqual(expected);
	});

	it.each<[string, string]>([
		["nothing", ""],
		["plain text", "Unauthorized"],
		["a web page", '<!DOCTYPE html><html><body>Sign in<br></body></html>'],
		["an entity it would have to look up", '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>'],
		["an unknown entity", "<a>&nbsp;</a>"],
		["a bare &", "<a>x & y</a>"],
		["an entity without its end", "<a>&amp</a>"],
		["a character that does not exist", "<a>&#x110000;</a>"],
		["an element that never closes", "<a><b></b>"],
		["elements closed in the wrong order", "<a><b></a></b>"],
		["another prefix at the end", "<d:a></c:a>"],
		["an end alone", "</a>"],
		["two elements side by side", "<a/><b/>"],
		["text around the element", "<a/>x"],
		["CDATA around the element", "<a/><![CDATA[ ]]>"],
		["a comment that never closes", "<a/><!-- x"],
		["CDATA that never closes", "<a><![CDATA[x</a>"],
		["an attribute without quotes", "<a x=1/>"],
		["a tag that was cut off", "<a><b"],
		["a < in an attribute", '<a x="<"/>'],
		["the end of CDATA in plain text", "<a>]]></a>"],
		["attributes with no space between", '<a x="1"y="2"/>'],
		["an attribute given twice", '<a x="1" x="2"/>'],
		["two dashes in a comment", "<a><!-- x -- y --></a>"],
		["a first line that comes late", '<a/><?xml version="1.0"?>'],
		["a character XML does not allow", "<a>&#0;</a>"],
	])("refuses %s", (_name, xml) => {
		expect(readXml(xml)).toBeNull();
	});

	it("gives back whatever was written, and nothing when the end is missing", async () => {
		const text = fc.string({ unit: "grapheme" }).map(cleanIcsText);
		const name = fc.constantFrom("a", "href", "getetag", "x-y.z_1");
		const tree = fc.letrec<{ node: Shape }>((tie) => ({
			node: fc.tuple(name, fc.constant<Record<string, string>>({}), text, fc.oneof({ maxDepth: 4 }, fc.constant<Shape[]>([]), fc.array(tie("node"), { maxLength: 3 }))),
		})).node;
		const write = ([name, , own, children]: Shape): string => `<d:${name}>${escapeXml(own)}${children.map(write).join("")}</d:${name}>`;
		await fc.assert(
			fc.property(tree, fc.nat(), (node, cut) => {
				const xml = write(node);
				expect(read(xml)).toEqual(node);
				expect(readXml(xml.slice(0, cut % xml.length))).toBeNull();
			}),
			{ numRuns: 500 },
		);
	});

	it("never throws, and reads thousands of levels", async () => {
		const piece = fc.constantFrom("<a", "<a>", "</a>", "/>", "<!--", "-->", "<![CDATA[", "]]>", "<?", "&", ";", "&#", "x='", '"', "<", ">", " ");
		await fc.assert(fc.property(fc.array(fc.oneof(piece, fc.string())).map((l) => l.join("")), (xml) => void readXml(xml)), { numRuns: 2000 });
		expect(readXml("<a>".repeat(50_000) + "</a>".repeat(50_000))).not.toBeNull();
	});
});

describe("what Logwell asks", () => {
	const DAV = 'xmlns:d="DAV:"';

	it("names each property once, with the namespaces declared", () => {
		const body = propfindBody(["d:getetag", "c:calendar-home-set", "s:getctag"]);
		for (const ns of [DAV, 'xmlns:c="urn:ietf:params:xml:ns:caldav"', 'xmlns:s="http://calendarserver.org/ns/"']) expect(body).toContain(ns);
		expect(body).toContain("<d:prop><d:getetag/><c:calendar-home-set/><s:getctag/></d:prop>");
		expect(readXml(body)?.name).toBe("propfind");
	});

	it("makes a calendar for events only, with its name escaped", () => {
		const body = mkcalendarBody("Work & <home>");
		expect(body).toMatch(/<c:mkcalendar [^>]*><d:set><d:prop>/u);
		expect(body).toContain("<d:displayname>Work &amp; &lt;home&gt;</d:displayname>");
		expect(body).toContain('<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>');
		expect(readXml(body)).not.toBeNull();
	});

	it("asks for the version and the text of each event", () => {
		const body = multigetBody(["/cal/a.ics", "/cal/b&c.ics"]);
		expect(body).toMatch(/<c:calendar-multiget [^>]*><d:prop><d:getetag\/><c:calendar-data\/><\/d:prop><d:href>\/cal\/a\.ics<\/d:href><d:href>\/cal\/b&amp;c\.ics<\/d:href>/u);
	});
});

describe("reading a list from the server", () => {
	const list = (...responses: string[]): string => `<multistatus xmlns="DAV:">${responses.map((r) => `<response>${r}</response>`).join("")}<sync-token>x</sync-token></multistatus>`;
	const propstat = (status: string, props: string): string => `<propstat><prop>${props}</prop><status>${status}</status></propstat>`;

	it("gives each item its address and the properties the server has", () => {
		const items = readMultistatus(list(`<href>\n/cal/</href>${propstat("HTTP/1.1 200 OK", "<displayname>Work</displayname>")}${propstat("HTTP/1.1 404 Not Found", "<getetag/>")}`, "<href>/cal/a.ics</href><status>HTTP/2 404 </status>"));
		expect(items?.map((i) => [i.href, i.status, [...i.props].map(([name, e]) => [name, e.text])])).toEqual([
			["/cal/", null, [["displayname", "Work"]]],
			["/cal/a.ics", 404, []],
		]);
	});

	it("reads a list with nothing in it as empty", () => {
		expect(readMultistatus(list())).toEqual([]);
	});

	it.each<[string, string]>([
		["another kind of answer", '<error xmlns="DAV:"><valid-sync-token/></error>'],
		["a list that was cut off", list("<href>/cal/a.ics</href>").slice(0, -20)],
		["an item without an address", list(propstat("HTTP/1.1 200 OK", "<getetag/>"))],
		["an item with an empty address", list(`<href> </href>${propstat("HTTP/1.1 200 OK", "<getetag/>")}`)],
		["properties without a status", list("<href>/a</href><propstat><prop><getetag/></prop></propstat>")],
		["a status of an item that cannot be read", list("<href>/a</href><status>gone</status>")],
	])("refuses %s", (_name, xml) => {
		expect(readMultistatus(xml)).toBeNull();
	});
});
