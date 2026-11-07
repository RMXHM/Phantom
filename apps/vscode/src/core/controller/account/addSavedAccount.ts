import type { AddSavedAccountRequest } from "@shared/proto/cline/account"
import { ListSavedAccountsResponse } from "@shared/proto/cline/account"
import { AuthService } from "@/sdk/auth-service"
import type { Controller } from "../index"

/**
 * Snapshots the currently active session as a saved account
 * (Quick Account Switcher).
 * @param _controller The controller instance
 * @param request Contains an optional user-provided label
 * @returns The refreshed list of saved accounts
 */
export async function addSavedAccount(
	_controller: Controller,
	request: AddSavedAccountRequest,
): Promise<ListSavedAccountsResponse> {
	const authService = AuthService.getInstance()
	const snapshot = await authService.addCurrentAccountAsSaved(request.label || undefined)
	if (!snapshot) {
		throw new Error("No active account to save. Sign in first, then add the account to the switcher.")
	}
	const accounts = authService.listSavedAccountsWithActive()
	return ListSavedAccountsResponse.create({
		accounts: accounts.map((account) => ({
			id: account.id,
			label: account.label,
			email: account.email,
			provider: account.provider,
			active: account.active,
			apiKey: "",
			apiKeyField: "",
			needsReauth: account.needsReauth ?? false,
		})),
	})
}
