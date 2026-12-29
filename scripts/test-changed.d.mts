/** Whether one of these repository paths (with forward slashes) calls for the tool tests. */
export function touchesTools(paths: readonly string[]): boolean;
/** The paths changed since `base`, committed or not; one path can appear more than once. */
export function changedPaths(root: string, base: string): string[];
/** The whole quick check of the repository at `root`; `run` runs vitest and gives its exit code. */
export function main(extraArgs: readonly string[], root?: string, run?: (args: readonly string[]) => number): number;
