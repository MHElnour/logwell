// The addresses of a calendar server. Pure. The password goes to every address used, so only an encrypted one, or one
// on the user's own computer or home network, is ever used.

const LOCAL_SUFFIXES = [".localhost", ".local", ".lan", ".home", ".internal", ".home.arpa"];
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:(\d+(?:[/?#]|$))?/u;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;
/** Loopback, unique local (fc00::/7) and link-local (fe80::/10), as `URL` writes them. */
const LOCAL_IPV6_RE = /^\[(?:::1|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*)\]$/u;

function parseUrl(raw: string, base?: string): URL | null {
	try {
		return base === undefined ? new URL(raw) : new URL(raw, base);
	} catch {
		return null;
	}
}

function isLocalIpv4(a: number, b: number): boolean {
	return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

function isLocalHost(hostname: string): boolean {
	if (hostname.startsWith("[")) return LOCAL_IPV6_RE.test(hostname);
	const ipv4 = IPV4_RE.exec(hostname);
	if (ipv4 !== null) return isLocalIpv4(Number(ipv4[1]), Number(ipv4[2]));
	const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
	if (host === "") return false;
	return !host.includes(".") || LOCAL_SUFFIXES.some((s) => host.length > s.length && host.endsWith(s));
}

function usableUrl(parsed: URL | null): { url: string; encrypted: boolean } | null {
	if (parsed === null) return null;
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
	if (parsed.username !== "" || parsed.password !== "" || parsed.hostname === "") return null;
	const encrypted = parsed.protocol === "https:";
	if (!encrypted && !isLocalHost(parsed.hostname)) return null;
	parsed.search = "";
	parsed.hash = "";
	return { url: parsed.href, encrypted };
}

/**
 * The address the user typed, with "https://" when it names no protocol; null when it cannot be used. "http://" is for
 * the user's own computer or home network only: `encrypted` is then false, and the user is warned.
 */
export function serverAddress(typed: string): { url: string; encrypted: boolean } | null {
	const trimmed = typed.trim();
	if (trimmed === "") return null;
	// A host with a port ("localhost:5232") looks like a scheme to `URL`; add "https://" when no protocol is named.
	const scheme = SCHEME_RE.exec(trimmed);
	const withScheme = scheme === null || scheme[1] !== undefined ? `https://${trimmed}` : trimmed;
	return usableUrl(parseUrl(withScheme));
}

/** An address the server named, seen from the address that was asked. Null when it cannot be used or gives up encryption. */
export function linkedAddress(asked: string, href: string): string | null {
	const base = usableUrl(parseUrl(asked.trim()));
	const trimmed = href.trim();
	if (base === null || trimmed === "") return null;
	const target = usableUrl(parseUrl(trimmed, base.url));
	if (target === null || (base.encrypted && !target.encrypted)) return null;
	return target.url;
}

/** A part whose escapes are no text stays as written, with U+FFFD at its end: no address is ever made from it. */
function decodedPart(part: string): string {
	try {
		return decodeURIComponent(part);
	} catch {
		return `${part}\uFFFD`;
	}
}

/** The readable parts of the path of an address, without a last slash. */
export function pathParts(url: string): string[] {
	const path = parseUrl(url)?.pathname.replace(/^\/|\/$/gu, "") ?? "";
	return path === "" ? [] : path.split("/").map(decodedPart);
}

/**
 * Where `href` is in `folder`: "" for the folder itself, the name of something directly in it, or null. Only the path
 * counts and escapes do not: servers write one address in several ways, and some do not know their own host. Nothing is
 * ever sent to an address compared here.
 */
export function placeIn(folder: string, href: string): string | null {
	const url = parseUrl(href.trim(), folder);
	if (url === null) return null;
	const own = pathParts(folder);
	const parts = pathParts(url.href);
	if (parts.length > own.length + 1 || own.some((part, i) => part !== parts[i])) return null;
	return parts[own.length] ?? "";
}
