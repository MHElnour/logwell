// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccessKey } from "../../src/app/integrations/keys";
import { type AiAppsDialogDeps, confirmRevokeKey, openSetupDialog } from "../../src/obsidian/aiAppsDialogs";
import { ViewHost } from "../../src/obsidian/host";
import { emptyDbText } from "../persistence/fixtures";
import { click, settle } from "../ui/app-helpers";
import { dialogs } from "./fake-dialog";
import { fakeApp, loadPlugin } from "./fake-vault";

// Checks that every dialog opened through ViewHost, CheckpointPlugin and aiAppsDialogs carries the configured accent class,
// and that destructive buttons use Obsidian's mod-destructive class.

vi.mock("obsidian", async (importOriginal) => {
	const { FakeModal, FakeSetting } = await import("./fake-dialog");
	const mod = await importOriginal<Record<string, unknown>>();
	class FakeFuzzySuggestModal {
		constructor(readonly app: unknown) {}
		setPlaceholder(): void {}
		getItems(): unknown[] {
			return [];
		}
		onChooseItem(_item: unknown): void {}
		open(): void {
			const first = this.getItems()[0];
			if (first !== undefined) this.onChooseItem(first);
			(this as unknown as { onClose(): void }).onClose();
		}
		onClose(): void {}
	}
	return {
		...mod,
		Modal: FakeModal,
		Setting: FakeSetting,
		FuzzySuggestModal: FakeFuzzySuggestModal,
		Notice: class {},
		setIcon: () => undefined,
		getIconIds: () => ["lucide-star"],
		normalizePath: (path: string) => path.replace(/[\\/]+/g, "/").replace(/^\/|\/$/g, ""),
	};
});

afterEach(() => {
	dialogs.last?.modalEl.remove();
	vi.restoreAllMocks();
});

const DB_PATH = "A.cpbase";

async function setupPlugin(accent: "orange" | "purple") {
	const fake = fakeApp();
	fake.files.set(DB_PATH, emptyDbText("db-a", "r-aaaaaaaaaaaa"));
	fake.files.set("backup.json", emptyDbText("db-b", "r-bbbbbbbbbbbb"));
	const plugin = await loadPlugin(fake, DB_PATH);
	plugin.settings.accent = accent;
	return { fake, plugin, host: new ViewHost(plugin, plugin.session!, null) };
}

describe("#247: dialog accent classes and destructive buttons", () => {
	it("#247: ViewHost passes the configured accent class to every dialog it opens", async () => {
		const { fake, host } = await setupPlugin("orange");
		const { TFile } = await import("obsidian");
		// Provide a TFile-like object for pickJsonFile in importBackup.
		const backupFile: unknown = Object.assign(Object.create(TFile.prototype) as object, { path: "backup.json", name: "backup.json", extension: "json", stat: { mtime: 1 } });
		(fake.app.vault as Record<string, unknown>).getFiles = () => [backupFile];

		const checks: { name: string; open: () => Promise<unknown>; destructive?: string }[] = [
			{
				name: "choose",
				open: () => host.choose("Delete?", "Sure?", [{ label: "Delete", value: true, warning: true }]),
				destructive: "Delete",
			},
			{
				name: "prompt",
				open: () => host.prompt("Rename", [{ key: "name", label: "Name", value: "x" }]),
			},
			{
				name: "pickIcon",
				open: () => host.pickIcon(null),
			},
			{
				name: "newList",
				open: () => host.newList({ defaultColor: "blue", create: async () => null }),
			},
			{
				name: "habitDialog",
				open: () => host.habitDialog({ title: "New habit", initial: null, defaultColor: "blue", submit: "Create habit", save: async () => null }),
			},
			{
				name: "tagDialog",
				open: () => host.tagDialog({ title: "New tag", initial: { name: "", color: null, parent: null }, parents: [], parentLock: null, check: () => null, submit: "Create", save: async () => null }),
			},
			{
				name: "importBackup",
				open: () => host.importBackup(),
				destructive: "Replace all",
			},
		];

		for (const check of checks) {
			const pending = check.open();
			await settle();
			const modal = dialogs.last!;
			expect(modal.modalEl.classList.contains("checkpoint-icon-picker"), check.name).toBe(true);
			expect(modal.modalEl.classList.contains("cp-accent-orange"), check.name).toBe(true);
			if (check.destructive !== undefined) {
				const btn = [...modal.modalEl.querySelectorAll("button")].find((b) => b.textContent === check.destructive)!;
				expect(btn.classList.contains("mod-destructive"), check.name).toBe(true);
				expect(btn.classList.contains("mod-warning"), check.name).toBe(false);
			}
			modal.close();
			await pending;
		}
	});

	it("#247: CheckpointPlugin passes the configured accent class in createDatabase prompt and focusHost choose", async () => {
		const { fake, plugin } = await setupPlugin("purple");
		(fake.app.vault as Record<string, unknown>).getAllFolders = () => [{ path: "/", isRoot: () => true }];

		const promptPending = plugin.createDatabase();
		await settle();
		const promptModal = dialogs.last!;
		expect(promptModal.modalEl.classList.contains("checkpoint-icon-picker")).toBe(true);
		expect(promptModal.modalEl.classList.contains("checkpoint-prompt")).toBe(true);
		expect(promptModal.modalEl.classList.contains("cp-accent-purple")).toBe(true);
		promptModal.close();
		await promptPending;

		const focusHost = (plugin as unknown as { focusHost: { ui: { choose: (t: string, m: string, b: { label: string; value: boolean }[]) => Promise<boolean | null> } } }).focusHost;
		const focusUi = focusHost.ui;
		const choosePending = focusUi.choose("Discard?", "Discard round?", [{ label: "Discard", value: true }]);
		await settle();
		const chooseModal = dialogs.last!;
		expect(chooseModal.modalEl.classList.contains("checkpoint-icon-picker")).toBe(true);
		expect(chooseModal.modalEl.classList.contains("cp-accent-purple")).toBe(true);
		chooseModal.close();
		await choosePending;
	});

	it("#247: aiAppsDialogs passes deps.accentClass() to confirmRevokeKey and confirmReplaceKey, and Revoke carries mod-destructive", async () => {
		const key: AccessKey = {
			id: "k-1",
			name: "Claude Desktop",
			app: "claude-desktop",
			hash: "0".repeat(64),
			access: "read",
			trash: false,
			lists: "all",
		};
		const deps: AiAppsDialogDeps = {
			app: {} as never,
			aiApps: {
				config: { load: () => ({ enabled: true, port: 27125 }) },
				keys: {
					list: () => [key],
					replaceSecret: async () => null,
					revoke: () => true,
				},
			} as never,
			currentApp: () => ({ store: { storableDbId: () => "db-a" } }) as never,
			serverVersion: "1.0.0",
			accentClass: () => "cp-accent-green",
			refresh: () => undefined,
			notify: () => undefined,
			error: () => undefined,
			openUrl: () => undefined,
		};

		const revokePending = confirmRevokeKey(deps, key, "db-a");
		await settle();
		const revokeModal = dialogs.last!;
		expect(revokeModal.modalEl.classList.contains("checkpoint-icon-picker")).toBe(true);
		expect(revokeModal.modalEl.classList.contains("cp-accent-green")).toBe(true);
		const revokeBtn = [...revokeModal.modalEl.querySelectorAll("button")].find((b) => b.textContent === "Revoke")!;
		expect(revokeBtn.classList.contains("mod-cta")).toBe(true);
		expect(revokeBtn.classList.contains("mod-destructive")).toBe(true);
		revokeModal.close();
		await revokePending;

		const setupPending = openSetupDialog(deps, { key, secret: null, replaced: false, expectedDbId: "db-a" });
		await settle();
		const makeNewBtn = [...dialogs.last!.modalEl.querySelectorAll("button")].find((b) => b.textContent === "Make a new key")!;
		await click(makeNewBtn);
		await settle();
		const replaceModal = dialogs.last!;
		expect(replaceModal.title).toContain("Make a new key");
		expect(replaceModal.modalEl.classList.contains("checkpoint-icon-picker")).toBe(true);
		expect(replaceModal.modalEl.classList.contains("cp-accent-green")).toBe(true);
		replaceModal.close();
		await settle();
		// Cancel reopens setup dialog; close it so openSetupDialog settles.
		dialogs.last?.close();
		await setupPending;
	});
});
