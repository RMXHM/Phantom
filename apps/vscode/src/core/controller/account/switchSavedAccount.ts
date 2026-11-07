import type { SwitchSavedAccountRequest } from "@shared/proto/cline/account"
import { Empty } from "@shared/proto/cline/common"
import { AuthService } from "@/sdk/auth-service"
import { PanelConfigRegistry } from "@/sdk/panel-config"
import type { Controller } from "../index"

/**
 * Switches the active session to a saved account (Quick Account Switcher).
 *
 * Parallel panel: the saved account is pinned to THAT panel's configuration
 * overlay only — the global AuthService session (and therefore every other
 * window) is left untouched. The pinned account's token is injected into the
 * panel's task sessions at build time (see cline-session-factory's
 * clineAuthTokenOverride).
 *
 * Sidebar (no panelId): switches the process-global active session as before.
 *
 * @param controller The controller instance
 * @param request Contains the id of the saved account to activate
 * @returns Empty response; the auth status update stream refreshes the UI
 */
export async function switchSavedAccount(controller: Controller, request: SwitchSavedAccountRequest): Promise<Empty> {
	if (controller.panelId) {
		const pinned = PanelConfigRegistry.setSavedAccount(controller.panelId, request.accountId)
		if (!pinned) {
			throw new Error(`Unknown saved account "${request.accountId}"`)
		}
		await controller.postStateToWebview()
		return Empty.create({})
	}

	await AuthService.getInstance().switchToSavedAccount(request.accountId)
	return Empty.create({})
}
