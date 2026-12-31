import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ID } from "../domain/types";
import { useUniqueId } from "./hooks";
import type { UiHost } from "./host";
import { createSection } from "./sectionActions";

// The inline "section name" field: at the bottom of a list view and in the board's
// "+ Add section" column. Enter creates the section; Escape closes only this field; a duplicate name
// stays in the field with the message under it.

/**
 * Whether the "Add section" field is open in the shown list, and what opens and closes it. A change of `request` (the
 * view menu's "Add section"; not its value at mount) opens it where `canOpen`. The field belongs to the list it was
 * opened in, so it does not follow the user into another list and no effect has to close it: one that ran late would
 * undo an early open.
 */
export function useAddSectionField(listId: ID | null, request: number, canOpen: boolean): { adding: boolean; open: () => void; close: () => void } {
	const [addingIn, setAddingIn] = useState<ID | null>(null);
	const seenRequest = useRef(request);
	// A layout effect, so the field is in the DOM one render after the menu pick, not one frame later.
	useLayoutEffect(() => {
		if (request === seenRequest.current) return;
		seenRequest.current = request;
		if (canOpen) setAddingIn(listId);
	}, [request]);
	return { adding: addingIn !== null && addingIn === listId, open: () => setAddingIn(listId), close: () => setAddingIn(null) };
}

export function AddSectionField(props: {
	host: UiHost;
	/** The list the section belongs to. */
	categoryId: ID;
	/** Closes the field: after a create, on Escape, or on a blur with nothing typed. */
	onClose: () => void;
	cls?: string;
}) {
	const { host } = props;
	const inputRef = useRef<HTMLInputElement>(null);
	const busy = useRef(false);
	const [error, setError] = useState("");
	const errorId = useUniqueId("cp-section-error");
	// Focus is ref-based, and set in a layout effect: a passive effect runs after the next frame, so keys
	// typed (or sent) in the first moment after the field appears would miss it.
	useLayoutEffect(() => {
		inputRef.current?.focus();
	}, []);
	const submit = async () => {
		const input = inputRef.current;
		if (input === null || busy.current) return;
		busy.current = true;
		const result = await createSection(host, props.categoryId, input.value);
		busy.current = false;
		if (result.ok) props.onClose();
		else {
			setError(result.message);
			inputRef.current?.focus();
		}
	};
	return (
		<div
			class={`cp-section-add-field${props.cls === undefined ? "" : ` ${props.cls}`}`}
			// A press on the error or a gap belongs to the field, as to a label: the field keeps the focus and its keys.
			onMouseDown={(e) => {
				if (e.target === inputRef.current) return;
				e.preventDefault();
				inputRef.current?.focus();
			}}
		>
			<input
				ref={inputRef}
				type="text"
				class="cp-section-name-input"
				aria-label="Section name"
				aria-invalid={error !== ""}
				aria-describedby={error !== "" ? errorId : undefined}
				placeholder="Section name"
				maxLength={80}
				onInput={() => error !== "" && setError("")}
				onKeyDown={(e) => {
					if (e.isComposing) return;
					if (e.key === "Escape") {
						// Only the field closes: not the details pane, not the app.
						e.preventDefault();
						e.stopPropagation();
						props.onClose();
					} else if (e.key === "Enter") {
						e.preventDefault();
						e.stopPropagation();
						void submit();
					}
				}}
				onBlur={(e) => {
					if (e.currentTarget.value.trim() === "" && !busy.current) props.onClose();
				}}
			/>
			{error !== "" && (
				<p class="cp-section-error" id={errorId} role="alert">
					{error}
				</p>
			)}
		</div>
	);
}
