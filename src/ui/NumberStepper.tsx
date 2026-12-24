import type { Ref } from "preact";
import { clamp, wholeNumber } from "../domain/text";
import { Icon, type IconHost } from "./common";
import { ICON } from "./icons";

/** The minus or the plus of a number, "Decrease interval". Not `disabled` at the end of the range: the button that got there would lose the focus. */
export function StepButton(props: { host: IconHost; by: 1 | -1; label: string; isOff: boolean; cls?: string; onStep: () => void }) {
	const { by } = props;
	return (
		<button type="button" class={props.cls} aria-label={`${by < 0 ? "Decrease" : "Increase"} ${props.label.toLowerCase()}`} aria-disabled={props.isOff} onClick={props.onStep}>
			<Icon host={props.host} icon={by < 0 ? ICON.minus : ICON.add} />
		</button>
	);
}

/**
 * A whole number between two buttons, "− 2 weeks +": typed, or changed by one with the buttons and the arrow keys. What
 * is typed stays as it is, also when it is no number in the range: the caller says so.
 */
export function NumberStepper(props: {
	host: IconHost;
	text: string;
	onText: (text: string) => void;
	min: number;
	max: number;
	/** The word after the number. */
	unit: string;
	/** The accessible name of the number. */
	label: string;
	inputRef?: Ref<HTMLInputElement>;
}) {
	const { host, text, min, max } = props;
	const n = wholeNumber(text);
	const isOff = (by: 1 | -1) => n !== null && (by < 0 ? n <= min : n >= max);
	const step = (by: 1 | -1) => {
		if (!isOff(by)) props.onText(String(n === null ? min : clamp(n + by, min, max)));
	};
	const button = (by: 1 | -1) => <StepButton host={host} by={by} label={props.label} isOff={isOff(by)} onStep={() => step(by)} />;
	return (
		<div class="cp-stepper">
			{button(-1)}
			<label>
				<input
					ref={props.inputRef}
					type="text"
					inputMode="numeric"
					autocomplete="off"
					aria-label={props.label}
					value={text}
					style={{ width: `${Math.max(1, text.length)}ch` }}
					onFocus={(e) => e.currentTarget.select()}
					onInput={(e) => props.onText(e.currentTarget.value)}
					onKeyDown={(e) => {
						const by = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
						if (by === 0 || e.isComposing) return;
						e.preventDefault();
						step(by);
					}}
				/>
				<span>{props.unit}</span>
			</label>
			{button(1)}
		</div>
	);
}
