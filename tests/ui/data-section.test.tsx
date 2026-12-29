// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { makeReadOnly } from "../app/harness";
import { newerCopyLabel } from "../../src/persistence/backups";
import { CURRENT_SCHEMA_VERSION } from "../../src/persistence/schema";
import { atSchema, DB_PATH } from "../persistence/fixtures";
import { type AppMount, click, mountApp, q } from "./app-helpers";

// Not the real limits, so a number typed into the page's text shows.
vi.mock("../../src/persistence/backups", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	SNAPSHOT_KEEP: 41,
	DAILY_KEEP: 42,
}));

// The Data section's Export CSV button. The file writing is the host's (tests/app).

const button = (m: AppMount, text: string) =>
	[...m.root.querySelectorAll<HTMLButtonElement>(".cp-data button")].find((b) => b.textContent?.trim() === text)!;

describe("Export CSV", () => {
	it("sits next to Export backup, with the help text, and calls host.exportCsv once per click", async () => {
		const m = await mountApp();
		const calls: string[] = [];
		m.host.exportCsv = async () => void calls.push("csv");
		m.host.exportBackup = async () => void calls.push("backup");
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
		const csv = button(m, "Export CSV");
		const names = [...csv.parentElement!.querySelectorAll("button")].map((b) => b.textContent?.trim());
		expect(names.indexOf("Export CSV")).toBe(names.indexOf("Export backup") + 1);
		expect(q(m.root, ".cp-data").textContent).toContain(
			"One CSV file per entity (tasks, lists, sections, tags, occurrences, focus sessions, habits, check-ins) in a new folder in your vault.",
		);
		await click(csv);
		expect(calls).toEqual(["csv"]);
	});

	it("shows an error from the export and stays usable", async () => {
		const m = await mountApp();
		m.host.exportCsv = async () => {
			throw new Error("Could not write the export.");
		};
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
		await click(button(m, "Export CSV"));
		expect(m.host.messages).toContain("Could not write the export.");
		expect(button(m, "Export CSV").disabled).toBe(false);
	});

	it("is disabled with a reason while the database is read-only, like Export backup", async () => {
		const m = await mountApp();
		await makeReadOnly(m.h);
		m.h.app.store.notifyStatus();
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
		const csv = button(m, "Export CSV");
		expect(csv.disabled).toBe(true);
		expect(m.root.querySelector(`#${CSS.escape(csv.getAttribute("aria-describedby") ?? "none")}`)?.textContent).toContain("read-only");
	});
});

describe("Backups", () => {
	it("#258: the text names the limits the backups use", async () => {
		const m = await mountApp();
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
		expect(q(m.root, ".cp-data").textContent).toContain("the newest 41, plus the newest 42 daily ones");
	});
});

describe("#224: a file with Git merge markers", () => {
	const banner = (m: AppMount) => q(m.root, ".cp-banner-error");
	const labels = (el: Element) => [...el.querySelectorAll("button")].map((b) => b.textContent?.trim());

	async function openData(m: AppMount) {
		m.h.app.store.notifyStatus();
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
	}

	it("the banner says Git merged the database, what Restore backup does, and where the Git setting is; it offers no conflict view", async () => {
		const m = await mountApp();
		await makeReadOnly(m.h);
		await openData(m);
		const text = banner(m).textContent ?? "";
		expect(text).toContain("Git merged this database from two computers");
		expect(text).toContain("Add the Git sync setting (Settings > Logwell > Database > Git sync), commit it, and Git carries it to the other computer");
		expect(text).toContain("Restore backup then keeps this computer's version; the merged file stays in Conflicts.");
		expect(text).toContain("at the repository root");
		expect(labels(banner(m))).toEqual(["Restore backup"]);
		expect(banner(m).querySelector("button")!.classList.contains("cp-bordered-button")).toBe(true);
		expect(banner(m).querySelector("button")!.classList.contains("mod-cta")).toBe(false);
	});

	it("the Data page names the copy a version-control merge copy with Dismiss only, and repeats the advice", async () => {
		const m = await mountApp();
		await makeReadOnly(m.h);
		await openData(m);
		const section = [...m.root.querySelectorAll(".cp-data-section")].find((s) => s.querySelector("h3")?.textContent === "Conflicts")!;
		const item = await vi.waitFor(() => q(section, "li"));
		expect(item.textContent).toContain("Version-control merge copy");
		expect(item.textContent).not.toContain("Damaged file copy");
		expect(labels(item)).toEqual(["Dismiss"]);
		expect(section.textContent).toContain("Git carries it to the other computer");
		expect(section.textContent).toContain("Restore backup then keeps this computer's version");
	});

	it("a cut-off file keeps the damaged-file banner, conflict view button and copy name", async () => {
		const m = await mountApp();
		m.h.fs.files.set(DB_PATH, m.h.dbText().slice(0, 20));
		await m.h.store.handleExternalChange();
		await openData(m);
		expect(banner(m).textContent).toContain("Database file is damaged or has a merge conflict");
		expect(labels(banner(m))).toEqual(["Restore backup", "Open conflict view"]);
		const section = [...m.root.querySelectorAll(".cp-data-section")].find((s) => s.querySelector("h3")?.textContent === "Conflicts")!;
		const item = await vi.waitFor(() => q(section, "li"));
		expect(item.textContent).toContain("Damaged file copy");
	});
});

describe("a conflict copy that needs a newer version of Logwell", () => {
	it("is named so and offers Dismiss only", async () => {
		const m = await mountApp();
		await m.h.store.backupStore!.writeConflict(atSchema(m.h.dbText(), CURRENT_SCHEMA_VERSION + 1), newerCopyLabel(CURRENT_SCHEMA_VERSION + 1));
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
		const section = [...m.root.querySelectorAll(".cp-data-section")].find((s) => s.querySelector("h3")?.textContent === "Conflicts")!;
		const item = await vi.waitFor(() => q(section, "li"));
		expect(item.textContent).toContain("Copy from a newer version");
		expect([...item.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["Dismiss"]);
	});
});

describe("#247: Data cards, conflicts and read-only state", () => {
	it("#247: shows the three cards in the Data grid, keeps the page title 'Data', and styles Export backup as primary bordered", async () => {
		const m = await mountApp();
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
		expect(q(m.root, ".cp-data .cp-main-title").textContent).toBe("Data");
		const cards = [...m.root.querySelectorAll(".cp-data-grid .cp-data-section")];
		expect(cards.map((c) => c.querySelector("h3")?.textContent)).toEqual(["Backup and export", "Conflicts", "Backups"]);
		expect(cards[2]!.classList.contains("is-wide")).toBe(true);
		const exp = button(m, "Export backup");
		expect(exp.classList.contains("cp-bordered-button")).toBe(true);
		expect(exp.classList.contains("is-primary")).toBe(true);
		for (const label of ["Export CSV", "Import backup"]) {
			const b = button(m, label);
			expect(b.classList.contains("cp-bordered-button")).toBe(true);
			expect(b.classList.contains("is-primary")).toBe(false);
		}
	});

	it("#247: shows Keep mine and Keep theirs as bordered buttons on a conflict copy, sets the full name title, and keeps them working", async () => {
		const m = await mountApp();
		const conflict = { path: "conflicts/c1.json", stamp: "2026-10-01", writtenAt: "2026-10-01T08:00:00.000Z", kind: "conflict" as const, revision: "rev-1" };
		m.h.app.store.host.listConflicts = async () => [conflict];
		const calls: string[] = [];
		m.h.app.store.keepMine = async (p) => void calls.push(`mine:${p}`);
		m.h.app.store.keepTheirs = async (p) => void calls.push(`theirs:${p}`);
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
		const item = await vi.waitFor(() => q(m.root, ".cp-data-section .cp-backup-list li"));
		const name = q(item, ".cp-backup-name");
		expect(name.getAttribute("title")).toBe(name.textContent);
		const mine = [...item.querySelectorAll("button")].find((b) => b.textContent === "Keep mine")!;
		const theirs = [...item.querySelectorAll("button")].find((b) => b.textContent === "Keep theirs")!;
		expect(mine.classList.contains("cp-bordered-button")).toBe(true);
		expect(theirs.classList.contains("cp-bordered-button")).toBe(true);
		await click(mine);
		await click(theirs);
		expect(calls).toEqual(["mine:conflicts/c1.json", "theirs:conflicts/c1.json"]);
	});

	it("#247: disables snapshot Restore and Keep mine while read-only, while Keep theirs stays usable, and titles backup names", async () => {
		const m = await mountApp();
		const snap = { path: "snapshots/s1.json", stamp: "2026-10-01", writtenAt: "2026-10-01T08:00:00.000Z", kind: "daily" as const, revision: "rev-0" };
		const conflict = { path: "conflicts/c1.json", stamp: "2026-10-01", writtenAt: "2026-10-01T08:00:00.000Z", kind: "conflict" as const, revision: "rev-1" };
		m.h.app.store.host.listSnapshots = async () => [snap];
		m.h.app.store.host.listConflicts = async () => [conflict];
		await makeReadOnly(m.h);
		m.h.app.store.notifyStatus();
		await click(m.root.querySelector('.cp-db-footer [aria-label="Data"]'));
		await vi.waitFor(() => expect(button(m, "Restore").disabled).toBe(true));
		const names = [...m.root.querySelectorAll(".cp-backup-name")];
		expect(names.length).toBe(2);
		for (const el of names) expect(el.getAttribute("title")).toBe(el.textContent);
		expect(button(m, "Keep mine").disabled).toBe(true);
		expect(button(m, "Keep theirs").disabled).toBe(false);
		expect(button(m, "Export backup").disabled).toBe(true);
		expect(button(m, "Import backup").disabled).toBe(true);
	});
});
