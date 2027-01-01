import { useState } from "preact/hooks";
import { Icon, type IconHost } from "./common";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";
import { LinePopover } from "./LinePopover";
import { type Option, OptionList } from "./OptionList";

/**
 * The field of a short list, where a form would have a system dropdown: it shows the chosen value and opens the list in a
 * card beside it. A click, Enter, Space or the down arrow opens it.
 */
export function ChoiceField<T extends string>(props: {
	host: IconHost;
	/** Names the field and its card (an element id). */
	labelledBy: string;
	options: readonly Option<T>[];
	value: T;
	/** Also told when the chosen option is picked again. */
	onPick: (id: T) => void;
	disabled?: boolean;
	/** As wide as the chosen value. Without it, as wide as the longest option, so that a pick moves nothing. */
	fitsValue?: boolean;
}) {
	const { host, labelledBy, options, value } = props;
	const valueId = useUniqueId("cp-choice-value");
	const [isOpen, setIsOpen] = useState(false);
	const drawn = props.fitsValue === true ? options.filter((o) => o.id === value) : options;
	return (
		<span class="cp-pop-line cp-choice">
			<button
				type="button"
				class="cp-choice-field"
				aria-labelledby={`${labelledBy} ${valueId}`}
				aria-haspopup="dialog"
				aria-expanded={isOpen}
				disabled={props.disabled}
				onClick={() => setIsOpen(!isOpen)}
				onKeyDown={(e) => {
					if (e.key !== "ArrowDown") return;
					e.preventDefault();
					e.stopPropagation();
					setIsOpen(true);
				}}
			>
				<span class="cp-choice-values">
					{drawn.map((o) => (
						<span key={o.id} id={o.id === value ? valueId : undefined} title={o.title} class={o.id === value ? "cp-choice-value is-shown" : "cp-choice-value"}>
							{o.label}
						</span>
					))}
				</span>
				<Icon host={host} icon={ICON.chevronDown} />
			</button>
			{isOpen && (
				<LinePopover cls="cp-choice-pop" align="in-surface" titleId={labelledBy} onClose={() => setIsOpen(false)}>
					<OptionList
						options={options}
						value={value}
						labelledBy={labelledBy}
						host={host}
						onPick={(id) => {
							setIsOpen(false);
							props.onPick(id);
						}}
					/>
				</LinePopover>
			)}
		</span>
	);
}
