import { useRef, useState } from "preact/hooks";
import { type Companion, COMPANIONS } from "../../app/settings";
import { capitalize } from "../../domain/text";
import { Icon, SrOnly } from "../common";
import { useUniqueId } from "../hooks";
import type { UiHost } from "../host";
import { ICON } from "../icons";
import { LinePopover } from "../LinePopover";
import { OptionList } from "../OptionList";
import { attempt } from "../writeNotice";
import { CompanionArt } from "./art";
import { PICK_EVENT } from "./CompanionLayer";

/** The button in the header of the pinned tasks, and the card where the companion is chosen. */
export function CompanionButton({ host }: { host: UiHost }) {
	const [isOpen, setIsOpen] = useState(false);
	const titleId = useUniqueId("cp-companion");
	const ref = useRef<HTMLSpanElement>(null);
	const options = COMPANIONS.map((id) => ({ id, label: capitalize(id), icon: id === "none" ? <span class="cp-art" /> : <CompanionArt who={id} pose="sit" /> }));
	const pick = (companion: Companion) => {
		setIsOpen(false);
		const line = ref.current!;
		// A pick also brings the chosen one at once.
		void attempt(host, async () => {
			await host.saveCompanion(companion);
			line.dispatchEvent(new CustomEvent(PICK_EVENT, { bubbles: true }));
		});
	};
	return (
		<span class="cp-pop-line cp-companion-choice" ref={ref}>
			<button
				type="button"
				class="cp-icon-button clickable-icon"
				aria-label="Companion"
				aria-haspopup="dialog"
				aria-expanded={isOpen}
				onClick={() => setIsOpen(!isOpen)}
			>
				<Icon host={host} icon={ICON.companion} />
			</button>
			{isOpen && (
				<LinePopover cls="cp-choice-pop" align="in-surface" titleId={titleId} onClose={() => setIsOpen(false)}>
					<SrOnly id={titleId}>Companion</SrOnly>
					<OptionList options={options} value={host.settings().companion} labelledBy={titleId} host={host} onPick={pick} />
				</LinePopover>
			)}
		</span>
	);
}
