import { DomainError, invalidValue } from "../../domain/errors";
import { type Clock, type IdGenerator, nowInstant, randomId } from "../../domain/ports";
import { tagPrefixes } from "../../domain/tags";
import { normalizedText } from "../../domain/text";
import { type Category, type ID, type Instant, type Tag, type Task, isRecord } from "../../domain/types";
import type { DbData } from "../../persistence/schema";
import type { AiActivityPort, AiKeysPort } from "../ports";
import type { TaskIndex } from "../taskIndex";

// Access keys, visibility scope, per-minute rate limits and recent activity.

export const TOOL_ERROR_CODES = [
	"not_found",
	"invalid_input",
	"rate_limited",
	"forbidden_scope",
	"database_read_only",
	"version_conflict",
	"rule_violation",
] as const;

export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

export type KeyApp = "claude-code" | "claude-desktop" | "vs-code";
export type KeyAccess = "read" | "write";
/** "all" grants access to every list; an array grants only those list IDs (an empty array sees nothing). */
export type KeyLists = "all" | readonly ID[];

export const KEY_PREFIX = "lwk_";
const KEY_RANDOM_BYTES = 32;
const HEX_HASH_RE = /^[0-9a-f]{64}$/;
const UTF8 = new TextEncoder();

export interface AccessKey {
	readonly id: ID;
	readonly name: string;
	readonly app: KeyApp;
	readonly hash: string;
	readonly access: KeyAccess;
	readonly trash: boolean;
	readonly lists: KeyLists;
}

export interface StoredAiKeys {
	readonly v: 1;
	readonly keys: readonly AccessKey[];
}

export interface CreateKeyInput {
	readonly name: string;
	readonly app: KeyApp;
	readonly access?: KeyAccess;
	readonly trash?: boolean;
	readonly lists?: KeyLists;
}

export interface CreatedAccessKey {
	readonly key: AccessKey;
	/** Shown once on creation or replacement; never persisted or logged. */
	readonly secret: string;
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

function bytesToHex(bytes: Uint8Array): string {
	let out = "";
	for (const b of bytes) out += b.toString(16).padStart(2, "0");
	return out;
}

/** Computes the lowercase hex SHA-256 hash of a raw key secret using Web Crypto. */
export async function hashSecret(secret: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", UTF8.encode(secret));
	return bytesToHex(new Uint8Array(digest));
}

/** Constant-time string comparison (never short-circuits on mismatched characters). */
export function constantTimeEqual(a: string, b: string): boolean {
	const maxLen = Math.max(a.length, b.length);
	let diff = a.length ^ b.length;
	for (let i = 0; i < maxLen; i++) {
		const ca = i < a.length ? a.charCodeAt(i) : 0;
		const cb = i < b.length ? b.charCodeAt(i) : 0;
		diff |= ca ^ cb;
	}
	return diff === 0;
}

/** Drops deleted list IDs from a key's list restriction; "all" stays "all". */
export function pruneKeyLists(lists: KeyLists, categories: ReadonlyMap<ID, Category>): KeyLists {
	return lists === "all" ? "all" : lists.filter((id) => categories.has(id));
}

function isKeyApp(value: unknown): value is KeyApp {
	return value === "claude-code" || value === "claude-desktop" || value === "vs-code";
}

function parseStoredKey(raw: unknown): AccessKey | null {
	if (!isRecord(raw)) return null;
	if (typeof raw.id !== "string" || raw.id === "") return null;
	if (typeof raw.name !== "string" || normalizedText(raw.name) === "") return null;
	if (!isKeyApp(raw.app)) return null;
	if (typeof raw.hash !== "string" || !HEX_HASH_RE.test(raw.hash)) return null;
	if (raw.access !== "read" && raw.access !== "write") return null;
	if (typeof raw.trash !== "boolean") return null;
	let lists: KeyLists;
	if (raw.lists === "all") {
		lists = "all";
	} else if (Array.isArray(raw.lists) && raw.lists.every((id): id is ID => typeof id === "string" && id !== "")) {
		lists = [...raw.lists];
	} else {
		return null;
	}
	return {
		id: raw.id,
		name: normalizedText(raw.name),
		app: raw.app,
		hash: raw.hash,
		access: raw.access,
		trash: raw.access === "write" ? raw.trash : false,
		lists,
	};
}

function readStoredKeys(raw: unknown): AccessKey[] {
	if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.keys)) return [];
	const out: AccessKey[] = [];
	for (const item of raw.keys) {
		const parsed = parseStoredKey(item);
		if (parsed !== null) out.push(parsed);
	}
	return out;
}

/**
 * Per-database store of hashed AI access keys. Keeps only SHA-256 hashes in device-local storage;
 * never stores or logs a raw key secret.
 */
export class AccessKeyStore {
	constructor(
		private readonly port: AiKeysPort,
		private readonly ids: IdGenerator = randomId,
	) {}

	private generateSecret(): string {
		const bytes = new Uint8Array(KEY_RANDOM_BYTES);
		crypto.getRandomValues(bytes);
		return `${KEY_PREFIX}${bytesToHex(bytes)}`;
	}

	private saveKeys(dbId: string, keys: readonly AccessKey[]): void {
		this.port.save(dbId, keys.length === 0 ? null : { v: 1, keys });
	}

	/**
	 * Lists keys for `dbId` (empty when `dbId` is null). When `categories` is given, deleted list IDs
	 * are dropped only in the returned objects and stay stored so undoing a list deletion restores them.
	 */
	list(dbId: string | null, categories?: ReadonlyMap<ID, Category>): AccessKey[] {
		if (dbId === null) return [];
		const loaded = readStoredKeys(this.port.load(dbId));
		if (categories === undefined) return loaded;
		return loaded.map((k) => (k.lists === "all" ? k : { ...k, lists: pruneKeyLists(k.lists, categories) }));
	}

	/** Creates a new access key, storing only its SHA-256 hash and returning the raw secret once. */
	async create(dbId: string | null, input: CreateKeyInput): Promise<CreatedAccessKey> {
		if (dbId === null) {
			throw new DomainError("ReadOnly", "Cannot create an access key while the database is unavailable.");
		}
		const name = normalizedText(input.name);
		if (name === "") invalidValue("Key name cannot be empty.");
		if (!isKeyApp(input.app)) invalidValue("Unsupported AI app.");
		const access: KeyAccess = input.access ?? "read";
		const trash = access === "write" ? (input.trash ?? false) : false;
		const lists: KeyLists = input.lists === undefined ? "all" : input.lists === "all" ? "all" : [...new Set(input.lists)];
		const secret = this.generateSecret();
		const hash = await hashSecret(secret);
		const key: AccessKey = { id: this.ids(), name, app: input.app, hash, access, trash, lists };
		const existing = this.list(dbId);
		this.saveKeys(dbId, [...existing, key]);
		return { key, secret };
	}

	/** Verifies a bearer secret against the database's stored hashes in constant time. */
	async verify(dbId: string | null, rawSecret: string, categories?: ReadonlyMap<ID, Category>): Promise<AccessKey | null> {
		if (dbId === null || !rawSecret.startsWith(KEY_PREFIX)) return null;
		const candidateHash = await hashSecret(rawSecret);
		const keys = this.list(dbId, categories);
		let matched: AccessKey | null = null;
		for (const key of keys) {
			if (constantTimeEqual(key.hash, candidateHash)) matched = key;
		}
		return matched;
	}

	/** Removes a key so it stops working immediately. Returns whether a key was removed. */
	revoke(dbId: string | null, keyId: ID): boolean {
		if (dbId === null) return false;
		const keys = this.list(dbId);
		const next = keys.filter((k) => k.id !== keyId);
		if (next.length === keys.length) return false;
		this.saveKeys(dbId, next);
		return true;
	}

	/** Issues a new secret for an existing key while preserving its ID, name, app, access, trash and lists. */
	async replaceSecret(dbId: string | null, keyId: ID): Promise<CreatedAccessKey | null> {
		if (dbId === null) return null;
		const secret = this.generateSecret();
		const hash = await hashSecret(secret);
		const keys = this.list(dbId);
		const idx = keys.findIndex((k) => k.id === keyId);
		if (idx < 0) return null;
		const updated: AccessKey = { ...keys[idx]!, hash };
		const next = [...keys];
		next[idx] = updated;
		this.saveKeys(dbId, next);
		return { key: updated, secret };
	}
}

// -- Visibility scope -----------------------------------------------------------------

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
	const pruned = pruneKeyLists(key.lists, state.categories);
	if (pruned === "all") {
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

	const listIds = new Set<ID>(pruned);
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

// -- Per-key per-minute rate limits ---------------------------------------------------

export type RateBucket = "read" | "write" | "trash";

export const RATE_LIMITS: Readonly<Record<RateBucket, number>> = {
	read: 120,
	write: 30,
	trash: 5,
};

export const RATE_WINDOW_MS = 60_000;

export type RateLimitResult =
	| { readonly allowed: true }
	| { readonly allowed: false; readonly limit: number; readonly retryAfterSec: number };

export interface RateLimitExceededInfo {
	readonly key: AccessKey;
	readonly bucket: RateBucket;
	readonly limit: number;
}

/**
 * Rolling 60-second per-key rate limiter for read, write and Trash tool calls.
 * Calls refused by the limit itself do not use up slots further; calls refused for other reasons do.
 * `onLimitExceeded` fires once when a bucket hits its limit and again only after a call is allowed through.
 */
export class RateLimiter {
	private readonly buckets = new Map<string, number[]>();
	private readonly notified = new Set<string>();

	constructor(
		private readonly clock: Clock,
		private readonly onLimitExceeded?: (info: RateLimitExceededInfo) => void,
	) {}

	consume(key: AccessKey, bucket: RateBucket): RateLimitResult {
		const now = this.clock.now().getTime();
		const cutoff = now - RATE_WINDOW_MS;
		const limit = RATE_LIMITS[bucket];
		const mapKey = `${key.id}:${bucket}`;
		const existing = this.buckets.get(mapKey);
		const active = existing === undefined ? [] : existing.filter((t) => t > cutoff);

		if (active.length >= limit) {
			this.buckets.set(mapKey, active);
			const oldest = active[0]!;
			const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
			if (!this.notified.has(mapKey)) {
				this.notified.add(mapKey);
				this.onLimitExceeded?.({ key, bucket, limit });
			}
			return { allowed: false, limit, retryAfterSec };
		}

		active.push(now);
		this.buckets.set(mapKey, active);
		this.notified.delete(mapKey);
		return { allowed: true };
	}
}

// -- Recent activity log --------------------------------------------------------------

export const MAX_ACTIVITY_ENTRIES = 200;

export type ActivityOutcome = "ok" | ToolErrorCode | "internal_error";

/** Short user-facing label for every recorded tool outcome, checked against every error code. */
export const ACTIVITY_OUTCOME_LABELS: Readonly<Record<ActivityOutcome, string>> = {
	ok: "OK",
	not_found: "Not found",
	invalid_input: "Invalid input",
	rate_limited: "Limit reached",
	forbidden_scope: "Not allowed",
	database_read_only: "Database read-only",
	version_conflict: "Changed meanwhile",
	rule_violation: "Rule blocked",
	internal_error: "Error",
};

export function activityOutcomeLabel(outcome: ActivityOutcome): string {
	return ACTIVITY_OUTCOME_LABELS[outcome];
}

export interface ActivityEntry {
	readonly time: Instant;
	readonly keyId: ID;
	readonly keyName: string;
	readonly tool: string;
	readonly outcome: ActivityOutcome;
	readonly taskId: ID | null;
}

export interface StoredAiActivity {
	readonly v: 1;
	readonly entries: readonly ActivityEntry[];
}

const ACTIVITY_OUTCOMES = new Set<string>(["ok", "internal_error", ...TOOL_ERROR_CODES]);

function parseActivityEntry(raw: unknown): ActivityEntry | null {
	if (!isRecord(raw)) return null;
	if (typeof raw.time !== "string" || typeof raw.keyId !== "string" || typeof raw.keyName !== "string") return null;
	if (typeof raw.tool !== "string" || typeof raw.outcome !== "string" || !ACTIVITY_OUTCOMES.has(raw.outcome)) return null;
	if (raw.taskId !== null && typeof raw.taskId !== "string") return null;
	return {
		time: raw.time,
		keyId: raw.keyId,
		keyName: raw.keyName,
		tool: raw.tool,
		outcome: raw.outcome as ActivityOutcome,
		taskId: raw.taskId,
	};
}

function readStoredActivity(raw: unknown): ActivityEntry[] {
	if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.entries)) return [];
	const out: ActivityEntry[] = [];
	for (const item of raw.entries) {
		const parsed = parseActivityEntry(item);
		if (parsed !== null) out.push(parsed);
	}
	return out.slice(0, MAX_ACTIVITY_ENTRIES);
}

/** Per-database recent AI tool call log, kept newest first and capped at 200 entries. */
export class ActivityLog {
	private saveWarned = false;

	constructor(
		private readonly port: AiActivityPort,
		private readonly clock: Clock,
	) {}

	list(dbId: string | null): ActivityEntry[] {
		if (dbId === null) return [];
		try {
			return readStoredActivity(this.port.load(dbId));
		} catch {
			return [];
		}
	}

	record(dbId: string | null, entry: Omit<ActivityEntry, "time">): ActivityEntry | null {
		if (dbId === null) return null;
		const stamped: ActivityEntry = { time: nowInstant(this.clock), ...entry };
		const next = [stamped, ...this.list(dbId)].slice(0, MAX_ACTIVITY_ENTRIES);
		try {
			this.port.save(dbId, { v: 1, entries: next });
		} catch {
			if (!this.saveWarned) {
				this.saveWarned = true;
				console.warn("Logwell: could not save AI app activity.");
			}
		}
		return stamped;
	}
}
