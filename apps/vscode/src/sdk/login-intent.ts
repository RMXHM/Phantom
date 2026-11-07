// OAuth login intent tracking for the Quick Account Switcher.
//
// The Cline browser OAuth flow uses WorkOS device auth with a local callback
// server inside the SDK (loginClineOAuth), so the extension never sees a URI
// callback with a `state` param it can inspect. Instead, we record *why* a
// login was started on the AuthService singleton before opening the browser:
//
//   - "default":        a standard login — new tokens become the active session.
//   - "add-new-account": a Quick Account Switcher login — new tokens are routed
//                        into an isolated saved-account-* slot and the active
//                        session is left untouched.
//
// The nonce guards the legacy URI-handler /auth callback path against CSRF / a
// stale callback arriving after a newer flow started.

export type ClineLoginIntentKind = "default" | "add-new-account"

export interface ClineLoginIntent {
	kind: ClineLoginIntentKind
	/** Random nonce used to validate URI-handler /auth callbacks. */
	nonce: string
	/** Epoch ms when the flow started. Used for a TTL. */
	startedAtMs: number
	/**
	 * For "add-new-account": the Cline account id of the outgoing session that
	 * was snapshotted before the browser opened. If the new login resolves to
	 * a different account, we snapshot it too so both coexist in the switcher.
	 */
	outgoingAccountId?: string
}

/** How long a login intent may remain valid once started (10 minutes). */
export const LOGIN_INTENT_TTL_MS = 10 * 60 * 1000

/** Generates a fresh cryptographically-random login intent nonce. */
export function newLoginNonce(): string {
	return crypto.randomUUID()
}

/** Returns true while `intent` is still young enough to be honored. */
export function isLoginIntentFresh(intent: ClineLoginIntent, nowMs = Date.now()): boolean {
	return nowMs - intent.startedAtMs <= LOGIN_INTENT_TTL_MS
}
