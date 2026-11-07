import type { RemoveSavedAccountRequest } from "@shared/proto/cline/account"
import { ListSavedAccountsResponse } from "@shared/proto/cline/account"
import { AuthService } from "@/sdk/auth-service"
import type { Controller } from "../index"

/**
 * Removes a saved account from the Quick Account Switcher store.
 * @param _controller The controller instance
 * @param request Contains the id of the saved account to remove
 * @returns The refreshed list of saved accounts
 */
export async function removeSavedAccount(
	_controller: Controller,
	request: RemoveSavedAccountRequest,
): Promise<ListSavedAccountsResponse> {
	await AuthService.getInstance().removeSavedAccountById(request.accountId)
	const accounts = AuthService.getInstance().listSavedAccountsWithActive()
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
