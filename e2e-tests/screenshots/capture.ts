import * as fs from "node:fs";
import * as path from "node:path";
import { browser } from "@wdio/globals";

export const DOCS_WIDTH = 1400;
export const DOCS_HEIGHT = 900;

export const SHOWCASE_APP_WIDTH = 1100;
export const SHOWCASE_APP_HEIGHT = 800;
const SHOWCASE_MARGIN = 50; // CSS px -> 100 px at 2x
export const SHOWCASE_CANVAS_WIDTH = SHOWCASE_APP_WIDTH + SHOWCASE_MARGIN * 2; // 1200 -> 2400 px
export const SHOWCASE_APP_CANVAS_HEIGHT = SHOWCASE_APP_HEIGHT + SHOWCASE_MARGIN * 2; // 900 -> 1800 px

export const STANDALONE_FRAME_WIDTH = 900; // CSS px -> 1800 px at 2x (300 px L/R margin inside 2400 px)
export const STANDALONE_VERTICAL_MARGIN = 80; // CSS px -> 160 px at 2x (>= 100 px top & bottom)

const SCALE = 2;

type ScreenshotTheme = "light" | "dark";
type ShowcaseFeature = "today" | "quick-add" | "calendar" | "matrix" | "board" | "focus" | "habits" | "task-block";

interface ShowcaseLayout {
	canvasWidth: number;
	canvasHeight: number;
	frameWidth: number;
	frameHeight: number;
}

const SHOWCASE_HTML = fs.readFileSync(new URL("./showcase.html", import.meta.url), "utf8");
const SCREENSHOT_STYLE_ID = "logwell-screenshot-style";
const CLEAN_STANDALONE_CLASS = "logwell-screenshot-clean-standalone";

const HOVER_SELECTORS = [
	"button",
	"a",
	"input",
	"select",
	"summary",
	'[role="button"]',
	'[role="option"]',
	"[tabindex]",
	".cp-sidebar-item",
	".cp-sidebar-add",
	".cp-mode-btn",
	".cp-db-data-btn",
	".cp-task-row",
	".cp-trash-entry",
	".cp-search-row",
	".cp-board-card",
	".cp-board-item",
	".cp-board-add-section",
	".cp-cal-entry",
	".cp-cal-daynum",
	".cp-cal-more",
	".cp-cal-allday-more",
	".cp-cal-allday-less",
	".cp-matrix-card",
	".cp-matrix-q-head button",
	".cp-focus-ctl",
	".cp-focus-step",
	".cp-focus-set-head",
	".cp-focus-rec",
	".cp-habit-pill",
	".cp-habit-row",
	".cp-habit-day",
	".cp-habit-check",
	".cp-habit-plus",
	".cp-habit-add",
	".cp-habit-entry",
	".cp-prop",
	".cp-quiet-row",
	".cp-opt",
	".cp-qa-chip",
	".cp-qa-tool",
	".cp-icon-button",
	".cp-bordered-button",
	".vertical-tab-nav-item",
].join(", ");

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readPngSize(buf: Buffer): { width: number; height: number } {
	if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error("Not a valid PNG buffer");
	return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * Waits for N animation frames so layout and font paints settle.
 */
export async function waitFrames(count = 2): Promise<void> {
	await browser.execute(
		(n) =>
			new Promise<void>((done) => {
				let left = n;
				const step = () => {
					left -= 1;
					if (left <= 0) done();
					else requestAnimationFrame(step);
				};
				requestAnimationFrame(step);
			}),
		count,
	);
}

async function blurActive(): Promise<void> {
	await browser.execute(() => {
		const el = document.activeElement;
		if (el instanceof HTMLElement) el.blur();
	});
}

/**
 * Sends a single CDP command via the current Electron window's webContents debugger.
 * Attaches once and stays attached until `clearDeviceMetrics()` detaches it.
 */
async function cdpSend<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
	const result = (await browser.execute(
		async (m, p) => {
			try {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const remote = (window as any).require("@electron/remote");
				const wc = remote.getCurrentWindow().webContents;
				if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
				const res = await wc.debugger.sendCommand(m, p);
				return { ok: true, res };
			} catch (err) {
				return { ok: false, error: err instanceof Error ? err.message : String(err) };
			}
		},
		method,
		params,
	)) as { ok: true; res: T } | { ok: false; error: string };
	if (!result.ok) throw new Error(`CDP ${method} failed: ${result.error}`);
	return result.res;
}

/**
 * The one place that sets the viewport dimensions and device scale factor.
 */
export async function setViewportMetrics(width: number, height: number, deviceScaleFactor = SCALE): Promise<void> {
	await cdpSend("Emulation.setDeviceMetricsOverride", {
		width,
		height,
		deviceScaleFactor,
		mobile: false,
	});
	await waitFrames(2);
}

export async function clearDeviceMetrics(): Promise<void> {
	await browser.execute(async () => {
		try {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const remote = (window as any).require("@electron/remote");
			const wc = remote.getCurrentWindow().webContents;
			if (wc.debugger.isAttached()) {
				await wc.debugger.sendCommand("Emulation.clearDeviceMetricsOverride");
				wc.debugger.detach();
			}
		} catch {
			// Ignore on teardown.
		}
	});
}

async function parkPointer(viewportWidth: number, viewportHeight: number): Promise<void> {
	await cdpSend("Input.dispatchMouseEvent", { type: "mouseMoved", x: viewportWidth - 2, y: viewportHeight - 2, button: "none" });
	await cdpSend("Input.dispatchMouseEvent", { type: "mouseMoved", x: -10, y: -10, button: "none" });
}

/**
 * Fails the capture run if any interactive element or row inside Logwell (or the
 * Settings sidebar) still matches `:hover`, or if a non-active sidebar item still
 * shows a hover background tint.
 */
async function assertNoHoveredControl(): Promise<void> {
	const hovered = await browser.execute((sel) => {
		const found: string[] = [];
		const roots = Array.from(
			document.querySelectorAll<HTMLElement>(".checkpoint-view, .checkpoint-quick-add-modal, .vertical-tab-header, .vertical-tab-content-container"),
		);
		for (const root of roots) {
			if (root.offsetParent === null) continue;
			for (const el of Array.from(root.querySelectorAll<HTMLElement>(sel))) {
				if (el.offsetParent === null) continue;
				const label = el.getAttribute("aria-label") || (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
				if (el.matches(":hover")) {
					found.push(`:hover ${el.tagName.toLowerCase()}.${el.classList.value.trim().replace(/\s+/g, ".")} ("${label}")`);
					continue;
				}
				if (el.classList.contains("cp-sidebar-item") && !el.classList.contains("is-active")) {
					const bg = getComputedStyle(el).backgroundColor;
					if (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
						found.push(`bg=${bg} ${el.tagName.toLowerCase()}.${el.classList.value.trim().replace(/\s+/g, ".")} ("${label}")`);
					}
				}
			}
		}
		return found;
	}, HOVER_SELECTORS);
	if (hovered.length > 0) {
		throw new Error(`Hovered element(s) detected before capture: ${hovered.join(", ")}`);
	}
}

/**
 * Installs a screenshot-only stylesheet in the active window that hides Obsidian's
 * chrome and transient UI, hides scrollbars, removes focus outlines, and verifies
 * that Obsidian's bundled Inter font is loaded. Never modifies Logwell's own styles.
 */
export async function installScreenshotStyle(extraCss = ""): Promise<{ interFamily: string; fontsLoaded: string[] }> {
	const info = (await browser.execute(async (styleId, cleanCls, extra) => {
		const allFonts: FontFace[] = [];
		document.fonts.forEach((f) => allFonts.push(f));
		const interCandidates = allFonts.filter((f) => /inter/i.test(f.family));
		const interFamily =
			interCandidates
				.map((f) => f.family.replace(/^['"]|['"]$/g, ""))
				.find((name) => name === "Inter" || name === "Inter Variable") ??
			interCandidates[0]?.family.replace(/^['"]|['"]$/g, "") ??
			"";

		let style = document.getElementById(styleId) as HTMLStyleElement | null;
		if (style === null) {
			style = document.createElement("style");
			style.id = styleId;
			document.head.appendChild(style);
		}
		const fontRule =
			interFamily !== ""
				? `body {
					--font-interface-override: "${interFamily}";
					--font-text-override: "${interFamily}";
					--font-interface: "${interFamily}", sans-serif;
				}`
				: "";

		style.textContent = `
			${fontRule}

			.titlebar,
			.workspace-ribbon,
			.workspace-tab-header-container,
			.view-header,
			.status-bar,
			.notice-container,
			.notice,
			.tooltip,
			.workspace-sidedock-vault-profile,
			.workspace-leaf-resize-handle,
			.workspace-split.mod-left-split,
			.workspace-split.mod-right-split,
			.modal-close-button,
			.inline-title,
			.cp-board-add-section {
				display: none !important;
			}

			.workspace,
			.workspace-split.mod-root,
			.workspace-tabs,
			.workspace-tab-container,
			.workspace-leaf,
			.workspace-leaf-content,
			.view-content {
				margin: 0 !important;
				padding: 0 !important;
				border: none !important;
				border-radius: 0 !important;
			}

			::-webkit-scrollbar {
				display: none !important;
				width: 0 !important;
				height: 0 !important;
			}

			* {
				scrollbar-width: none !important;
			}

			*,
			*::before,
			*::after {
				transition-duration: 0s !important;
				animation-duration: 0s !important;
			}

			*:focus,
			*:focus-visible {
				outline: none !important;
			}

			input,
			textarea {
				caret-color: transparent !important;
			}

			body.${cleanCls} .checkpoint-quick-add-modal,
			body.${cleanCls} .checkpoint-view.cp-block {
				margin: 0 !important;
				border: none !important;
				border-radius: 0 !important;
				box-shadow: none !important;
			}

			${extra}
		`;

		try {
			if (interFamily !== "") {
				await Promise.all([
					document.fonts.load(`400 14px "${interFamily}"`),
					document.fonts.load(`500 14px "${interFamily}"`),
					document.fonts.load(`600 14px "${interFamily}"`),
				]);
			}
			await document.fonts.ready;
		} catch {
			// Checked below.
		}

		const loaded: string[] = [];
		document.fonts.forEach((f) => {
			if (f.status === "loaded") loaded.push(`${f.family}:${f.weight}:${f.style}`);
		});

		return { interFamily, fontsLoaded: [...new Set(loaded)] };
	}, SCREENSHOT_STYLE_ID, CLEAN_STANDALONE_CLASS, extraCss)) as { interFamily: string; fontsLoaded: string[] };

	const hasInter = info.fontsLoaded.some((entry) => /inter/i.test(entry));
	if (!hasInter) {
		throw new Error(`Obsidian Inter font did not load. Found interFamily="${info.interFamily}", loaded fonts: ${info.fontsLoaded.join(", ") || "(none)"}`);
	}
	return info;
}

export async function removeScreenshotStyle(): Promise<void> {
	await browser.execute((styleId, cleanCls) => {
		document.body.classList.remove(cleanCls);
		document.getElementById(styleId)?.remove();
	}, SCREENSHOT_STYLE_ID, CLEAN_STANDALONE_CLASS);
}

/**
 * Shows or hides Logwell's own sidebar using its Hide lists / Show lists button.
 */
export async function setSidebarVisible(visible: boolean): Promise<void> {
	const isShown = await browser.execute(() => {
		const el = document.querySelector<HTMLElement>(".cp-sidebar");
		return el !== null && el.offsetParent !== null && el.getBoundingClientRect().width > 50;
	});
	if (isShown === visible) return;
	const label = visible ? "Show lists" : "Hide lists";
	await browser.execute((aria) => {
		const buttons = Array.from(document.querySelectorAll<HTMLElement>(`button[aria-label="${aria}"]`));
		const btn = buttons.find((b) => b.offsetParent !== null);
		if (btn === undefined) throw new Error(`Sidebar toggle "${aria}" not found`);
		btn.click();
	}, label);
	await browser.pause(250);
	await waitFrames(2);
}

/**
 * Prepares the page for a clean capture (no focus ring, no caret, no hover or mid-fade hover tint).
 */
async function prepareForCapture(viewportWidth: number, viewportHeight: number): Promise<void> {
	await blurActive();
	await parkPointer(viewportWidth, viewportHeight);
	await browser.pause(250);
	await waitFrames(2);
	await assertNoHoveredControl();
}

/**
 * Captures the full viewport at the requested logical size and scale.
 */
export async function captureApp(width: number, height: number, scale = SCALE): Promise<Buffer> {
	await setViewportMetrics(width, height, scale);
	await prepareForCapture(width, height);
	const shot = await cdpSend<{ data: string }>("Page.captureScreenshot", { format: "png", fromSurface: true });
	return Buffer.from(shot.data, "base64");
}

/**
 * Captures one standalone element (Quick Add modal or task block) at native
 * `targetPixelWidth` with its outer margin/border/radius/shadow temporarily
 * stripped so `showcase.html` can frame it cleanly with nothing behind it.
 */
export async function captureStandaloneElement(
	selector: string,
	targetPixelWidth: number,
	viewportWidth = SHOWCASE_APP_WIDTH,
	viewportHeight = SHOWCASE_APP_HEIGHT,
): Promise<{ png: Buffer; width: number; height: number }> {
	await setViewportMetrics(viewportWidth, viewportHeight, SCALE);
	await prepareForCapture(viewportWidth, viewportHeight);

	await browser.execute((cls) => {
		document.body.classList.add(cls);
	}, CLEAN_STANDALONE_CLASS);
	try {
		await waitFrames(2);
		const rect = await browser.execute((sel) => {
			const el = document.querySelector<HTMLElement>(sel);
			if (el === null) return null;
			el.scrollIntoView({ block: "center", inline: "center" });
			const r = el.getBoundingClientRect();
			// Whole pixels inside the element: a part pixel at an edge would show the page behind it.
			const left = Math.ceil(r.left);
			const top = Math.ceil(r.top);
			return { left, top, width: Math.floor(r.right) - left, height: Math.floor(r.bottom) - top };
		}, selector);
		if (rect === null) throw new Error(`Element not found for standalone capture: ${selector}`);

		const scale = targetPixelWidth / rect.width;
		await setViewportMetrics(viewportWidth, viewportHeight, scale);
		const shot = await cdpSend<{ data: string }>("Page.captureScreenshot", {
			format: "png",
			fromSurface: true,
			clip: { x: rect.left, y: rect.top, width: rect.width, height: rect.height, scale: 1 },
		});
		const png = Buffer.from(shot.data, "base64");
		const size = readPngSize(png);
		return { png, width: size.width, height: size.height };
	} finally {
		await browser.execute((cls) => {
			document.body.classList.remove(cls);
		}, CLEAN_STANDALONE_CLASS);
		await setViewportMetrics(viewportWidth, viewportHeight, SCALE);
	}
}

/**
 * Captures the reading-view content of the active note, cropped neatly to the
 * rendered heading/body/task-block bounds with even padding.
 */
export async function captureNoteContent(width = 860, padding = 36): Promise<Buffer> {
	const height = 1100;
	await setViewportMetrics(width, height, SCALE);
	await prepareForCapture(width, height);

	const clip = await browser.execute((pad) => {
		const view = document.querySelector<HTMLElement>(".workspace-leaf.mod-active .markdown-reading-view .markdown-preview-sizer");
		if (view === null) return null;
		const children = Array.from(view.children).filter((el): el is HTMLElement => {
			if (!(el instanceof HTMLElement)) return false;
			if (el.classList.contains("mod-header") || el.classList.contains("mod-footer") || el.classList.contains("markdown-preview-pusher")) return false;
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.height > 0;
		});
		if (children.length === 0) return null;
		let top = Infinity;
		let bottom = -Infinity;
		let left = Infinity;
		let right = -Infinity;
		for (const el of children) {
			const r = el.getBoundingClientRect();
			if (r.top < top) top = r.top;
			if (r.bottom > bottom) bottom = r.bottom;
			if (r.left < left) left = r.left;
			if (r.right > right) right = r.right;
		}
		return {
			x: Math.max(0, Math.floor(left - pad)),
			y: Math.max(0, Math.floor(top - pad)),
			width: Math.ceil(right - left + pad * 2),
			height: Math.ceil(bottom - top + pad * 2),
		};
	}, padding);

	if (clip === null) throw new Error("No reading-view content found to capture");
	const clampedWidth = Math.min(width, clip.x + clip.width) - clip.x;
	const clampedHeight = Math.min(height, clip.y + clip.height) - clip.y;
	const shot = await cdpSend<{ data: string }>("Page.captureScreenshot", {
		format: "png",
		fromSurface: true,
		clip: { x: clip.x, y: clip.y, width: clampedWidth, height: clampedHeight, scale: 1 },
	});
	return Buffer.from(shot.data, "base64");
}

/**
 * Renders the captured PNG inside `showcase.html` via an isolated full-viewport
 * iframe overlay (same browser run, zero new packages) and returns the framed PNG.
 */
export async function renderShowcase(
	appPng: Buffer,
	theme: ScreenshotTheme,
	feature: ShowcaseFeature,
	layout: ShowcaseLayout = {
		canvasWidth: SHOWCASE_CANVAS_WIDTH,
		canvasHeight: SHOWCASE_APP_CANVAS_HEIGHT,
		frameWidth: SHOWCASE_APP_WIDTH,
		frameHeight: SHOWCASE_APP_HEIGHT,
	},
	restoreSize: { width: number; height: number } = { width: SHOWCASE_APP_WIDTH, height: SHOWCASE_APP_HEIGHT },
): Promise<Buffer> {
	const dataUrl = `data:image/png;base64,${appPng.toString("base64")}`;
	await setViewportMetrics(layout.canvasWidth, layout.canvasHeight, SCALE);
	try {
		const mounted = (await browser.execute(
			async (html, src, t, f, l) => {
				try {
					document.documentElement.dataset.cpPrevOverflow = document.documentElement.style.overflow;
					document.body.dataset.cpPrevOverflow = document.body.style.overflow;
					document.documentElement.style.overflow = "hidden";
					document.body.style.overflow = "hidden";

					const iframe = document.createElement("iframe");
					iframe.id = "logwell-showcase-iframe";
					iframe.setAttribute("aria-hidden", "true");
					iframe.style.position = "fixed";
					iframe.style.left = "0";
					iframe.style.top = "0";
					iframe.style.width = `${l.canvasWidth}px`;
					iframe.style.height = `${l.canvasHeight}px`;
					iframe.style.border = "0";
					iframe.style.margin = "0";
					iframe.style.padding = "0";
					iframe.style.zIndex = "2147483647";
					iframe.style.background = t === "dark" ? "#121318" : "#f5f6f9";

					const loaded = new Promise<void>((resolve, reject) => {
						iframe.addEventListener("load", () => resolve(), { once: true });
						iframe.addEventListener("error", () => reject(new Error("showcase iframe failed to load")), { once: true });
					});
					iframe.srcdoc = html;
					document.body.appendChild(iframe);
					await loaded;

					const win = iframe.contentWindow as
						| (Window & {
								setShowcase?: (opts: {
									src: string;
									theme: string;
									feature: string;
									canvasWidth: number;
									canvasHeight: number;
									frameWidth: number;
									frameHeight: number;
								}) => Promise<void>;
						  })
						| null;
					if (win === null || typeof win.setShowcase !== "function") {
						throw new Error("showcase iframe did not expose window.setShowcase");
					}
					await win.setShowcase({ src, theme: t, feature: f, ...l });
					await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
					return { ok: true };
				} catch (err) {
					return { ok: false, error: err instanceof Error ? err.message : String(err) };
				}
			},
			SHOWCASE_HTML,
			dataUrl,
			theme,
			feature,
			layout,
		)) as { ok: true } | { ok: false; error: string };
		if (!mounted.ok) throw new Error(`Showcase render failed: ${mounted.error}`);

		const shot = await cdpSend<{ data: string }>("Page.captureScreenshot", { format: "png", fromSurface: true });
		return Buffer.from(shot.data, "base64");
	} finally {
		await browser.execute(() => {
			document.getElementById("logwell-showcase-iframe")?.remove();
			if (document.documentElement.dataset.cpPrevOverflow !== undefined) {
				document.documentElement.style.overflow = document.documentElement.dataset.cpPrevOverflow;
				delete document.documentElement.dataset.cpPrevOverflow;
			}
			if (document.body.dataset.cpPrevOverflow !== undefined) {
				document.body.style.overflow = document.body.dataset.cpPrevOverflow;
				delete document.body.dataset.cpPrevOverflow;
			}
		});
		await setViewportMetrics(restoreSize.width, restoreSize.height, SCALE);
	}
}

export function writePng(filePath: string, raw: Buffer): { path: string; width: number; height: number; bytes: number } {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, raw);
	const { width, height } = readPngSize(raw);
	console.log(`[screenshots] ${path.relative(process.cwd(), filePath)}: ${width}x${height}, ${(raw.length / 1024).toFixed(1)} KB`);
	return { path: filePath, width, height, bytes: raw.length };
}
