import { cpus, totalmem } from "node:os";

/** The `device` of a measurement: the processor and the memory, never the computer's name or the user's. */
export function deviceText(): string {
	const cpu = cpus()[0]?.model.trim() || "unknown CPU";
	return `${cpu}, ${Math.round(totalmem() / 2 ** 30)} GB`;
}
