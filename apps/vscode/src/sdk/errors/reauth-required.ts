import type { SavedAccountSnapshot } from "@/sdk/saved-accounts"

/**
 * Thrown when a switch to a saved account cannot proceed because the stored
 * credentials were rejected by the Cline API (expired/revoked refresh token).
 *
 * The account is *not* removed from the switcher — it is flagged `needsReauth`
 * so the UI can offer a re-login. The currently active session is left intact
 * (switching validates before swapping), so this is never destructive.
 */
export class ReauthRequiredError extends Error {
	readonly account: SavedAccountSnapshot

	constructor(account: SavedAccountSnapshot) {
		super(`Saved account "${account.label}" needs re-authentication. Its stored credentials were rejected by Cline.`)
		this.name = "ReauthRequiredError"
		this.account = account
	}
}
