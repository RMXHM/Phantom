import { ListSavedAccountsResponse, type SavedAccount } from "@shared/proto/cline/account"
import { VSCodeDropdown, VSCodeOption } from "@vscode/webview-ui-toolkit/react"
import { useCallback, useEffect, useState } from "react"
import { AccountServiceClient } from "@/services/grpc-client"

const ADD_NEW = "__add_new_account__"

/**
 * Quick Account Switcher.
 *
 * A small dropdown shown next to the account name in the Account view.
 * Lists all saved accounts and lets the user switch between them instantly
 * (the extension swaps the active credentials and broadcasts an auth status
 * update, which re-renders the balance/usage for the newly active account),
 * or snapshot the current session via "Add new account".
 */
export const AccountSwitcher = ({ disabled }: { disabled?: boolean }) => {
	const [accounts, setAccounts] = useState<SavedAccount[]>([])
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)

	const refreshAccounts = useCallback(async () => {
		try {
			const response: ListSavedAccountsResponse = await AccountServiceClient.listSavedAccounts({})
			// Dedupe by id as a final client-side guard so the dropdown never
			// renders duplicate options even if the backend ever returns repeats.
			const uniqueAccounts = [...new Map(response.accounts.map((account) => [account.id, account])).values()]
			setAccounts(uniqueAccounts)
		} catch (err) {
			console.error("Failed to list saved accounts:", err)
		}
	}, [])

	useEffect(() => {
		void refreshAccounts()
	}, [refreshAccounts])

	const handleAddNew = useCallback(async () => {
		setIsLoading(true)
		setError(null)
		try {
			// Start a dedicated "add new account" login. The backend snapshots
			// the outgoing session and routes the new tokens into isolated
			// storage, so the currently active account is preserved and both
			// appear in the switcher afterwards.
			await AccountServiceClient.loginNewAccount({})
			await refreshAccounts()
		} catch (err) {
			console.error("Failed to add new account:", err)
			setError("Could not save the current account. Please try again.")
		} finally {
			setIsLoading(false)
		}
	}, [refreshAccounts])

	const handleSwitch = useCallback(
		async (accountId: string) => {
			setIsLoading(true)
			setError(null)
			try {
				await AccountServiceClient.switchSavedAccount({ accountId, metadata: undefined })
				await refreshAccounts()
			} catch (err) {
				console.error("Failed to switch account:", err)
				const message = typeof err === "string" ? err : err instanceof Error ? err.message : ""
				// The backend throws ReauthRequiredError when the stored tokens were
				// rejected; guide the user to re-authenticate that account.
				setError(
					message.toLowerCase().includes("re-auth") || message.toLowerCase().includes("reauth")
						? "This account needs to sign in again. Use “+ Add new account” to re-link it."
						: "Could not switch account. Please try again.",
				)
			} finally {
				setIsLoading(false)
			}
		},
		[refreshAccounts],
	)

	const handleChange = useCallback(
		async (event: Event | React.FormEvent<HTMLElement>) => {
			const target = event.target as HTMLSelectElement | undefined
			const value = target?.value
			if (!value || value === ADD_NEW) {
				await handleAddNew()
				return
			}
			await handleSwitch(value)
		},
		[handleAddNew, handleSwitch],
	)

	const activeAccount = accounts.find((account) => account.active)

	return (
		<div className="w-full mt-1">
			<VSCodeDropdown
				className="w-full"
				currentValue={activeAccount?.id ?? ""}
				disabled={disabled || isLoading}
				onChange={handleChange}>
				{accounts.length === 0 && (
					<VSCodeOption key="none" value="">
						{activeAccount ? "Current account" : "No saved accounts"}
					</VSCodeOption>
				)}
				{accounts.map((account) => (
					<VSCodeOption key={account.id} value={account.id}>
						{account.label}
						{account.active ? " (active)" : ""}
						{account.needsReauth ? " — needs re-auth" : ""}
					</VSCodeOption>
				))}
				<VSCodeOption key={ADD_NEW} value={ADD_NEW}>
					+ Add new account
				</VSCodeOption>
			</VSCodeDropdown>
			{error && <div className="text-xs text-vscode-errorForeground mt-1">{error}</div>}
		</div>
	)
}
