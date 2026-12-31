import type { Section } from "../domain/types";
import { IconButton } from "./common";
import type { UiHost } from "./host";
import { ICON } from "./icons";
import { sectionMenu } from "./sectionActions";

/** The ⋯ button of a section, on a list heading and a board column header. Its menu opens under it. */
export function SectionMenuButton(props: { host: UiHost; section: Section; cls: string; disabled: boolean }) {
	const { host, section } = props;
	return (
		<IconButton
			host={host}
			icon={ICON.more}
			label={`Options for section ${section.name}`}
			cls={props.cls}
			disabled={props.disabled}
			onClick={(e) => {
				const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
				host.showMenu({ x: r.left, y: r.bottom }, sectionMenu(host, section));
			}}
		/>
	);
}
