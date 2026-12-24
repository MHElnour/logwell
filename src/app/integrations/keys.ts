import { tagPrefixes } from "../../domain/tags";
import type { Category, ID, Tag, Task } from "../../domain/types";
import type { DbData } from "../../persistence/schema";
import type { TaskIndex } from "../taskIndex";

// Access key types and visibility scope rules.

export type KeyApp = "claude-code" | "claude-desktop" | "vs-code";
export type KeyAccess = "read" | "write";
/** "all" grants access to every list; an array grants only those list IDs (an empty array sees nothing). */
export type KeyLists = "all" | readonly ID[];

export interface AccessKey {
	readonly id: ID;
	readonly name: string;
	readonly app: KeyApp;
	readonly hash: string;
	readonly access: KeyAccess;
	readonly trash: boolean;
	readonly lists: KeyLists;
}

/** Resolved visibility scope of an access key against one database state. */
export interface KeyScope {
	readonly allLists: boolean;
	/** Existing list IDs this key may see (deleted list IDs dropped). Empty when `lists` is empty or all deleted. */
	readonly listIds: ReadonlySet<ID>;
	canSeeList(listId: ID): boolean;
	canSeeTask(task: Pick<Task, "categoryId">): boolean;
	/** Subset of `state.tags` visible to this key, for tag resolution, trees and labels. */
	visibleTags(): ReadonlyMap<string, Tag>;
	canSeeTag(key: string): boolean;
}

/** Drops deleted list IDs from a key's list restriction; "all" stays "all". */
export function pruneKeyLists(lists: KeyLists, categories: ReadonlyMap<ID, Category>): KeyLists {
	return lists === "all" ? "all" : lists.filter((id) => categories.has(id));
}

/** Computes visible tags for a chosen-lists key using the task index when given, or a full scan otherwise. */
function computeVisibleTags(state: DbData, listIds: ReadonlySet<ID>, index?: TaskIndex): Map<string, Tag> {
	if (listIds.size === 0) return new Map();

	const indexedUsed = index?.usedTags(state);
	const indexedInLists = index?.tagsUsedInLists(state, listIds);
	const usedAnywhere = new Set<string>(indexedUsed ?? []);
	const usedInAllowed = new Set<string>(indexedInLists ?? []);

	if (indexedUsed === undefined || indexedInLists === undefined) {
		for (const t of state.tasks.values()) {
			const inScope = listIds.has(t.categoryId);
			for (const k of t.tagKeys) {
				usedAnywhere.add(k);
				if (inScope) usedInAllowed.add(k);
			}
		}
	}

	// Tasks in Trash still count as tag use so a tag used only on hidden trashed tasks stays hidden.
	for (const entry of state.trash.values()) {
		for (const t of entry.tasks) {
			const inScope = listIds.has(t.categoryId);
			for (const k of t.tagKeys) {
				usedAnywhere.add(k);
				if (inScope) usedInAllowed.add(k);
			}
		}
	}

	const visibleKeys = new Set<string>();
	for (const key of state.tags.keys()) {
		if (!usedAnywhere.has(key) || usedInAllowed.has(key)) {
			// A visible child tag also makes its parent tag visible.
			for (const prefix of tagPrefixes(key)) {
				if (state.tags.has(prefix)) visibleKeys.add(prefix);
			}
		}
	}

	const out = new Map<string, Tag>();
	for (const [key, tag] of state.tags) {
		if (visibleKeys.has(key)) out.set(key, tag);
	}
	return out;
}

/** Resolves what lists, tasks and tags an access key may see in `state`. */
export function resolveKeyScope(key: Pick<AccessKey, "lists">, state: DbData, index?: TaskIndex): KeyScope {
	if (key.lists === "all") {
		const listIds = new Set(state.categories.keys());
		return {
			allLists: true,
			listIds,
			canSeeList: (id) => state.categories.has(id),
			canSeeTask: (task) => state.categories.has(task.categoryId),
			visibleTags: () => state.tags,
			canSeeTag: (tagKey) => state.tags.has(tagKey),
		};
	}

	const listIds = new Set<ID>();
	for (const id of key.lists) {
		if (state.categories.has(id)) listIds.add(id);
	}
	let cachedTags: Map<string, Tag> | null = null;
	const visibleTags = (): ReadonlyMap<string, Tag> => {
		if (cachedTags === null) cachedTags = computeVisibleTags(state, listIds, index);
		return cachedTags;
	};

	return {
		allLists: false,
		listIds,
		canSeeList: (id) => listIds.has(id),
		canSeeTask: (task) => listIds.has(task.categoryId),
		visibleTags,
		canSeeTag: (tagKey) => visibleTags().has(tagKey),
	};
}
