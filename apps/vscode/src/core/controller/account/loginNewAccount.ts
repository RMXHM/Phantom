import { EmptyRequest, String } from "@shared/proto/cline/common"
import { AuthService } from "@/sdk/auth-service"
import type { Controller } from "../index"

/**
 * Quick Account Switcher: start an "add new account" browser login.
 *
 * Unlike {@link accountLoginClicked} (which replaces the active session), this
 * snapshots the outgoing session and routes the newly authenticated account
 * into an isolated saved-account-* slot, leaving the active session untouched.
 * Resolves only after the full OAuth flow completes so the webview can refresh
 * the switcher and immediately show the newly added account.
 *
 * @param _controller The controller instance
 * @param _request Empty request
 * @returns The login message the webview shows to the user
 */
export async function loginNewAccount(_controller: Controller, _request: EmptyRequest): Promise<String> {
	return await AuthService.getInstance().loginNewAccount()
}
