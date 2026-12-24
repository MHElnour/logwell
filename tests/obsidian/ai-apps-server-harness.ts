import { expect } from "vitest";
import { AiAppsServer, type AiAppsServerOptions } from "../../src/obsidian/aiAppsServer";
import { appHarness } from "../app/harness";
import { fakeLocal } from "./fake-vault";

export interface StartAiAppsServerOptions {
	readonly harnessOptions?: Parameters<typeof appHarness>[0];
	readonly serverOptions?: AiAppsServerOptions;
	readonly noDb?: boolean;
	readonly startNow?: boolean;
}

/** Starts a real `AiAppsServer` over an in-memory app harness with one seeded Home task ("Call the bank") and access key. */
export async function startAiAppsTestServer(
	cleanups: (() => Promise<void> | void)[],
	options: StartAiAppsServerOptions = {},
) {
	const h = await appHarness({ now: "2026-12-24T12:00:00.000Z", ...options.harnessOptions });
	const home = await h.app.categories.create("Home");
	const callBank = (await h.app.tasks.create({ title: "Call the bank", categoryId: home.id })).task;
	const local = fakeLocal();
	const notices: string[] = [];
	let currentApp: typeof h.app | null = options.noDb ? null : h.app;

	const server = new AiAppsServer(
		{
			storage: local.app,
			readyApp: () => Promise.resolve(currentApp),
			currentApp: () => currentApp,
			serverVersion: "0.5.0-test",
			clock: h.clock,
			notify: (msg) => notices.push(msg),
		},
		options.serverOptions,
	);
	cleanups.push(() => server.dispose());

	const dbId = h.app.store.storableDbId();
	const created = await server.keys.create(dbId, { name: "Test app", app: "claude-code" });

	let port = 0;
	if (options.startNow !== false) {
		await server.start(0);
		expect(server.state.kind).toBe("listening");
		if (server.state.kind === "listening") port = server.state.port;
	}

	return {
		h,
		home,
		callBank,
		local,
		notices,
		server,
		port,
		key: created.key,
		secret: created.secret,
		setCurrentApp: (next: typeof h.app | null) => {
			currentApp = next;
		},
	};
}
