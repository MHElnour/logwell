import { describe, expect, it } from "vitest";
import { linkedAddress, pathParts, placeIn, serverAddress } from "../../src/domain/caldav/address";

// The password goes to every address used (#37), so what counts as usable is checked from both sides.

describe("the address the user types", () => {
	it.each<[string, string, string]>([
		["is taken as it is", "https://cloud.example.com/remote.php/dav", "https://cloud.example.com/remote.php/dav"],
		["gets https when it names no protocol", " cloud.example.com ", "https://cloud.example.com/"],
		["may have a port and no protocol", "cloud.example.com:8443/dav/", "https://cloud.example.com:8443/dav/"],
		["may be a computer's name with a port and no protocol", "localhost:5232", "https://localhost:5232/"],
		["loses its query and fragment", "https://cloud.example.com/dav/?export#top", "https://cloud.example.com/dav/"],
	])("%s", (_name, typed, url) => {
		expect(serverAddress(typed)).toEqual({ url, encrypted: true });
	});

	it.each(["localhost:5232", "app.localhost", "127.0.0.1:5232", "[::1]:5232", "10.0.0.7", "172.16.0.1", "172.31.255.1", "192.168.1.20", "169.254.3.4", "[fd12::1]", "[fe80::1]", "nas", "nas.local", "nas.lan", "nas.home.arpa", "nas.local."])(
		"may be unencrypted on the own computer or home network: %s",
		(host) => {
			expect(serverAddress(`http://${host}/dav/`)).toEqual({ url: `http://${host}/dav/`, encrypted: false });
		},
	);

	it.each([
		"http://cloud.example.com/",
		"http://172.32.0.1/",
		"http://11.0.0.1/",
		"http://192.169.1.1/",
		"http://10.example.com/",
		"http://127.0.0.1.example.com/",
		"http://localhost.example.com/",
		"http://cloud.example.com./",
		"http://[2001:db8::1]/",
		"http://[fc::1]/",
		"http://[fe00::1]/",
		"http://[fd12::1].example.com/",
	])("is never unencrypted elsewhere: %s", (typed) => {
		expect(serverAddress(typed)).toBeNull();
	});

	it.each(["", "   ", "https://", "https://sam:pass@cloud.example.com/", "https://sam@cloud.example.com/", "ftp://cloud.example.com/", "javascript://cloud.example.com/", "file:///home/sam", "two words"])("is refused when it is no server address: %j", (typed) => {
		expect(serverAddress(typed)).toBeNull();
	});
});

describe("an address the server names", () => {
	const ASKED = "https://cloud.example.com/dav/";

	it.each<[string, string, string]>([
		["a path", "/calendars/sam/", "https://cloud.example.com/calendars/sam/"],
		["a path from here", "sam/", "https://cloud.example.com/dav/sam/"],
		["a path with escapes, kept as written", "/calendars/sam%40example.com/", "https://cloud.example.com/calendars/sam%40example.com/"],
		["with line breaks around it", "\n  /calendars/sam/\n", "https://cloud.example.com/calendars/sam/"],
		["on another encrypted server", "https://p42.example.net:443/1234/calendars/", "https://p42.example.net/1234/calendars/"],
	])("%s", (_name, href, url) => {
		expect(linkedAddress(ASKED, href)).toBe(url);
	});

	it("may stay unencrypted where the user's own address was", () => {
		expect(linkedAddress("http://localhost:5232/", "/sam/")).toBe("http://localhost:5232/sam/");
		expect(linkedAddress("http://localhost:5232/", "https://cloud.example.com/sam/")).toBe("https://cloud.example.com/sam/");
	});

	it.each<[string, string]>([
		["gives up the encryption", "http://cloud.example.com/dav/"],
		["gives it up for the home network", "http://localhost/dav/"],
		["carries a password", "https://sam:pass@cloud.example.com/"],
		["is no web address", "mailto:sam@example.com"],
		["cannot be read", "https://["],
	])("is refused when it %s", (_name, href) => {
		expect(linkedAddress(ASKED, href)).toBeNull();
	});

	it("is refused when it leaves the home network unencrypted", () => {
		expect(linkedAddress("http://localhost:5232/", "http://cloud.example.com/")).toBeNull();
	});
});

describe("the place of an address in a folder", () => {
	const FOLDER = "https://cloud.example.com/dav/sam%40example.com/logwell-1/";

	it.each<[string, string, string | null]>([
		["the folder itself", "/dav/sam%40example.com/logwell-1/", ""],
		["the folder with its escapes written another way", "/dav/sam@example.com/logwell%2D1/", ""],
		["the folder without its last slash", "/dav/sam%40example.com/logwell-1", ""],
		["a file in it", "/dav/sam@example.com/logwell-1/b%20c.ics", "b c.ics"],
		["a file in it, named by a server that does not know its own address", "http://10.0.0.7:8080/dav/sam@example.com/logwell-1/a.ics", "a.ics"],
		["a file with a slash in its name", "/dav/sam%40example.com/logwell-1/a%2Fb.ics", "a/b.ics"],
		["a file with a percent sign in its name", "/dav/sam%40example.com/logwell-1/100%25.ics", "100%.ics"],
		["a file whose escapes cannot be read, as written and marked", "/dav/sam%40example.com/logwell-1/caf%E9.ics", "caf%E9.ics\uFFFD"],
		["a file deeper down", "/dav/sam%40example.com/logwell-1/sub/a.ics", null],
		["a folder whose name only starts the same", "/dav/sam%40example.com/logwell-12", null],
		["the folder above", "/dav/sam%40example.com/", null],
		["no address", "https://[", null],
	])("%s", (_name, href, place) => {
		expect(placeIn(FOLDER, href)).toBe(place);
	});

	it("comes from the readable parts of its path", () => {
		expect(pathParts("https://cloud.example.com/dav/no%20name/")).toEqual(["dav", "no name"]);
		expect(pathParts("https://cloud.example.com")).toEqual([]);
	});
});
