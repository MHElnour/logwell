const DURATION_PRESETS: { min: number; label: string }[] = [
	{ min: 15, label: "15m" },
	{ min: 30, label: "30m" },
	{ min: 45, label: "45m" },
	{ min: 60, label: "1h" },
	{ min: 90, label: "1h30" },
	{ min: 120, label: "2h" },
];

/** The preset lengths of the date popover and of the details; a second press on the chosen one clears it (""). */
export function DurationPresets(props: { labelledBy: string; value: string; onPick: (minutes: string) => void }) {
	return (
		<div class="cp-dur-presets" role="group" aria-labelledby={props.labelledBy}>
			{DURATION_PRESETS.map((p) => {
				const on = props.value === String(p.min);
				return (
					<button key={p.min} type="button" class={`cp-dur-btn${on ? " is-on" : ""}`} aria-pressed={on} onClick={() => props.onPick(on ? "" : String(p.min))}>
						{p.label}
					</button>
				);
			})}
		</div>
	);
}
