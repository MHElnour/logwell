import type { SecretComponent } from "obsidian";

// Shared fake Obsidian Setting for declarative settings-page tests (TickTick sync, calendar sync, AI apps and Git sync).

export type StubSecret = SecretComponent & { value: string; changed: (value: string) => unknown };

export interface FakeToggleState {
	value: boolean;
	disabled: boolean;
	change: (value: boolean) => void;
}

export interface FakeButtonState {
	text: string;
	disabled: boolean;
	cta: boolean;
	warning: boolean;
	click: () => void;
	buttonEl: HTMLButtonElement;
}

export interface FakeTextState {
	value: string;
	placeholder: string;
	disabled: boolean;
	inputEl: HTMLInputElement;
	change: (value: string) => void;
}

export interface FakeDropdownState {
	value: string;
	options: Record<string, string>;
	change: (value: string) => void;
}

export class FakeSetting {
	readonly settingEl = document.createElement("div");
	readonly nameEl = document.createElement("div");
	readonly descEl = document.createElement("div");
	readonly controlEl = document.createElement("div");
	heading = false;
	classes: string[] = [];
	buttons: FakeButtonState[] = [];
	toggle: FakeToggleState | null = null;
	text: FakeTextState | null = null;
	secret: StubSecret | null = null;
	dropdown: FakeDropdownState | null = null;

	constructor() {
		this.settingEl.append(this.nameEl, this.descEl, this.controlEl);
	}

	get name(): string {
		return this.nameEl.textContent ?? "";
	}

	get desc(): string {
		return this.descEl.textContent ?? "";
	}

	setName(n: string | DocumentFragment): this {
		this.nameEl.replaceChildren();
		if (typeof n === "string") this.nameEl.textContent = n;
		else this.nameEl.appendChild(n);
		return this;
	}

	setDesc(d: string | DocumentFragment): this {
		this.descEl.replaceChildren();
		if (typeof d === "string") this.descEl.textContent = d;
		else this.descEl.appendChild(d);
		return this;
	}

	setHeading(): this {
		this.heading = true;
		return this;
	}

	setClass(cls: string): this {
		this.classes.push(cls);
		this.settingEl.classList.add(cls);
		return this;
	}

	/** Removes the controls, as the real one does. */
	clear(): this {
		this.controlEl.replaceChildren();
		this.buttons = [];
		this.toggle = this.text = this.secret = this.dropdown = null;
		return this;
	}

	addDropdown(cb: (d: unknown) => unknown): this {
		const state: FakeDropdownState = { value: "", options: {}, change: () => undefined };
		this.dropdown = state;
		const d = {
			addOption: (value: string, text: string) => ((state.options[value] = text), d),
			setValue: (v: string) => ((state.value = v), d),
			onChange: (f: (v: string) => void) => ((state.change = f), d),
		};
		cb(d);
		return this;
	}

	addToggle(cb: (t: unknown) => unknown): this {
		const state: FakeToggleState = { value: false, disabled: false, change: () => undefined };
		this.toggle = state;
		const t = {
			setValue: (v: boolean) => ((state.value = v), t),
			setDisabled: (d: boolean) => ((state.disabled = d), t),
			onChange: (f: (v: boolean) => void) => ((state.change = f), t),
		};
		cb(t);
		return this;
	}

	addButton(cb: (b: unknown) => unknown): this {
		const state: FakeButtonState = { text: "", disabled: false, cta: false, warning: false, click: () => undefined, buttonEl: this.controlEl.appendChild(document.createElement("button")) };
		const b = {
			buttonEl: state.buttonEl,
			setButtonText: (x: string) => ((state.text = x), b),
			setDisabled: (d: boolean) => ((state.disabled = d), b),
			setCta: () => ((state.cta = true), b),
			setWarning: () => ((state.warning = true), b),
			setDestructive: () => ((state.warning = true), b),
			onClick: (f: () => void) => ((state.click = f), b),
		};
		cb(b);
		this.buttons.push(state);
		return this;
	}

	addText(cb: (t: unknown) => unknown): this {
		const inputEl = document.createElement("input");
		inputEl.type = "text";
		this.controlEl.appendChild(inputEl);
		const state: FakeTextState = { value: "", placeholder: "", disabled: false, inputEl, change: () => undefined };
		this.text = state;
		const t = {
			inputEl,
			setValue: (v: string) => {
				state.value = v;
				inputEl.value = v;
				return t;
			},
			setPlaceholder: (p: string) => {
				state.placeholder = p;
				inputEl.placeholder = p;
				return t;
			},
			setDisabled: (d: boolean) => {
				state.disabled = d;
				inputEl.disabled = d;
				return t;
			},
			onChange: (f: (v: string) => void) => {
				state.change = f;
				inputEl.addEventListener("input", () => {
					state.value = inputEl.value;
					f(inputEl.value);
				});
				return t;
			},
		};
		cb(t);
		return this;
	}

	addComponent(cb: (el: HTMLElement) => unknown): this {
		this.secret = cb(document.createElement("div")) as StubSecret;
		return this;
	}
}
