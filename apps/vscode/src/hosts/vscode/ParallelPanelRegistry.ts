import { randomUUID } from "crypto"
import * as vscode from "vscode"
import { WebviewProvider } from "@/core/webview"
import { PanelAccountBindingRegistry } from "@/sdk/account-binding"
import { AuthService } from "@/sdk/auth-service"
import { PanelConfigRegistry } from "@/sdk/panel-config"
import { Logger } from "@/shared/services/Logger"
import { VscodeWebviewProvider } from "./VscodeWebviewProvider"

/**
 * VS Code view type used for detached parallel task windows. This is NOT the
 * sidebar view id (SIDEBAR_ID) — only one WebviewView per id exists, whereas
 * WebviewPanels are free-form and can be created many times.
 */
export const PARALLEL_VIEW_TYPE = "cline.parallelTaskWindow"

export interface ParallelPanelInstance {
	/** Panel instance id (uuid), also the account-binding key. */
	panelId: string
	/** The live WebviewPanel backing this parallel task window. */
	panel: vscode.WebviewPanel
	/** Provider/controller instance scoped to this panel (not the sidebar singleton). */
	provider: VscodeWebviewProvider
	/** Saved-account id this panel is currently pinned to, if any. */
	accountBindingId?: string
	createdAtMs: number
}

/**
 * Lifecycle owner for detached parallel task windows.
 *
 * Each parallel window gets its own VscodeWebviewProvider/Controller constructed
 * with registerAsInstance=false (so it never displaces the sidebar singleton)
 * and its own WebviewPanel. Panels live in a process-scoped registry keyed by
 * panelId; per-panel account pins are delegated to PanelAccountBindingRegistry so
 * the active session follows the focused panel without token collisions.
 */
export class ParallelPanelRegistry {
	private static instances = new Map<string, ParallelPanelInstance>()

	/**
	 * Opens a new detached parallel task window as a sibling editor tab, seeded
	 * from the provider that requested it (so it inherits the workspace context).
	 */
	static async openParallel(sourceProvider: WebviewProvider): Promise<ParallelPanelInstance | null> {
		try {
			const panelId = randomUUID()
			const provider = new VscodeWebviewProvider(sourceProvider.context, false)
			provider.setPanelInstanceId(panelId)
			provider.bindControllerToPanel(panelId)

			const panel = vscode.window.createWebviewPanel(
				PARALLEL_VIEW_TYPE,
				"Cline - Parallel Task",
				vscode.ViewColumn.Beside,
				{
					enableScripts: true,
					retainContextWhenHidden: true,
					localResourceRoots: [vscode.Uri.file(sourceProvider.context.extensionPath)],
				},
			)
			panel.title = `Cline - Parallel ${ParallelPanelRegistry.instances.size + 1}`

			// Keep sourceProvider reference for context inheritance

			await provider.resolveWebviewPanel(panel)

			// Seed the panel's configuration overlay (empty = follows global) so
			// subsequent model/provider/account changes stay panel-scoped.
			PanelConfigRegistry.ensureCreated(panelId, AuthService.getInstance())

			const instance: ParallelPanelInstance = {
				panelId,
				panel,
				provider,
				// Capture the account pin that ensureCreated just applied so
				// dispose()/onDisposed can clear the focus-follows watermark.
				accountBindingId: PanelConfigRegistry.getSavedAccountId(panelId) ?? undefined,
				createdAtMs: Date.now(),
			}
			ParallelPanelRegistry.instances.set(panelId, instance)

			// Focus-follows-global is no longer needed: each panel's account is
			// pinned at creation time and its token is injected per-session, so
			// focusing a panel does NOT switch the global AuthService session.
			// apply() only updates the per-panel binding watermark for diagnostics.
			panel.onDidChangeViewState(
				(event) => {
					if (event.webviewPanel.active) {
						void PanelAccountBindingRegistry.apply(panelId)
					}
				},
				null,
				provider.getDisposables(),
			)
			panel.onDidDispose(
				() => {
					ParallelPanelRegistry.dispose(panelId)
				},
				null,
				provider.getDisposables(),
			)

			Logger.log(`[ParallelPanel] Opened parallel task window ${panelId}`)
			return instance
		} catch (error) {
			Logger.error("[ParallelPanel] Failed to open parallel task window:", error)
			return null
		}
	}

	/** Returns a live parallel panel instance, or undefined. */
	static get(panelId: string): ParallelPanelInstance | undefined {
		return ParallelPanelRegistry.instances.get(panelId)
	}

	static list(): ParallelPanelInstance[] {
		return [...ParallelPanelRegistry.instances.values()]
	}

	/** Pins the panel to a saved account and applies it as the active session. */
	static async bindPanel(panelId: string, savedAccountId: string): Promise<boolean> {
		const instance = ParallelPanelRegistry.instances.get(panelId)
		if (!instance) {
			return false
		}
		const ok = await PanelAccountBindingRegistry.bind(panelId, savedAccountId)
		if (ok) {
			instance.accountBindingId = savedAccountId
		}
		return ok
	}

	/** Unpins a panel so it follows the global/active account again. */
	static async unbindPanel(panelId: string): Promise<boolean> {
		const instance = ParallelPanelRegistry.instances.get(panelId)
		if (!instance) {
			return false
		}
		PanelAccountBindingRegistry.unbind(panelId)
		instance.accountBindingId = undefined
		return true
	}

	/** Applies the panel's account binding (drives the active session). */
	static async setActive(panelId: string): Promise<void> {
		await PanelAccountBindingRegistry.apply(panelId)
	}

	/** Disposes a parallel window and releases its account binding. */
	static dispose(panelId: string): void {
		const instance = ParallelPanelRegistry.instances.get(panelId)
		if (!instance) {
			return
		}
		PanelAccountBindingRegistry.onDisposed(panelId, instance.accountBindingId ?? null)
		// Drop the panel's configuration overlay entirely — it reverts to global
		// semantics and leaves no stale credentials or config in memory.
		PanelConfigRegistry.delete(panelId)
		ParallelPanelRegistry.instances.delete(panelId)
		try {
			instance.panel.dispose()
		} catch (error) {
			Logger.warn(`[ParallelPanel] Error disposing panel ${panelId}:`, error)
		}
		Logger.log(`[ParallelPanel] Disposed parallel task window ${panelId}`)
	}

	/** Disposes every parallel window (extension deactivation). */
	static async disposeAll(): Promise<void> {
		for (const panelId of [...ParallelPanelRegistry.instances.keys()]) {
			ParallelPanelRegistry.dispose(panelId)
		}
	}
}
