import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SavedAccountSnapshot } from "./saved-accounts"

// ---------------------------------------------------------------------------
// In-memory fake for the ProviderSettingsManager (providers.json)
// ---------------------------------------------------------------------------

type FakeEntry = { settings: Record<string, unknown>; updatedAt: string; tokenSource: string }

const state: { providers: Record<string, FakeEntry>; lastUsedProvider?: string } = { providers: {} }

vi.mock("./provider-migration", () => ({
	getProviderSettingsManager: () => fakeManager,
}))

vi.mock("@/shared/services/Logger", () => ({
	Logger: { error: vi.fn(), log: vi.fn() },
}))

const fakeManager = {
	read: () => JSON.parse(JSON.stringify(state)) as typeof state,
	write: (next: typeof state) => {
		state.providers = next.providers
		state.lastUsedProvider = next.lastUsedProvider
	},
	getProviderSettings: (providerId: string) => state.providers[providerId]?.settings,
	saveProviderSettings: (settings: unknown, options?: { setLastUsed?: boolean; tokenSource?: string }) => {
		const validated = settings as { provider: string }
		state.providers[validated.provider] = {
			settings: validated,
			updatedAt: new Date().toISOString(),
			tokenSource: options?.tokenSource ?? "manual",
		}
		if (options?.setLastUsed !== false) {
			state.lastUsedProvider = validated.provider
		}
		return state
	},
}

// Import after mocks so the factory applies.
const {
	deterministicIdForProviderKey,
	getSavedAccount,
	getSavedAccountByClineAccountId,
	listSavedAccounts,
	migrateAndPurgeSavedAccounts,
	removeSavedAccount,
	saveSavedAccount,
	snapshotCurrentClineAccount,
	updateSavedAccountMetadata,
} = await import("./saved-accounts")

function clineAuthInfo(overrides?: Partial<{ id: string; email: string; displayName: string }>) {
	return {
		idToken: "test-access-token",
		refreshToken: "test-refresh-token",
		expiresAt: 1900000000,
		userInfo: {
			id: overrides?.id ?? "user-1",
			email: overrides?.email ?? "work@example.com",
			displayName: overrides?.displayName ?? "Work",
			organizations: [],
		},
		provider: "cline",
	} as Parameters<typeof snapshotCurrentClineAccount>[0]
}

/** Seeds a raw `saved-account-<keyId>` provider entry directly (bypasses the store API). */
function seedCline(options: { keyId: string; accountId: string; label: string; email: string; lastSwitchedAtMs?: number }) {
	const key = `saved-account-${options.keyId}`
	state.providers[key] = {
		settings: {
			provider: key,
			auth: {
				accessToken: `token-${options.keyId}`,
				accountId: options.accountId,
				metadata: {
					savedAccount: {
						label: options.label,
						email: options.email,
						provider: "cline",
						lastSwitchedAtMs: options.lastSwitchedAtMs,
					},
				},
			},
		},
		updatedAt: new Date().toISOString(),
		tokenSource: "manual",
	}
}

beforeEach(() => {
	state.providers = {}
	state.lastUsedProvider = undefined
})

describe("saved-accounts store", () => {
	it("snapshots the current cline session with full OAuth credentials", () => {
		const snapshot = snapshotCurrentClineAccount(clineAuthInfo())
		expect(snapshot).not.toBeNull()
		expect(snapshot?.provider).toBe("cline")
		expect(snapshot?.label).toBe("work@example.com")
		expect(snapshot?.clineCredentials?.accessToken).toBe("test-access-token")
		// providers.json convention: expiresAt in milliseconds
		expect(snapshot?.clineCredentials?.expiresAt).toBe(1900000000000)
	})

	it("persists the snapshot in providers.json under a saved-account-* key", () => {
		const snapshot = snapshotCurrentClineAccount(clineAuthInfo()) as SavedAccountSnapshot
		const keys = Object.keys(state.providers)
		expect(keys).toHaveLength(1)
		expect(keys[0].startsWith("saved-account-")).toBe(true)
		// Snapshots must never claim the last-used provider slot
		expect(state.lastUsedProvider).toBeUndefined()
		expect(state.providers[keys[0]].settings).toMatchObject({
			provider: `saved-account-${snapshot.id}`,
		})
	})

	it("round-trips a saved cline account through getSavedAccount", () => {
		const snapshot = snapshotCurrentClineAccount(clineAuthInfo()) as SavedAccountSnapshot
		const loaded = getSavedAccount(snapshot.id)
		expect(loaded).toMatchObject({
			id: snapshot.id,
			email: "work@example.com",
			provider: "cline",
			clineCredentials: { accessToken: "test-access-token", accountId: "user-1" },
		})
	})

	it("stores and round-trips API-key based accounts without leaking secrets into metadata", () => {
		const snapshot = saveSavedAccount({
			label: "personal openrouter",
			email: "",
			provider: "openrouter",
			apiKey: "sk-or-test",
			apiKeyField: "openRouterApiKey",
		})
		const loaded = getSavedAccount(snapshot.id)
		expect(loaded?.apiKey).toBe("sk-or-test")
		expect(loaded?.apiKeyField).toBe("openRouterApiKey")
		expect(loaded?.clineCredentials).toBeUndefined()
	})

	it("derives a deterministic, UUID-free id for key providers so re-saving upserts in place", () => {
		const first = saveSavedAccount({
			label: "a",
			email: "",
			provider: "openrouter",
			apiKey: "sk-1",
			apiKeyField: "openRouterApiKey",
		})
		const second = saveSavedAccount({
			label: "b",
			email: "",
			provider: "openrouter",
			apiKey: "sk-2",
			apiKeyField: "openRouterApiKey",
		})
		expect(first.id).toBe(second.id)
		// Must not be a random UUID.
		expect(first.id).not.toMatch(/-[0-9a-f]{4}-/)
		expect(deterministicIdForProviderKey("openrouter", "openRouterApiKey")).toBe(first.id)
		const keys = Object.keys(state.providers).filter((key) => key.startsWith("saved-account-"))
		expect(keys).toEqual([`saved-account-${first.id}`])
		expect(getSavedAccount(first.id)?.apiKey).toBe("sk-2")
	})

	it("never persists the raw usr- user id as an account label", () => {
		const snapshot = snapshotCurrentClineAccount(
			clineAuthInfo({ id: "usr-01M1XYZ", email: "", displayName: "" }),
		) as SavedAccountSnapshot
		expect(snapshot.label).toBe("Cline account")
		// The stored entry (round-tripped) must not expose the raw id either.
		expect(getSavedAccount(snapshot.id)?.label).toBe("Cline account")
	})

	it("migrateAndPurgeSavedAccounts collapses duplicate keys onto the canonical key and repairs raw usr- labels", () => {
		// Two UUID-keyed entries for the same account: the freshest one was
		// written before the email was known (raw usr- label), the stale one
		// carries the real email.
		seedCline({
			keyId: "11111111-1111-1111-1111-111111111111",
			accountId: "usr-aaa",
			label: "usr-aaa",
			email: "",
			lastSwitchedAtMs: 600,
		})
		seedCline({
			keyId: "22222222-2222-2222-2222-222222222222",
			accountId: "usr-aaa",
			label: "a@b.com",
			email: "a@b.com",
			lastSwitchedAtMs: 100,
		})

		const result = migrateAndPurgeSavedAccounts()
		expect(result.purged).toBe(2)

		const keys = Object.keys(state.providers).filter((key) => key.startsWith("saved-account-"))
		expect(keys).toEqual(["saved-account-usr-aaa"])
		const surviving = getSavedAccount("usr-aaa")
		expect(surviving?.label).toBe("a@b.com")
		expect(surviving?.email).toBe("a@b.com")
		expect(surviving?.clineCredentials?.accountId).toBe("usr-aaa")
	})

	it("migrateAndPurgeSavedAccounts is idempotent and leaves a canonical store untouched", () => {
		snapshotCurrentClineAccount(clineAuthInfo({ id: "usr-ok", email: "ok@example.com" }))
		const before = JSON.stringify(state.providers)
		migrateAndPurgeSavedAccounts()
		const after = JSON.stringify(state.providers)
		expect(after).toBe(before)
	})

	it("lists accounts sorted by label", () => {
		saveSavedAccount({
			label: "zeta",
			email: "",
			provider: "cline",
			clineCredentials: { accessToken: "a", accountId: "usr-zeta" },
		})
		saveSavedAccount({
			label: "alpha",
			email: "",
			provider: "cline",
			clineCredentials: { accessToken: "b", accountId: "usr-alpha" },
		})
		const labels = listSavedAccounts().map((account) => account.label)
		expect(labels).toEqual(["alpha", "zeta"])
	})

	it("removes a saved account and reports the removal", () => {
		const snapshot = saveSavedAccount({ label: "x", email: "", provider: "cline", clineCredentials: { accessToken: "a" } })
		expect(removeSavedAccount(snapshot.id)).toBe(true)
		expect(getSavedAccount(snapshot.id)).toBeNull()
		expect(removeSavedAccount(snapshot.id)).toBe(false)
	})

	it("rejects ids with invalid characters", () => {
		expect(getSavedAccount("../escape")).toBeNull()
		expect(removeSavedAccount("../escape")).toBe(false)
	})

	it("refuses to snapshot when there is no active session", () => {
		const empty = { idToken: "", userInfo: undefined } as unknown as Parameters<typeof snapshotCurrentClineAccount>[0]
		expect(snapshotCurrentClineAccount(empty)).toBeNull()
	})

	it("uses the Cline account id as a deterministic snapshot id so re-snapshotting updates in place", () => {
		const first = snapshotCurrentClineAccount(clineAuthInfo({ id: "user-1" })) as SavedAccountSnapshot
		expect(first.id).toBe("user-1")

		// Snapshotting the same account again upserts the same provider slot.
		snapshotCurrentClineAccount(clineAuthInfo({ id: "user-1", email: "updated@example.com" })) as SavedAccountSnapshot
		const keys = Object.keys(state.providers).filter((key) => key.startsWith("saved-account-"))
		expect(keys).toEqual([`saved-account-${first.id}`])
		expect(getSavedAccount("user-1")?.email).toBe("updated@example.com")
	})

	it("stores and round-trips the needs-reauth flag and last-switched timestamp", () => {
		const snapshot = saveSavedAccount({
			label: "x",
			email: "",
			provider: "cline",
			clineCredentials: { accessToken: "a" },
			needsReauth: true,
			lastSwitchedAtMs: 12345,
		})
		const loaded = getSavedAccount(snapshot.id)
		expect(loaded?.needsReauth).toBe(true)
		expect(loaded?.lastSwitchedAtMs).toBe(12345)

		const updated = updateSavedAccountMetadata(snapshot.id, { needsReauth: false, lastSwitchedAtMs: 67890 })
		expect(updated?.needsReauth).toBe(false)
		expect(updated?.lastSwitchedAtMs).toBe(67890)
		expect(getSavedAccount(snapshot.id)?.needsReauth).toBe(false)
	})

	it("updates metadata without disturbing stored secrets", () => {
		const snapshot = saveSavedAccount({
			label: "x",
			email: "",
			provider: "cline",
			clineCredentials: { accessToken: "secret-a", refreshToken: "secret-r" },
		})
		updateSavedAccountMetadata(snapshot.id, { needsReauth: true })
		const loaded = getSavedAccount(snapshot.id)
		expect(loaded?.clineCredentials?.accessToken).toBe("secret-a")
		expect(loaded?.clineCredentials?.refreshToken).toBe("secret-r")
	})

	it("returns null when updating an unknown account", () => {
		expect(updateSavedAccountMetadata("missing", { needsReauth: true })).toBeNull()
	})

	it("finds a cline account by its Cline account id via the canonical key", () => {
		snapshotCurrentClineAccount(clineAuthInfo({ id: "user-9" })) as SavedAccountSnapshot
		expect(getSavedAccountByClineAccountId("user-9")?.id).toBe("user-9")
		expect(getSavedAccountByClineAccountId("nope")).toBeNull()
	})
})
