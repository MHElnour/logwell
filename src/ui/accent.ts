import { ACCENTS, type CheckpointSettings } from "../app/settings";

/**
 * The class that remaps `--cp-accent` (styles.css). It goes on the same element
 * as `.cp-theme` or `.cp-root` (the view and the Quick Add modal), because the derived
 * tokens (accent-soft, accent-text) resolve where they are declared.
 */
export function accentClass(settings: Pick<CheckpointSettings, "accent">): string {
	return `cp-accent-${settings.accent}`;
}

/** Puts the accent of the settings on `el`, in place of the one it had: what a view does on each draw. */
export function applyAccent(el: HTMLElement, settings: Pick<CheckpointSettings, "accent">): void {
	el.classList.remove(...ACCENTS.map((a) => `cp-accent-${a}`));
	el.classList.add(accentClass(settings));
}
