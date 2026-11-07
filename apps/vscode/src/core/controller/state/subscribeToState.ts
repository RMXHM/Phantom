import { EmptyRequest } from "@shared/proto/cline/common"
import type { State } from "@shared/proto/cline/state"
import { telemetryService } from "@/services/telemetry"
import { ExtensionState } from "@/shared/ExtensionMessage"
import { Logger } from "@/shared/services/Logger"
import { getRequestRegistry, type StreamingResponseHandler } from "../grpc-handler"
import { Controller } from "../index"

// Keep track of active state subscriptions, keyed by the CONTROLLER that owns
// each subscriber. This makes state delivery strictly 1:1: a controller's
// snapshot — which carries task-scoped fields like currentTaskItem and its own
// merged ApiConfiguration — is delivered ONLY to the webview owned by that
// same controller. Other windows are poked to broadcast their own state
// instead, so a parallel panel never receives the sidebar's (or another
// panel's) taskId or chat context, and vice versa.
const activeStateSubscriptions = new Map<StreamingResponseHandler<State>, Controller>()

/**
 * Cooldown (ms) for the "poke other controllers to re-broadcast" path. It
 * prevents ping-pong: A's broadcast pokes B; B's broadcast pokes A; A's
 * re-broadcast must not poke B again within the cooldown window.
 */
const REBROADCAST_COOLDOWN_MS = 1000
const lastAutoRebroadcastAt = new WeakMap<Controller, number>()

/**
 * Subscribe to state updates
 * @param controller The controller instance
 * @param request The empty request
 * @param responseStream The streaming response handler
 * @param requestId The ID of the request (passed by the gRPC handler)
 */
export async function subscribeToState(
	controller: Controller,
	_request: EmptyRequest,
	responseStream: StreamingResponseHandler<State>,
	requestId?: string,
): Promise<void> {
	// Each subscription is tied to the controller that owns the subscribing webview.
	// This is the per-panel isolation fix: the Map key is now the Controller instance
	// itself (not a mutable, late-assigned panelId string), so a parallel panel's
	// subscription is permanently distinct from the sidebar's from the moment it's
	// created. Task-scoped state (taskId, currentTaskItem, chat context) never
	// crosses controller boundaries; only the source controller's own webview
	// receives its snapshot directly.
	activeStateSubscriptions.set(responseStream, controller)

	// Register cleanup when the stream is closed
	const cleanup = () => {
		activeStateSubscriptions.delete(responseStream)
	}

	// Register the cleanup function with the request registry if we have a requestId
	if (requestId) {
		getRequestRegistry().registerRequest(requestId, cleanup, { type: "state_subscription" }, responseStream)
	}

	// Send the initial state
	const initialState = await controller.getStateToPostToWebview()
	const initialStateJson = JSON.stringify(initialState)

	recordStateSizeTelemetry(Buffer.byteLength(initialStateJson, "utf8"))

	try {
		await responseStream(
			{
				stateJson: initialStateJson,
			},
			false, // Not the last message
		)
	} catch (error) {
		Logger.error("Error sending initial state:", error)
		activeStateSubscriptions.delete(responseStream)
	}
}

/**
 * Subscribe to state updates (legacy API surfaced via invoke).
 * Source of truth is subscribeToState(); this wrapper exists for backward compatibility.
 * @deprecated Use subscribeToState directly from the gRPC handler
 */
export async function subscribeToStateLegacy(
	controller: Controller,
	_request: EmptyRequest,
	responseStream: StreamingResponseHandler<State>,
	requestId?: string,
): Promise<void> {
	return subscribeToState(controller, _request, responseStream, requestId)
}

// ── internal ──────────────────────────────────────────────────────────────

/** Send a state update to the webview owned by the SOURCE controller only. */
export async function sendStateUpdate(state: ExtensionState, sourceController: Controller): Promise<void> {
	if (activeStateSubscriptions.size === 0) {
		return
	}

	let stateJson: string
	try {
		stateJson = JSON.stringify(state)
	} catch (error) {
		Logger.error("Error serializing state update:", error)
		return
	}

	const now = Date.now()

	// FIRE-AND-FORGET: do not await delivery to the webview (it may be hidden/reloaded/closed
	// and postMessage can hang or resolve false). The webview reconciles convergently from
	// whatever state snapshots it receives, gated by stateVersion/epoch.
	for (const [responseStream, controller] of activeStateSubscriptions) {
		if (controller === sourceController) {
			recordStateSizeTelemetry(Buffer.byteLength(stateJson, "utf8"))
			responseStream(
				{
					stateJson,
				},
				false,
			).catch((error) => {
				Logger.error("Error sending state update:", error)
				activeStateSubscriptions.delete(responseStream)
			})
			continue
		}

		// Cross-window poke: ask the other controller to broadcast ITS OWN state.
		// Cooldown-guarded so the poke chain (A pokes B, B pokes A, …) always
		// terminates instead of ping-ponging.
		const lastRebroadcast = lastAutoRebroadcastAt.get(controller) ?? 0
		if (now - lastRebroadcast < REBROADCAST_COOLDOWN_MS) {
			continue
		}
		lastAutoRebroadcastAt.set(controller, now)
		void controller.postStateToWebview().catch((error) => {
			Logger.error("Error re-broadcasting state for controller:", error)
		})
	}
}

function recordStateSizeTelemetry(sizeBytes: number): void {
	telemetryService.captureGrpcResponseSize(sizeBytes, "cline.StateService", "subscribeToState")
}
