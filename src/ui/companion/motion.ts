import type { Character } from "./art";

// The small movements of the drawing's parts, as the transforms each part goes through.

export interface Motion {
	ms: number;
	/** The transforms of each part, by its selector in the drawing. */
	parts: Record<string, string[]>;
}

const NONE = "none";
const swing = (...degrees: number[]): string[] => [NONE, ...degrees.map((deg) => `rotate(${deg}deg)`), NONE];
const held = (transform: string): string[] => [NONE, transform, transform, NONE];

/** How far one reach of the climb takes each one, and how long it takes. */
export const CLIMB: Record<Character, [reach: number, ms: number]> = { stub: [22, 340], acorn: [23, 340], drop: [15, 250], newt: [17, 200] };

export const WAVE: Motion = { ms: 640, parts: { ".c-arm-r": swing(-18, 10, -14) } };

const blink: Motion = { ms: 1100, parts: { ".c-eyes": [NONE, "scaleY(0.1)", NONE, NONE, "scaleY(0.1)", NONE] } };
const left: Motion = { ms: 1600, parts: { ".c-eyes": held("translateX(-2px)") } };
const right: Motion = { ms: 1600, parts: { ".c-eyes": held("translateX(2px)") } };
const yawn: Motion = { ms: 1600, parts: { ".c-mouth": held("scale(1.3, 1.8)"), ".c-eyes": held("scaleY(0.2)") } };
const stretch: Motion = { ms: 1500, parts: { ".c-arm-l": held("rotate(36deg)"), ".c-arm-r": held("rotate(-36deg)") } };
const legs: Motion = { ms: 1400, parts: { ".c-leg-l": swing(18, -8, 14), ".c-leg-r": swing(-18, 8, -14) } };
const twitch: Motion = { ms: 1100, parts: { ".c-leaf": swing(16, -12, 8) } };
const wobble: Motion = { ms: 1600, parts: { svg: [NONE, "scale(1.08, 0.93)", "scale(0.94, 1.06)", NONE] } };
const tail: Motion = { ms: 1500, parts: { ".c-tail": swing(9, -7, 5) } };

const ALL = [blink, left, right, yawn, stretch];
/** What each one does now and then while it sits. */
export const FIDGETS: Record<Character, Motion[]> = {
	stub: [...ALL, legs, twitch],
	acorn: [...ALL, legs, twitch],
	drop: [...ALL, legs, wobble],
	newt: [...ALL, tail],
};
