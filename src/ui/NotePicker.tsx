import { fileNameOf, noteDisplayName } from "../domain/notes";
import type { IconHost } from "./common";
import { SearchPicker } from "./SearchPicker";

/** Finds a note of the vault by its name, in the popover of the line it is drawn in. */
export function NotePicker(props: {
	host: IconHost;
	/** The paths of the vault's notes, read when the picker opens. */
	paths: () => readonly string[];
	/** The path of the linked note; null for none. */
	chosen: string | null;
	onPick: (path: string) => void;
	onClose: () => void;
}) {
	return (
		<SearchPicker
			host={props.host}
			title="Choose a note to link"
			read={props.paths}
			idOf={(path) => path}
			textOf={noteDisplayName}
			// A note of the vault's root has no folder to show.
			lookOf={(path) => ({ hint: path.slice(0, -fileNameOf(path).length - 1) || undefined, title: path })}
			chosen={props.chosen}
			onPick={(path) => {
				if (path !== null) props.onPick(path);
			}}
			onClose={props.onClose}
		/>
	);
}
