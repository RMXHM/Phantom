import { ListSavedAccountsResponse } from "@shared/proto/cline/account"
import type { EmptyRequest } from "@shared/proto/cline/common"
import { AuthService } from "@/sdk/auth-service"
import type { Controller } from "../index"

/**
 * Lists all saved accounts for the Quick Account Switcher.
 * @param _controller The controller instance
 * @param _request Empty request
 * @returns The list of saved accounts with an active marker
 */
export async function listSavedAccounts(_controller: Controller, _request: EmptyRequest): Promise<ListSavedAccountsResponse> {
	const accounts = AuthService.getInstance().listSavedAccountsWithActive()
	// Belt-and-braces: guarantee the payload is duplicate-free even if the
	// storage or service layer ever returns a repeated account.
	const seen = new Set<string>()
	const deduped = accounts.filter((account) => {
		const key = `${account.provider}:${account.email || account.id}`
		if (seen.has(key)) {
			return false
		}
		seen.add(key)
		return true
	})
	return ListSavedAccountsResponse.create({
		accounts: deduped.map((account) => ({
			id: account.id,
			label: account.label,
			email: account.email,
			provider: account.provider,
			active: account.active,
			// Secrets (api_key, api_key_field) are intentionally never sent to the webview.
			apiKey: "",
			apiKeyField: "",
			needsReauth: account.needsReauth ?? false,
		})),
	})
}
