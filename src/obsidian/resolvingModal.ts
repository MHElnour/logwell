import { type App, Modal, Scope } from "obsidian";
import { limitHeldEnter } from "../ui/popoverKeys";

/**
 * Leaves the Escape that cancels a composition to the field it is typed in. Obsidian's own handler of that key closes a
 * dialog without asking, and runs before any other of its scope: while text is composed another scope is asked first.
 * Call it once the dialog is open; returns what ends it, for when the dialog closes.
 */
export function leaveEscapeToComposition(modal: Modal): () => void {
	const composing = new Scope(modal.scope);
	composing.register([], "Escape", () => undefined);
	let isComposing = false;
	const onStart = () => {
		isComposing = true;
		modal.app.keymap.pushScope(composing);
	};
	const onEnd = () => {
		if (isComposing) modal.app.keymap.popScope(composing);
		isComposing = false;
	};
	modal.modalEl.addEventListener("compositionstart", onStart);
	modal.modalEl.addEventListener("compositionend", onEnd);
	modal.modalEl.addEventListener("focusout", onEnd);
	return onEnd;
}

/**
 * A modal that answers once. A subclass draws in `onOpen` and calls `cpAnswer(value)`, which closes it;
 * `cpAsk()` opens it and resolves with that answer, or with the `dismissed` value when it closed any other
 * way (Escape, a Cancel button, the close button). Closing empties the content. A subclass that extends
 * `onClose` calls `super.onClose()` last. Members are cp-prefixed so they never shadow Obsidian's own.
 */
export abstract class ResolvingModal<T> extends Modal {
	private cpResult: T;
	private cpResolve: ((value: T) => void) | null = null;
	private cpEndComposition: () => void = () => undefined;

	constructor(app: App, dismissed: T) {
		super(app);
		this.cpResult = dismissed;
	}

	/** Opens the modal; resolves once it has closed. */
	cpAsk(): Promise<T> {
		return new Promise((resolve) => {
			this.cpResolve = resolve;
			this.open();
			limitHeldEnter(this.modalEl);
			this.cpEndComposition = leaveEscapeToComposition(this);
		});
	}

	/** Records the answer and closes. */
	protected cpAnswer(value: T): void {
		this.cpResult = value;
		this.close();
	}

	override onClose(): void {
		this.cpEndComposition();
		this.contentEl.empty();
		this.cpResolve?.(this.cpResult);
		this.cpResolve = null;
	}
}
