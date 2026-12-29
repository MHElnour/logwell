import { browser } from "@wdio/globals";
import type { Call } from "./plan";
import type { Cdp } from "./record";
import { RENDERER_SRC } from "./renderer";

// What the limits harness and the profiler both do in Obsidian, through WebDriver.

/** The day in the computer's time zone, which the generated data is built around. */
export function localToday(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Puts renderer.ts into the window. A reset of the vault loads the window again, so do it after each one. */
export async function installRenderer(): Promise<void> {
	await browser.execute(RENDERER_SRC);
}

export const call: Call = async <T>(method: string, ...args: unknown[]): Promise<T> => {
	return (await browser.executeObsidian(
		async (_ctx, m, a) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			return await (window as any).__limits[m](...a);
		},
		method,
		args,
	)) as T;
};

/** Removes the backups of the database, so they do not pile up on disk or change what the next open has to do. */
export async function removeBackups(): Promise<void> {
	await browser.executeObsidian(async ({ app, plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const dir = (plugins as any).logwell.manifest.dir as string;
		try {
			await app.vault.adapter.rmdir(`${dir}/backups`, true);
		} catch {
			// No backups were written.
		}
	});
}

/** Connects to Obsidian's developer tools. */
export async function connect(): Promise<Cdp> {
	const options = (browser.capabilities as Record<string, unknown>)["goog:chromeOptions"] as { debuggerAddress?: string } | undefined;
	const port = Number(options?.debuggerAddress?.split(":")[1]);
	if (!Number.isInteger(port)) throw new Error("Obsidian gave no address for its developer tools");
	// It has no types and comes with wdio, so the import must not be checked.
	const name = "chrome-remote-interface";
	const { default: open } = (await import(name)) as { default: (o: Record<string, unknown>) => Promise<Cdp> };
	return open({ host: "127.0.0.1", port, target: (targets: { url: string }[]) => targets.find((t) => t.url.startsWith("app://obsidian.md/index")) ?? targets[0] });
}
