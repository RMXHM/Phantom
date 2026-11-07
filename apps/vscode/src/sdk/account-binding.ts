//
// Per-panel account binding (Parallel Task Windows) — session-switch behavior.
//
// Storage for the saved-account pin lives in PanelConfigRegistry (see
// panel-config.ts) so the account pin and the ApiConfiguration overlay share
// one per-panel record. This registry tracks which panel was most recently
// bound (the watermark below) for diagnostic/logging purposes only.
//
// Per-plan step 5.2, apply() no longer drives the global AuthService session —
// each panel's account is a LOCAL fact resolved at task time via
// clineAuthTokenOverride (see sdk-session-config-builder.ts). This preserves
// parallel independence: two windows on two accounts never collide on a token
// set, and focus-follows-global is replaced by per-panel credential injection.
//
// Bindings are session-scoped and in-memory only — parallel windows die with
// the window. Credentials themselves remain in `saved-account-<id>` entries
// in providers.json (the single source of truth), so no new disk format exists.

import { Logger } from "@/shared/services/Logger"
import { PanelConfigRegistry } from "./panel-config"

/**
 * The account pin for a single parallel task window (projected from
 * PanelConfigRegistry).
 */
export interface PanelAccountBinding {
	/** Panel instance id (uuid). */
	panelId: string
	/** Saved-account snapshot id this panel is pinned to, or null to follow global. */
	savedAccountId: string | null
	/** Epoch ms when the binding was created/last changed. */
	boundAtMs: number
}

/**
 * Session-scoped registry of per-panel account bindings (focus-follows).
 */
export class PanelAccountBindingRegistry {
	/** savedAccountId of the binding that most recently drove the active session. */
	private static lastAppliedSavedAccountId: string | null = null

	/** Returns the binding for a panel, or undefined if none is pinned. */
	static get(panelId: string): PanelAccountBinding | undefined {
		const override = PanelConfigRegistry.get(panelId)
		if (!override) {
			return undefined
		}
		return {
			panelId,
			savedAccountId: override.savedAccountId,
			boundAtMs: override.createdAtMs,
		}
	}

	/** Returns the saved-account id a panel is pinned to, or null when unpinned. */
	static getSavedAccountId(panelId: string): string | null {
		return PanelConfigRegistry.getSavedAccountId(panelId)
	}

	/** Pins (or re-pins) a panel to a saved account.
	 * Does NOT switch the global AuthService session — per-plan step 5, the panel's
	 * credentials are injected per-session via clineAuthTokenOverride in SdkController
	 * so two panels on two accounts never collide. The focus-time apply() is handled
	 * separately by the watcher.
	 */
	static async bind(panelId: string, savedAccountId: string): Promise<boolean> {
		return PanelConfigRegistry.setSavedAccount(panelId, savedAccountId)
	}

	// Unpins a panel (savedAccountId null) but does not itself drive the active
	// session — the next panel activation decides what becomes active.
	static unbind(panelId: string): void {
		PanelConfigRegistry.setSavedAccount(panelId, null)
	}

	static list(): PanelAccountBinding[] {
		return PanelConfigRegistry.list().map((override) => ({
			panelId: override.panelId,
			savedAccountId: override.savedAccountId,
			boundAtMs: override.createdAtMs,
		}))
	}

	/**
	 * Makes the panel's bound account the active session. Before this refactor
	 * it called AuthService.switchToSavedAccount() to drive the *global* session,
	 * which is what made focus-follows touch the sidebar's credential and why two
	 * panels could not run tasks on two accounts at once.
	 *
	 * With the panel-isolation refactor in place, the panel's account is a LOCAL
	 * fact (PanelConfigOverride.savedAccountId) and the token is injected directly
	 * into the SDK session at build time via clineAuthTokenOverride in
	 * SdkSessionConfigBuilder.build(). The global AuthService session is no longer
	 * the credential source panels depend on, so focus-follows now only re-applies
	 * the binding record — it no longer switches the global session.
	 *
	 * Idempotent with respect to the last-applied binding so simultaneous panels
	 * never race. Safe to call for an unbound panel: returns true without switching.
	 */
	static async apply(panelId: string): Promise<boolean> {
		const savedAccountId = PanelConfigRegistry.getSavedAccountId(panelId)
		if (savedAccountId === null) {
			return true
		}
		if (PanelAccountBindingRegistry.lastAppliedSavedAccountId === savedAccountId) {
			return true
		}
		// Apply is now a no-op for the global session: per-plan step 5.2, the panel's
		// account is a LOCAL fact (PanelConfigOverride.savedAccountId) and the token is
		// injected directly into the SDK session at build time via
		// clineAuthTokenOverride in SdkSessionConfigBuilder.build(). The global
		// AuthService session is no longer the credential source panels depend on.
		//
		// We still mark the binding as last-applied so simultaneous panels never
		// race on the binding record itself (the watermark), but we do NOT call
		// AuthService.switchToSavedAccount() — that global switch was the cause of
		// parallel windows sharing the sidebar's account.
		//
		// NOTE: remote-config refresh (SdkController.buildSessionConfig ->
		// ensureRemoteConfigForSessionStart) reads org from the injected token's
		// org list, not from the global AuthService, so policy for panel sessions
		// is still scoped per-panel.
		PanelAccountBindingRegistry.lastAppliedSavedAccountId = savedAccountId
		Logger.log(`[AccountBinding] Panel ${panelId} binding re-applied (no global switch): ${savedAccountId}`)
		return true
	}

	/** Clears the last-applied watermark when a bound panel is disposed. */
	static onDisposed(_panelId: string, wasActiveBinding: string | null): void {
		if (wasActiveBinding !== null && PanelAccountBindingRegistry.lastAppliedSavedAccountId === wasActiveBinding) {
			PanelAccountBindingRegistry.lastAppliedSavedAccountId = null
		}
	}
}
