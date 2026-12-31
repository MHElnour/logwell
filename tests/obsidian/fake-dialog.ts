// Obsidian's Modal and Setting, just enough of them to open a dialog, press its buttons and close it. A test file puts
// them in place of the real ones in its `vi.mock("obsidian")`, and reads what happened from `dialogs`. The element
// additions they use come from tests/ui/dom-setup.ts.

export const dialogs = { last: null as FakeModal | null, opened: 0, closed: 0, /** The latest component of a row, such as the secret field. */ component: null as unknown };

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

/** The button with this text in the open dialog (throws when there is none). */
export function dialogButton(label: string): HTMLButtonElement {
	const found = [...(dialogs.last?.contentEl.querySelectorAll("button") ?? [])].find((b) => b.textContent === label);
	if (found === undefined) throw new Error(`no button "${label}"`);
	return found;
}

export class FakeSetting {
	private readonly row = document.createElement("div");
	constructor(parent: HTMLElement) {
		this.row.className = "setting-item";
		parent.appendChild(this.row);
	}
	setName(name: string): this {
		const el = this.row.appendChild(document.createElement("div"));
		el.className = "setting-item-name";
		el.textContent = name;
		return this;
	}
	get descEl(): HTMLElement {
		const found = this.row.querySelector<HTMLElement>(".setting-item-description");
		if (found !== null) return found;
		const el = this.row.appendChild(document.createElement("div"));
		el.className = "setting-item-description";
		return el;
	}
	setDesc(desc: string): this {
		this.descEl.textContent = desc;
		return this;
	}
	addText(cb: (t: unknown) => void): this {
		const input = this.row.appendChild(document.createElement("input"));
		input.type = "text";
		let onChange: (v: string) => void = () => undefined;
		input.addEventListener("input", () => onChange(input.value));
		const spec = {
			inputEl: input,
			setValue: (v: string) => ((input.value = v), spec),
			setPlaceholder: (p: string) => ((input.placeholder = p), spec),
			onChange: (fn: (v: string) => void) => ((onChange = fn), spec),
		};
		cb(spec);
		return this;
	}
	addComponent(cb: (el: HTMLElement) => unknown): this {
		dialogs.component = cb(this.row);
		return this;
	}
	addButton(cb: (b: unknown) => void): this {
		const button = this.row.appendChild(document.createElement("button"));
		const spec = {
			setButtonText: (t: string) => ((button.textContent = t), spec),
			setCta: () => (button.classList.add("mod-cta"), spec),
			setDestructive: () => (button.classList.add("mod-destructive"), spec),
			onClick: (fn: () => void) => (button.addEventListener("click", fn), spec),
		};
		cb(spec);
		return this;
	}
}
