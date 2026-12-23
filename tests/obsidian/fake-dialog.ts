// Obsidian's Modal and Setting, just enough of them to open a dialog, press its buttons and close it. A test file puts
// them in place of the real ones in its `vi.mock("obsidian")`, and reads what happened from `dialogs`. The element
// additions they use come from tests/ui/dom-setup.ts.

export const dialogs = { last: null as FakeModal | null, opened: 0, closed: 0 };

export class FakeModal {
	readonly modalEl = document.createElement("div");
	readonly contentEl = this.modalEl.appendChild(document.createElement("div"));
	title = "";
	constructor(readonly app: unknown) {}
	setTitle(title: string): void {
		this.title = title;
	}
	open(): void {
		dialogs.last = this;
		dialogs.opened++;
		document.body.appendChild(this.modalEl);
		(this as unknown as { onOpen(): void }).onOpen();
	}
	close(): void {
		dialogs.closed++;
		(this as unknown as { onClose(): void }).onClose();
		this.modalEl.remove();
	}
}

export class FakeSetting {
	private readonly row = document.createElement("div");
	constructor(parent: HTMLElement) {
		this.row.className = "setting-item";
		parent.appendChild(this.row);
	}
	addButton(cb: (b: unknown) => void): this {
		const button = this.row.appendChild(document.createElement("button"));
		const spec = {
			setButtonText: (t: string) => ((button.textContent = t), spec),
			setCta: () => (button.classList.add("mod-cta"), spec),
			setDestructive: () => (button.classList.add("mod-warning"), spec),
			onClick: (fn: () => void) => (button.addEventListener("click", fn), spec),
		};
		cb(spec);
		return this;
	}
}
