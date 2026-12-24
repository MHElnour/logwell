import { type ActiveTimer, type FocusPhase, type FocusSetConfig, remainingSec } from "../../domain/focus";
import { clamp } from "../../domain/text";
import type { Instant } from "../../domain/types";
import { Icon } from "../common";
import type { UiHost } from "../host";
import { PHASE_LABEL, clockText, roundText, roundsText, summaryText } from "./format";

// The ring timer: phase badge, time left, and the round marks.

const RADIUS = 112;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * What the polite live region says. It depends on the phase, the round and the state only, never on
 * the seconds, so a screen reader hears a change of phase and nothing else.
 */
export function announcement(timer: ActiveTimer | null, summary: { rounds: number; focusedSec: number } | null): string {
	if (timer === null) return summary === null ? "" : `Set done. ${summaryText(summary.rounds, summary.focusedSec)}.`;
	const parts = [`${PHASE_LABEL[timer.phase]}, ${roundText(timer.round, timer.config.rounds).toLowerCase()}`];
	if (timer.needsRecovery) parts.push("interrupted, choose what to do");
	else if (timer.state === "paused") parts.push("paused");
	return parts.join(", ");
}

export function Ring(props: {
	host: UiHost;
	timer: ActiveTimer | null;
	now: Instant;
	idle: FocusSetConfig;
	summary: { rounds: number; focusedSec: number } | null;
}) {
	const { host, timer, now, idle, summary } = props;
	// A finished set (no timer, a summary) shows a full ring with a check instead of the time.
	const finishedSet = timer === null && summary !== null;
	const planned = timer === null ? idle.focusSec : timer.plannedSec;
	const left = timer === null ? idle.focusSec : remainingSec(timer, now);
	// The ring shows what is left: full at rest, at the start of a phase, and after a finished set; empty at the end.
	const remaining = finishedSet || timer === null ? 1 : planned > 0 ? clamp(left / planned, 0, 1) : 0;
	const elapsed = finishedSet ? 1 : planned > 0 ? clamp(1 - left / planned, 0, 1) : 0;
	const rounds = timer !== null ? timer.config.rounds : finishedSet ? summary.rounds : idle.rounds;
	// Rounds finished: all before the current focus round, or the current one once its break began.
	const finished = finishedSet ? rounds : timer === null ? 0 : timer.phase === "focus" ? timer.round - 1 : timer.round;
	const phase: FocusPhase = timer === null ? "focus" : timer.phase;
	const paused = timer?.state === "paused";
	const name = finishedSet ? "Set done" : timer === null ? "Ready" : paused ? "Paused" : PHASE_LABEL[phase];
	const round = timer !== null ? roundText(timer.round, rounds) : finishedSet ? "" : roundsText(rounds);
	return (
		<div class={`cp-focus-ring-wrap${paused ? " is-paused" : ""}${finishedSet ? " is-done" : ""}`}>
			<div class="cp-focus-ring">
				<svg viewBox="0 0 230 230" aria-hidden="true" focusable="false">
					<circle class="cp-focus-ring-track" cx="115" cy="115" r={RADIUS} />
					<circle
						class={`cp-focus-ring-bar${remaining <= 0 ? " is-empty" : ""}`}
						cx="115"
						cy="115"
						r={RADIUS}
						stroke-dasharray={String(CIRCUMFERENCE)}
						stroke-dashoffset={String(CIRCUMFERENCE * (1 - remaining))}
						transform="rotate(-90 115 115)"
					/>
				</svg>
				<div class="cp-focus-face">
					<div class="cp-focus-phase-line">
						<span class="cp-focus-phase">{name}</span>
						{round !== "" && <span class="cp-focus-dim">·</span>}
						{round !== "" && <span class="cp-focus-round">{round}</span>}
					</div>
					{finishedSet ? (
						<div class="cp-focus-check">
							<Icon host={host} icon="check" />
						</div>
					) : (
						<div class="cp-focus-time" role="timer">
							{clockText(left)}
						</div>
					)}
					<ol class="cp-focus-dots" aria-hidden="true">
						{Array.from({ length: rounds }, (_, i) => (
							<li
								key={i}
								class={`cp-focus-dot${i < finished ? " is-done" : ""}${timer !== null && phase === "focus" && i === finished ? " is-current" : ""}`}
								style={timer !== null && phase === "focus" && i === finished ? { "--cp-focus-fill": `${Math.round(elapsed * 100)}%` } : undefined}
							/>
						))}
					</ol>
				</div>
			</div>
			<div class="cp-sr-only" role="status" aria-live="polite">
				{announcement(timer, summary)}
			</div>
		</div>
	);
}
