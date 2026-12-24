import { describe, expect, it, vi } from "vitest";
import {
	AccessKeyStore,
	ActivityLog,
	KEY_PREFIX,
	MAX_ACTIVITY_ENTRIES,
	RATE_LIMITS,
	RATE_WINDOW_MS,
	RateLimiter,
	type RateBucket,
	constantTimeEqual,
	hashSecret,
} from "../../src/app/integrations/keys";
import { MemoryAiActivity, MemoryAiKeys } from "../../src/app/ports";
import { INBOX_ID } from "../../src/domain/types";
import { expectDomainError } from "./harness";
import { integrationsHarness, makeKey } from "./integrations-harness";

describe("AI access keys, rate limits and recent activity (#282)", () => {
	describe("key generation, hashing and verification", () => {
		it("generates an lwk_ secret with 32 random bytes and stores only its SHA-256 hash", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			expect(dbId).not.toBeNull();

			const created = await h.keyStore.create(dbId, { name: "Claude Code", app: "claude-code" });
			expect(created.secret).toMatch(new RegExp(`^${KEY_PREFIX}[0-9a-f]{64}$`));
			expect(created.key.hash).toBe(await hashSecret(created.secret));
			expect(created.key.hash).toMatch(/^[0-9a-f]{64}$/);
			expect(created.key.access).toBe("read");
			expect(created.key.trash).toBe(false);
			expect(created.key.lists).toBe("all");

			// Serialized storage never holds the raw secret.
			const storedJson = JSON.stringify(h.keysPort.load(dbId!));
			expect(storedJson).not.toContain(created.secret);
			expect(storedJson).not.toContain(KEY_PREFIX);
			expect(storedJson).toContain(created.key.hash);

			// Two keys never share a secret or id.
			const second = await h.keyStore.create(dbId, { name: "VS Code", app: "vs-code" });
			expect(second.secret).not.toBe(created.secret);
			expect(second.key.id).not.toBe(created.key.id);
		});

		it("verifies a matching secret and rejects wrong, truncated, empty or hashed secrets", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			const { key, secret } = await h.keyStore.create(dbId, { name: "Work assistant", app: "claude-code" });

			expect(await h.keyStore.verify(dbId, secret)).toEqual(key);
			expect(await h.keyStore.verify(dbId, secret.slice(0, -1))).toBeNull();
			expect(await h.keyStore.verify(dbId, `${secret}0`)).toBeNull();
			expect(await h.keyStore.verify(dbId, `${KEY_PREFIX}${"f".repeat(64)}`)).toBeNull();
			expect(await h.keyStore.verify(dbId, key.hash)).toBeNull();
			expect(await h.keyStore.verify(dbId, "")).toBeNull();
			expect(await h.keyStore.verify(dbId, "not-a-key")).toBeNull();
		});

		it("compares strings in constant time across equal and differing lengths", () => {
			expect(constantTimeEqual("abcdef", "abcdef")).toBe(true);
			expect(constantTimeEqual("abcdef", "abcdeg")).toBe(false);
			expect(constantTimeEqual("abcdef", "abcde")).toBe(false);
			expect(constantTimeEqual("", "")).toBe(true);
			expect(constantTimeEqual("", "a")).toBe(false);
		});

		it("forces trash to false when access is read and rejects empty key names", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();

			const created = await h.keyStore.create(dbId, {
				name: "  Read key  ",
				app: "claude-desktop",
				access: "read",
				trash: true,
			});
			expect(created.key.name).toBe("Read key");
			expect(created.key.access).toBe("read");
			expect(created.key.trash).toBe(false);

			await expectDomainError(
				h.keyStore.create(dbId, { name: "   ", app: "vs-code" }),
				"InvalidValue",
				"Key name cannot be empty.",
			);
			expect(h.keyStore.list(dbId)).toHaveLength(1);
		});
	});

	describe("revoking and replacing secrets", () => {
		it("stops a revoked key immediately", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			const { key, secret } = await h.keyStore.create(dbId, { name: "Desktop", app: "claude-desktop" });

			expect(await h.keyStore.verify(dbId, secret)).not.toBeNull();
			expect(h.keyStore.revoke(dbId, key.id)).toBe(true);
			expect(h.keyStore.revoke(dbId, key.id)).toBe(false);
			expect(await h.keyStore.verify(dbId, secret)).toBeNull();
			expect(h.keyStore.list(dbId)).toEqual([]);
			expect(h.keysPort.load(dbId!)).toBeNull();
		});

		it("replaces a secret while keeping id, name, app, access, trash and lists", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			const work = await h.app.categories.create("Work");

			const created = await h.keyStore.create(dbId, {
				name: "Work assistant",
				app: "vs-code",
				access: "write",
				trash: true,
				lists: [INBOX_ID, work.id],
			});

			const replaced = await h.keyStore.replaceSecret(dbId, created.key.id);
			expect(replaced).not.toBeNull();
			expect(replaced!.secret).toMatch(new RegExp(`^${KEY_PREFIX}[0-9a-f]{64}$`));
			expect(replaced!.secret).not.toBe(created.secret);
			expect(replaced!.key.hash).not.toBe(created.key.hash);

			// Metadata and permissions stay identical.
			expect(replaced!.key.id).toBe(created.key.id);
			expect(replaced!.key.name).toBe("Work assistant");
			expect(replaced!.key.app).toBe("vs-code");
			expect(replaced!.key.access).toBe("write");
			expect(replaced!.key.trash).toBe(true);
			expect(replaced!.key.lists).toEqual([INBOX_ID, work.id]);

			// Old secret stops immediately; new secret works; neither raw secret is stored.
			expect(await h.keyStore.verify(dbId, created.secret)).toBeNull();
			expect(await h.keyStore.verify(dbId, replaced!.secret)).toEqual(replaced!.key);
			const storedJson = JSON.stringify(h.keysPort.load(dbId!));
			expect(storedJson).not.toContain(created.secret);
			expect(storedJson).not.toContain(replaced!.secret);

			expect(await h.keyStore.replaceSecret(dbId, "missing-id")).toBeNull();
		});
	});

	describe("per-database isolation, placeholder safety and deleted list pruning", () => {
		it("isolates keys by database ID and stores nothing when dbId is null", async () => {
			const port = new MemoryAiKeys();
			const store = new AccessKeyStore(port);

			const keyA = await store.create("db-a", { name: "Key A", app: "claude-code" });
			const keyB = await store.create("db-b", { name: "Key B", app: "vs-code" });

			expect(await store.verify("db-a", keyA.secret)).toEqual(keyA.key);
			expect(await store.verify("db-b", keyA.secret)).toBeNull();
			expect(await store.verify("db-a", keyB.secret)).toBeNull();
			expect(store.list("db-a").map((k) => k.id)).toEqual([keyA.key.id]);
			expect(store.list("db-b").map((k) => k.id)).toEqual([keyB.key.id]);

			// Damaged placeholder (dbId === null) stores and accepts nothing.
			expect(store.list(null)).toEqual([]);
			expect(await store.verify(null, keyA.secret)).toBeNull();
			expect(store.revoke(null, keyA.key.id)).toBe(false);
			expect(await store.replaceSecret(null, keyA.key.id)).toBeNull();
			await expectDomainError(store.create(null, { name: "Blocked", app: "claude-code" }), "ReadOnly");
		});

		it("drops deleted list IDs when keys are read or verified against current categories", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			const work = await h.app.categories.create("Work");
			const home = await h.app.categories.create("Home");

			const { key, secret } = await h.keyStore.create(dbId, {
				name: "Scoped",
				app: "claude-code",
				lists: [work.id, home.id],
			});
			const allKey = await h.keyStore.create(dbId, { name: "All", app: "vs-code", lists: "all" });

			await h.app.categories.delete(home.id);

			const listed = h.keyStore.list(dbId, h.app.store.state.categories);
			expect(listed.find((k) => k.id === key.id)?.lists).toEqual([work.id]);
			expect(listed.find((k) => k.id === allKey.key.id)?.lists).toBe("all");

			// Pruned list IDs are persisted so even without categories they stay dropped.
			expect(h.keyStore.list(dbId).find((k) => k.id === key.id)?.lists).toEqual([work.id]);

			// Deleting the last list leaves [] (never "all").
			await h.app.categories.delete(work.id);
			const verified = await h.keyStore.verify(dbId, secret, h.app.store.state.categories);
			expect(verified?.lists).toEqual([]);
		});

		it("ignores malformed or unknown-version key payloads safely", async () => {
			const port = new MemoryAiKeys();
			const store = new AccessKeyStore(port);
			port.save("db-bad", { v: 2, keys: [] } as unknown as never);
			expect(store.list("db-bad")).toEqual([]);
			expect(await store.verify("db-bad", `${KEY_PREFIX}${"a".repeat(64)}`)).toBeNull();
		});
	});

	describe("per-key per-minute rate limits", () => {
		it.each<{ bucket: RateBucket; limit: number }>([
			{ bucket: "read", limit: RATE_LIMITS.read },
			{ bucket: "write", limit: RATE_LIMITS.write },
			{ bucket: "trash", limit: RATE_LIMITS.trash },
		])("enforces $limit $bucket calls per rolling 60s window and resets after 60s", async ({ bucket, limit }) => {
			const h = await integrationsHarness();
			const exceeded = vi.fn();
			const limiter = new RateLimiter(h.clock, exceeded);
			const keyA = makeKey({ id: "k-a", name: "Key A" });
			const keyB = makeKey({ id: "k-b", name: "Key B" });

			for (let i = 0; i < limit; i++) {
				expect(limiter.consume(keyA, bucket)).toEqual({ allowed: true });
			}
			expect(exceeded).not.toHaveBeenCalled();

			// Next call within the window is refused and fires the callback.
			h.clock.advance(10_000);
			const blocked = limiter.consume(keyA, bucket);
			expect(blocked.allowed).toBe(false);
			if (!blocked.allowed) {
				expect(blocked.limit).toBe(limit);
				expect(blocked.retryAfterSec).toBe(50);
			}
			expect(exceeded).toHaveBeenCalledTimes(1);
			expect(exceeded).toHaveBeenCalledWith({ key: keyA, bucket, limit });

			// Another key is unaffected.
			expect(limiter.consume(keyB, bucket)).toEqual({ allowed: true });

			// After the full 60s window passes, keyA can call again.
			h.clock.advance(RATE_WINDOW_MS - 10_000);
			expect(limiter.consume(keyA, bucket)).toEqual({ allowed: true });
		});

		it("keeps read, write and trash buckets separate and clears state when a key is revoked", async () => {
			const h = await integrationsHarness();
			const limiter = new RateLimiter(h.clock);
			const key = makeKey({ id: "k-sep" });

			for (let i = 0; i < RATE_LIMITS.trash; i++) {
				expect(limiter.consume(key, "trash").allowed).toBe(true);
			}
			expect(limiter.consume(key, "trash").allowed).toBe(false);
			expect(limiter.consume(key, "read").allowed).toBe(true);
			expect(limiter.consume(key, "write").allowed).toBe(true);

			limiter.clearKey(key.id);
			expect(limiter.consume(key, "trash").allowed).toBe(true);
		});
	});

	describe("recent activity log", () => {
		it("stores newest-first entries, caps at 200 and isolates per database", async () => {
			const h = await integrationsHarness();
			const port = new MemoryAiActivity();
			const log = new ActivityLog(port, h.clock);

			for (let i = 1; i <= MAX_ACTIVITY_ENTRIES + 25; i++) {
				h.clock.advance(1_000);
				log.record("db-1", {
					keyId: "k-1",
					keyName: "Claude Code",
					tool: "logwell_get_task",
					outcome: i % 10 === 0 ? "not_found" : "ok",
					taskId: i % 10 === 0 ? null : `t-${i}`,
				});
			}

			const entries = log.list("db-1");
			expect(entries).toHaveLength(MAX_ACTIVITY_ENTRIES);
			expect(entries[0]!.taskId).toBe(`t-${MAX_ACTIVITY_ENTRIES + 25}`);
			expect(entries[MAX_ACTIVITY_ENTRIES - 1]!.taskId).toBe("t-26");
			expect(entries[0]!.time > entries[1]!.time).toBe(true);

			// Isolated per database and safe when dbId is null.
			expect(log.list("db-2")).toEqual([]);
			expect(log.list(null)).toEqual([]);
			expect(
				log.record(null, {
					keyId: "k-1",
					keyName: "Claude Code",
					tool: "logwell_get_overview",
					outcome: "ok",
					taskId: null,
				}),
			).toBeNull();

			log.clear("db-1");
			expect(log.list("db-1")).toEqual([]);
			expect(port.load("db-1")).toBeNull();
		});
	});
});
