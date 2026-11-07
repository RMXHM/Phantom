// Quick Account Switcher — persisted account snapshots.
//
// Stores snapshots of account credentials inside the SDK's providers.json
// (single source of truth for credentials, same file the active session
// uses). Each snapshot is stored as a dedicated provider entry keyed
// `saved-account-<id>`:
//
//   - "cline" accounts: full OAuth credential set (accessToken, refreshToken,
//     expiresAt, accountId) so a switch is a pure local credential swap.
//   - API-key based providers (openrouter, requesty, hicap, ...): the API key
//     plus the apiConfiguration field name it belongs to.
//
// Display metadata (label, email, source provider) lives in
// auth.metadata.savedAccount. Secrets never leave the extension host — the
// proto SavedAccount message fields api_key/api_key_field are intentionally
// left unpopulated in list responses.

import { createHash } from "node:crypto"
import { Logger } from "@/shared/services/Logger"
import type { ClineAuthInfo } from "./auth-service"
import { getProviderSettingsManager } from "./provider-migration"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SavedClineCredentials {
	accessToken: string
	refreshToken?: string
	expiresAt?: number // milliseconds since epoch (providers.json convention)
	accountId?: string
}

export interface SavedAccountSnapshot {
	id: string
	label: string
	email: string
	/** Provider discriminator: "cline" for Cline platform accounts, otherwise e.g. "openrouter". */
	provider: string
	/** For key-based providers: the API key. Never exposed to the webview. */
	apiKey?: string
	/** For key-based providers: the apiConfiguration field (e.g. "openRouterApiKey"). */
	apiKeyField?: string
	/** For "cline" accounts: the full OAuth credential snapshot. */
	clineCredentials?: SavedClineCredentials
	/**
	 * Whether the snapshot's stored credentials were rejected by the Cline API
	 * (expired/revoked refresh token). The account is kept in the switcher but
	 * flagged so the UI can prompt for a re-login instead of failing silently.
	 */
	needsReauth?: boolean
	/** When the snapshot was last made the active session (ms since epoch). */
	lastSwitchedAtMs?: number
}

const SAVED_ACCOUNT_PREFIX = "saved-account-"
const METADATA_KEY = "savedAccount"

type SavedAccountMetadata = {
	label?: string
	email?: string
	provider?: string
	apiKeyField?: string
	needsReauth?: boolean
	lastSwitchedAtMs?: number
}

function storageKeyForId(id: string): string {
	return `${SAVED_ACCOUNT_PREFIX}${id}`
}

function isValidId(id: string): boolean {
	return /^[a-zA-Z0-9-]+$/.test(id)
}

/**
 * Returns a short, filesystem-safe deterministic hash of an arbitrary identity
 * seed (e.g. an email or provider key field). Used to derive a stable
 * `saved-account-<id>` key without ever falling back to a random UUID, so the
 * same logical account always maps to the same storage slot.
 */
function stableIdFromSeed(seed: string): string {
	return createHash("sha256").update(`saved-account:${seed}`).digest("hex").slice(0, 20)
}

/**
 * Deterministic snapshot id for a key-based provider, derived from the
 * provider name and its apiConfiguration field. Re-saving the same provider
 * key always upserts the same `saved-account-<id>` entry instead of creating
 * an orphaned duplicate.
 */
export function deterministicIdForProviderKey(provider: string, apiKeyField: string): string {
	return stableIdFromSeed(`key:${provider}:${apiKeyField}`)
}

/**
 * Deterministic snapshot id for a "cline" account. Prefers the account id
 * (WorkOS user id) when present; otherwise derives a stable hash from the
 * email. Never returns a random id.
 */
function deterministicIdForCline(accountId: string | undefined, email: string): string {
	if (accountId && isValidId(accountId)) {
		return accountId
	}
	if (accountId) {
		return stableIdFromSeed(`cline-account:${accountId}`)
	}
	return stableIdFromSeed(`cline-email:${email.toLowerCase()}`)
}

function readEntry(storageKey: string): SavedAccountSnapshot | null {
	try {
		const manager = getProviderSettingsManager()
		const settings = manager.getProviderSettings(storageKey)
		if (!settings?.auth) {
			return null
		}
		const meta = (settings.auth.metadata?.[METADATA_KEY] ?? {}) as SavedAccountMetadata
		const auth = settings.auth as {
			accessToken?: string
			refreshToken?: string
			expiresAt?: number
			accountId?: string
			apiKey?: string
		}
		const id = storageKey.slice(SAVED_ACCOUNT_PREFIX.length)

		if (auth.accessToken) {
			return {
				id,
				label:
					meta.label ??
					meta.email ??
					(meta.provider === "cline" ? "Cline account" : `${meta.provider ?? "provider"} account`),
				email: meta.email ?? "",
				provider: meta.provider ?? "cline",
				needsReauth: meta.needsReauth ?? false,
				lastSwitchedAtMs: meta.lastSwitchedAtMs,
				clineCredentials: {
					accessToken: auth.accessToken,
					refreshToken: auth.refreshToken,
					expiresAt: auth.expiresAt,
					accountId: auth.accountId,
				},
			}
		}
		if (auth.apiKey) {
			return {
				id,
				label: meta.label ?? `${meta.provider ?? "provider"} account`,
				email: meta.email ?? "",
				provider: meta.provider ?? "",
				needsReauth: meta.needsReauth ?? false,
				lastSwitchedAtMs: meta.lastSwitchedAtMs,
				apiKey: auth.apiKey,
				apiKeyField: meta.apiKeyField,
			}
		}
		return null
	} catch (error) {
		Logger.error("[SavedAccounts] Failed to read saved account entry:", error)
		return null
	}
}

function writeEntry(snapshot: SavedAccountSnapshot): void {
	const manager = getProviderSettingsManager()
	const storageKey = storageKeyForId(snapshot.id)
	const auth: Record<string, unknown> = {
		metadata: {
			[METADATA_KEY]: {
				label: snapshot.label,
				email: snapshot.email,
				provider: snapshot.provider,
				apiKeyField: snapshot.apiKeyField,
				needsReauth: snapshot.needsReauth ?? false,
				lastSwitchedAtMs: snapshot.lastSwitchedAtMs,
			} satisfies SavedAccountMetadata,
		},
	}
	if (snapshot.clineCredentials) {
		auth.accessToken = snapshot.clineCredentials.accessToken
		if (snapshot.clineCredentials.refreshToken !== undefined) {
			auth.refreshToken = snapshot.clineCredentials.refreshToken
		}
		if (snapshot.clineCredentials.expiresAt !== undefined) {
			auth.expiresAt = snapshot.clineCredentials.expiresAt
		}
		if (snapshot.clineCredentials.accountId !== undefined) {
			auth.accountId = snapshot.clineCredentials.accountId
		}
	} else if (snapshot.apiKey) {
		auth.apiKey = snapshot.apiKey
	}

	manager.saveProviderSettings(
		{
			provider: storageKey,
			auth,
		},
		// Never claim the last-used slot — snapshots are not providers the
		// session resolver should pick up.
		{ tokenSource: "manual", setLastUsed: false },
	)
}

// ---------------------------------------------------------------------------
// Migration & dedup
// ---------------------------------------------------------------------------

/** True when the automated account-store migration has already run this session. */
let hasRunMigration = false

function normalizeEmail(email: string): string {
	return (email ?? "").trim().toLowerCase()
}

/** True when a label is empty, a placeholder, or still the raw WorkOS user id (`usr-…`). */
function isRawUserIdLabel(label: string): boolean {
	const trimmed = (label ?? "").trim()
	if (!trimmed || trimmed === "Cline account") {
		return true
	}
	return /^usr-/.test(trimmed) && !trimmed.includes("@")
}

/**
 * Groups a saved-account entry by its logical identity so duplicates can be
 * collapsed. Returns the group key plus the canonical deterministic id the
 * group should be stored under. Returns null when the entry has no usable
 * identity signal — such entries are kept untouched as singletons.
 */
function identityForSnapshot(snapshot: SavedAccountSnapshot): { groupKey: string; canonicalId: string } | null {
	if (snapshot.clineCredentials) {
		const accountId = (snapshot.clineCredentials.accountId ?? "").trim()
		const email = normalizeEmail(snapshot.email)
		if (accountId) {
			return { groupKey: `cline:${accountId}`, canonicalId: deterministicIdForCline(accountId, snapshot.email) }
		}
		if (email) {
			return { groupKey: `cline:${email}`, canonicalId: deterministicIdForCline(undefined, email) }
		}
		return null
	}
	if (snapshot.apiKeyField) {
		return {
			groupKey: `key:${snapshot.provider}:${snapshot.apiKeyField}`,
			canonicalId: deterministicIdForProviderKey(snapshot.provider, snapshot.apiKeyField),
		}
	}
	return null
}

/**
 * Scans providers.json for all `saved-account-*` entries, groups them by
 * logical identity (Cline account id / email, or provider key field), keeps
 * only the single most recently updated snapshot per account, merges any
 * missing display metadata (label/email) into the survivor, unifies it under
 * the deterministic canonical key, and deletes every stale/duplicate key.
 *
 * Idempotent: runs at most once per process and is a safe no-op once the store
 * is canonical. Callers should invoke it before listing so the Quick Account
 * Switcher never renders duplicate options.
 */
export function migrateAndPurgeSavedAccounts(): { purged: number; canonicalized: number } {
	if (hasRunMigration) {
		return { purged: 0, canonicalized: 0 }
	}
	try {
		const manager = getProviderSettingsManager()
		const state = manager.read()
		const storageKeys = Object.keys(state.providers).filter((key) => key.startsWith(SAVED_ACCOUNT_PREFIX))
		if (storageKeys.length === 0) {
			hasRunMigration = true
			return { purged: 0, canonicalized: 0 }
		}

		// 1. Group every parseable entry by its logical identity.
		const groups = new Map<string, { key: string; snapshot: SavedAccountSnapshot }[]>()
		for (const key of storageKeys) {
			const snapshot = readEntry(key)
			if (!snapshot) {
				continue
			}
			const identity = identityForSnapshot(snapshot)
			if (!identity) {
				groups.set(`singleton:${key}`, [{ key, snapshot }])
				continue
			}
			groups.set(identity.groupKey, [...(groups.get(identity.groupKey) ?? []), { key, snapshot }])
		}

		let purged = 0
		let canonicalized = 0
		const canonicalWrites: SavedAccountSnapshot[] = []
		const keysToDelete = new Set<string>()

		for (const members of groups.values()) {
			const firstIdentity = identityForSnapshot(members[0].snapshot)
			// Isolated singleton with no identity signal — leave untouched.
			if (members.length === 1 && !firstIdentity) {
				continue
			}
			// Lone entry under a non-canonical key — re-home it.
			if (members.length === 1) {
				const canonicalKey = storageKeyForId(firstIdentity!.canonicalId)
				if (members[0].key === canonicalKey) {
					continue
				}
				canonicalWrites.push({ ...members[0].snapshot, id: firstIdentity!.canonicalId })
				keysToDelete.add(members[0].key)
				purged++
				canonicalized++
				continue
			}

			// 2. Pick the most recently updated snapshot as the survivor.
			const survivor = members.slice().sort((a, b) => {
				const recency = (b.snapshot.lastSwitchedAtMs ?? 0) - (a.snapshot.lastSwitchedAtMs ?? 0)
				if (recency !== 0) {
					return recency
				}
				const expiry = (b.snapshot.clineCredentials?.expiresAt ?? 0) - (a.snapshot.clineCredentials?.expiresAt ?? 0)
				if (expiry !== 0) {
					return expiry
				}
				return b.key.localeCompare(a.key)
			})[0]
			const identity = identityForSnapshot(survivor.snapshot)
			if (!identity) {
				continue
			}

			// 3. Merge missing display metadata from the losing entries so a
			//    survivor that stored a raw `usr-…` label or no email is fixed.
			const candidates = members.map((m) => ({ label: m.snapshot.label, email: m.snapshot.email }))
			const email = survivor.snapshot.email || candidates.find((c) => c.email)?.email || ""
			let bestLabel = candidates.find((c) => !isRawUserIdLabel(c.label))?.label ?? ""
			if (isRawUserIdLabel(survivor.snapshot.label) && (email || bestLabel)) {
				bestLabel = email || bestLabel
			}
			const label =
				bestLabel && !isRawUserIdLabel(bestLabel)
					? bestLabel
					: survivor.snapshot.provider === "cline"
						? "Cline account"
						: `${survivor.snapshot.provider} account`

			const canonicalKey = storageKeyForId(identity.canonicalId)
			const survivorKeyIsCanonical = members.some((m) => m.key === canonicalKey)
			const needsWrite = label !== survivor.snapshot.label || email !== survivor.snapshot.email || !survivorKeyIsCanonical
			if (needsWrite) {
				canonicalWrites.push({ ...survivor.snapshot, id: identity.canonicalId, label, email })
			}
			for (const member of members) {
				if (member.key === canonicalKey) {
					continue
				}
				keysToDelete.add(member.key)
				purged++
			}
			if (needsWrite) {
				canonicalized++
			}
		}

		// 4. Apply: upsert canonical survivors, then delete stale keys.
		for (const snapshot of canonicalWrites) {
			writeEntry(snapshot)
		}
		if (keysToDelete.size > 0) {
			const latest = manager.read()
			const providers = { ...latest.providers }
			let removedAny = false
			for (const key of keysToDelete) {
				if (providers[key]) {
					delete providers[key]
					removedAny = true
				}
			}
			if (removedAny) {
				manager.write({ ...latest, providers })
			}
		}

		hasRunMigration = true
		Logger.log(`[SavedAccounts] Migration complete: purged=${purged} canonicalized=${canonicalized}`)
		return { purged, canonicalized }
	} catch (error) {
		Logger.error("[SavedAccounts] Migration failed; storage left untouched:", error)
		return { purged: 0, canonicalized: 0 }
	}
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Lists all saved account snapshots, ordered by label. */
export function listSavedAccounts(): SavedAccountSnapshot[] {
	try {
		// Purge stale/duplicate entries before reading so the switcher never
		// renders multiple options for the same account.
		migrateAndPurgeSavedAccounts()
		const manager = getProviderSettingsManager()
		const providers = manager.read().providers
		const snapshots: SavedAccountSnapshot[] = []
		for (const key of Object.keys(providers)) {
			if (!key.startsWith(SAVED_ACCOUNT_PREFIX)) {
				continue
			}
			const snapshot = readEntry(key)
			if (snapshot) {
				snapshots.push(snapshot)
			}
		}
		return snapshots.sort((a, b) => a.label.localeCompare(b.label))
	} catch (error) {
		Logger.error("[SavedAccounts] Failed to list saved accounts:", error)
		return []
	}
}

/** Returns one snapshot, or null when the id is unknown. */
export function getSavedAccount(id: string): SavedAccountSnapshot | null {
	if (!isValidId(id)) {
		return null
	}
	return readEntry(storageKeyForId(id))
}

/**
 * Persists a snapshot. The storage key is always deterministic — the caller's
 * `id` when present, otherwise derived from the snapshot identity — so saving
 * the same account twice always upserts in place and never generates a random
 * UUID key.
 */
export function saveSavedAccount(snapshot: Omit<SavedAccountSnapshot, "id"> & { id?: string }): SavedAccountSnapshot {
	const full: SavedAccountSnapshot = {
		...snapshot,
		id:
			snapshot.id && isValidId(snapshot.id)
				? snapshot.id
				: deterministicIdForCline(snapshot.clineCredentials?.accountId, snapshot.email ?? ""),
	}
	// Key-based providers never accept a caller-supplied id — their slot must
	// always derive from (provider, apiKeyField) so re-saving upserts in place.
	if (snapshot.apiKey && snapshot.apiKeyField) {
		full.id = deterministicIdForProviderKey(snapshot.provider, snapshot.apiKeyField)
	}
	writeEntry(full)
	return full
}

/** Snapshots the currently active Cline platform session as a saved account. */
export function snapshotCurrentClineAccount(authInfo: ClineAuthInfo, label?: string): SavedAccountSnapshot | null {
	if (!authInfo.idToken || !authInfo.userInfo?.id) {
		return null
	}
	// Deterministic id = the Cline account id. Re-snapshotting the same user
	// updates the same `saved-account-<accountId>` entry in place (refresh-token
	// rotation) instead of creating an orphaned duplicate.
	const id = authInfo.userInfo.id
	return saveSavedAccount({
		id,
		label: label || authInfo.userInfo.email || authInfo.userInfo.displayName || "Cline account",
		email: authInfo.userInfo.email ?? "",
		provider: "cline",
		clineCredentials: {
			accessToken: authInfo.idToken,
			refreshToken: authInfo.refreshToken,
			// providers.json convention: milliseconds since epoch
			expiresAt: authInfo.expiresAt ? authInfo.expiresAt * 1000 : undefined,
			accountId: authInfo.userInfo.id,
		},
	})
}

/**
 * Finds a cline saved account by its Cline account id. Matches either the
 * deterministic `saved-account-<accountId>` id or any snapshot whose stored
 * credentials reference that account id (covers snapshots created before the
 * deterministic-id change).
 */
export function getSavedAccountByClineAccountId(accountId: string): SavedAccountSnapshot | null {
	if (!isValidId(accountId)) {
		return null
	}
	// Fast path: the canonical deterministic key.
	const canonical = getSavedAccount(accountId)
	if (canonical && canonical.provider === "cline" && canonical.clineCredentials?.accountId === accountId) {
		return canonical
	}
	// Fallback: scan for any cline snapshot tied to this account.
	for (const snapshot of listSavedAccounts()) {
		if (snapshot.provider === "cline" && snapshot.clineCredentials?.accountId === accountId) {
			return snapshot
		}
	}
	return null
}

/**
 * Updates the credential-invariant metadata of a saved account (e.g. the
 * `needsReauth` flag, `lastSwitchedAtMs`, or its display `label`/`email`)
 * without touching its stored secrets. Returns the updated snapshot, or null
 * when the id is unknown.
 */
export function updateSavedAccountMetadata(
	id: string,
	update: Partial<Pick<SavedAccountSnapshot, "needsReauth" | "lastSwitchedAtMs" | "label" | "email">>,
): SavedAccountSnapshot | null {
	const existing = getSavedAccount(id)
	if (!existing) {
		return null
	}
	const next: SavedAccountSnapshot = {
		...existing,
		needsReauth: update.needsReauth ?? existing.needsReauth,
		lastSwitchedAtMs: update.lastSwitchedAtMs ?? existing.lastSwitchedAtMs,
		label: update.label ?? existing.label,
		email: update.email ?? existing.email,
	}
	writeEntry(next)
	return next
}

/** Removes a saved account. Returns true when something was removed. */
export function removeSavedAccount(id: string): boolean {
	if (!isValidId(id)) {
		return false
	}
	try {
		const manager = getProviderSettingsManager()
		const storageKey = storageKeyForId(id)
		const state = manager.read()
		if (!state.providers[storageKey]) {
			return false
		}
		const providers = { ...state.providers }
		delete providers[storageKey]
		manager.write({ ...state, providers })
		return true
	} catch (error) {
		Logger.error("[SavedAccounts] Failed to remove saved account:", error)
		return false
	}
}
