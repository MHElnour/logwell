import { ItemView, type WorkspaceLeaf } from "obsidian";
import { h, render } from "preact";
import type { ID } from "../domain/types";
import type CheckpointPlugin from "../main";
import { applyAccent } from "../ui/accent";
import { ICON } from "../ui/icons";
import { PinnedPanel } from "../ui/PinnedTasks";
import { ViewHost } from "./host";
import { rowKeyScope } from "./rowKeys";

export const PINNED_VIEW_TYPE = "checkpoint-pinned-tasks";

/**
 * The panel of pinned tasks, an ordinary Obsidian panel: the user puts it where they like and Obsidian keeps its place
 * and size. So the plugin never detaches it on unload, which would put it back at its first place after an update.
 */
export class PinnedTasksView extends ItemView {
	override navigation = false;
	private host: ViewHost | null = null;
	private readonly openTask = (id: ID): Promise<void> => this.plugin.openTask(id);

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: CheckpointPlugin,
	) {
		super(leaf);
		this.scope = rowKeyScope(this);
	}

	override getViewType(): string {
		return PINNED_VIEW_TYPE;
	}

	override getDisplayText(): string {
		return "Logwell pinned";
	}

	override getIcon(): string {
		return ICON.railTasks;
	}

	override async onOpen(): Promise<void> {
		this.contentEl.addClass("checkpoint-view", "cp-root");
		// Dropped as the view unloads.
		this.register(this.plugin.events.on("session", () => this.draw()));
		this.draw();
	}

	override async onClose(): Promise<void> {
		this.unmount();
	}

	private unmount(): void {
		render(null, this.contentEl);
		this.host?.dispose();
		this.host = null;
	}

	private draw(): void {
		applyAccent(this.contentEl, this.plugin.settings);
		const session = this.plugin.session;
		// Another database starts afresh.
		if (this.host?.session !== session) {
			this.unmount();
			if (session !== null) this.host = new ViewHost(this.plugin, session, null);
		}
		render(h(PinnedPanel, { host: this.host, onOpenTask: this.openTask }), this.contentEl);
	}
}
