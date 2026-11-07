//
// Per-panel configuration overlay (Parallel Task Windows).
//
// StateManager (and providers.json) is a process-wide singleton: every
// Controller — the sidebar's and each parallel panel's — shares it. Without an
// overlay, changing the model/provider/API key or account in one parallel
// window mutates that shared store and every open window switches with it.
//
// This module adds a session-scoped, in-memory overlay keyed by panel id.
// Precedence: fields a panel has explicitly changed override the global
// configuration; unset fields follow the global value ("follow until you
// diverge"). The overlay is never persisted — parallel windows die with the
// window, and the sidebar keeps writing the global store exactly as before.

import type { ApiConfiguration } from "@shared/api"
import { Logger } from "@/shared/services/Logger"
import type { AuthService } from "./auth-service"
import { getSavedAccount } from "./saved-accounts"

/**
 * The per-panel configuration override for a single parallel task window.
 *
 * `apiConfiguration` holds ONLY the fields the panel has explicitly changed;
 * `resolveApiConfiguration` merges them over the live global snapshot so unset
 * fields keep following global. `savedAccountId` pins the panel to a saved
 * account (`null` = follow the global active account).
 */
export interface PanelConfigOverride {
	/** Panel instance id (uuid) — the same id as ParallelPanelInstance.panelId. */
	panelId: string
	/** Fields explicitly changed by this panel; merged over the global config. */
	apiConfiguration?: Partial<ApiConfiguration>
	/** Saved-account snapshot id this panel is pinned to, or null to follow global. */
	savedAccountId: string | null
	/** Epoch ms when the override was created (panel creation / first divergence). */
	createdAtMs: number
}

/**
 * Session-scoped registry of per-panel configuration overrides.
 *
 * Kept free of StateManager imports on purpose: the global snapshot is always
 * passed in by the caller at read time, so this registry stays a pure,
 * hermetically testable merge layer.
 */
export class PanelConfigRegistry {
	private static overrides = new Map<string, PanelConfigOverride>()

	/** Returns the override for a panel, or undefined when it has none. */
	static get(panelId: string): PanelConfigOverride | undefined {
		return PanelConfigRegistry.overrides.get(panelId)
	}

	static list(): PanelConfigOverride[] {
		return [...PanelConfigRegistry.overrides.values()]
	}

	/**
	 * Creates an override for a panel, pinned to the currently active saved-account
	 * snapshot (the normal case — a parallel window should be independent from the
	 * sidebar and from other panels for account state by default).
	 *
	 * `authService` is optional: when not provided (or not yet authenticated), the
	 * panel stays unpinned (`savedAccountId: null`) and will follow the global active
	 * account until focus-follows applies one at panel activation time. That makes
	 * "follow global" an opt-in state reached by omission, not the created-at-default.
	 *
	 * Internal mutation paths (setApiFields, setSavedAccount) pass `undefined` so
	 * they never re-pin a panel they're already operating on.
	 */
	static ensureCreated(panelId: string, authService?: AuthService): void {
		if (!PanelConfigRegistry.overrides.has(panelId)) {
			let savedAccountId: string | null = null
			if (authService?.isAuthenticated()) {
				try {
					savedAccountId = authService.currentSavedAccountId() ?? null
				} catch {
					// Auth service not fully initialized — leave unpinned.
				}
			}
			PanelConfigRegistry.overrides.set(panelId, {
				panelId,
				savedAccountId,
				createdAtMs: Date.now(),
			})
		}
	}

	/**
	 * Effective configuration for a panel: the global snapshot with any
	 * panel-changed fields merged on top. Panels without an override (and
	 * panels that never diverged) simply receive the global configuration.
	 */
	static resolveApiConfiguration(panelId: string, globalApiConfiguration: ApiConfiguration): ApiConfiguration {
		const override = PanelConfigRegistry.overrides.get(panelId)
		if (!override?.apiConfiguration) {
			return globalApiConfiguration
		}
		return { ...globalApiConfiguration, ...override.apiConfiguration }
	}

	/** True when the panel has diverged from global at all. */
	static hasApiOverrides(panelId: string): boolean {
		const override = PanelConfigRegistry.overrides.get(panelId)
		return !!override?.apiConfiguration && Object.keys(override.apiConfiguration).length > 0
	}

	/** Records fields a panel explicitly changed (create-on-write). */
	static setApiFields(panelId: string, partial: Partial<ApiConfiguration>): void {
		PanelConfigRegistry.ensureCreated(panelId, undefined)
		const override = PanelConfigRegistry.overrides.get(panelId)!
		override.apiConfiguration = { ...override.apiConfiguration, ...partial }
	}

	/**
	 * Records only the fields of `next` that differ from `previous` (which must
	 * be the panel's EFFECTIVE configuration before the change — global merged
	 * with any existing overlay). Handlers that produce a full configuration
	 * (normalizers, proto converters) use this so the overlay stays minimal and
	 * untouched fields keep following global. Reverting a field back to the
	 * previous value removes it from the overlay, un-pinning it.
	 */
	static setChangedFields(panelId: string, previous: ApiConfiguration, next: ApiConfiguration): void {
		const changed: Record<string, unknown> = {}
		for (const [key, value] of Object.entries(next)) {
			if ((previous as Record<string, unknown>)[key] !== value) {
				changed[key] = value
			}
		}
		if (Object.keys(changed).length > 0) {
			PanelConfigRegistry.setApiFields(panelId, changed as Partial<ApiConfiguration>)
		}
	}

	/**
	 * Pins (or unpins, with null) a panel to a saved-account snapshot.
	 * Returns false when the id does not resolve to a known snapshot.
	 */
	static setSavedAccount(panelId: string, savedAccountId: string | null): boolean {
		if (savedAccountId !== null && !getSavedAccount(savedAccountId)) {
			Logger.warn(`[PanelConfig] Cannot bind panel ${panelId}: no saved account "${savedAccountId}"`)
			return false
		}
		PanelConfigRegistry.ensureCreated(panelId, undefined)
		const override = PanelConfigRegistry.overrides.get(panelId)!
		override.savedAccountId = savedAccountId
		return true
	}

	/** The saved-account id a panel is pinned to, or null when it follows global. */
	static getSavedAccountId(panelId: string): string | null {
		return PanelConfigRegistry.overrides.get(panelId)?.savedAccountId ?? null
	}

	/**
	 * The Cline platform access token of the panel's pinned saved account, when
	 * the pin is a "cline" provider snapshot with stored OAuth credentials.
	 * Used to inject per-session credentials at task start so two panels on two
	 * accounts can run concurrently without touching the global session.
	 */
	static getSavedAccountToken(panelId: string): string | undefined {
		const savedAccountId = PanelConfigRegistry.getSavedAccountId(panelId)
		if (!savedAccountId) {
			return undefined
		}
		const snapshot = getSavedAccount(savedAccountId)
		if (snapshot?.provider !== "cline") {
			return undefined
		}
		return snapshot.clineCredentials?.accessToken
	}

	/** Drops a panel's override entirely (panel disposed). */
	static delete(panelId: string): void {
		PanelConfigRegistry.overrides.delete(panelId)
	}

	/** Test/teardown helper. */
	static clear(): void {
		PanelConfigRegistry.overrides.clear()
	}
}
