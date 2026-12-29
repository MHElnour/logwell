import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/** The TickTick of the sync tests as one script, which puts it into the window as `__limitsFake` (renderer.ts, the sync steps). */
export async function fakeTickTickSrc(): Promise<string> {
	const { outputFiles } = await build({
		entryPoints: [fileURLToPath(new URL("../../tests/app/fake-ticktick.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		globalName: "fake",
		logLevel: "error",
	});
	return `${outputFiles[0]!.text}\nwindow.__limitsFake = fake;`;
}
