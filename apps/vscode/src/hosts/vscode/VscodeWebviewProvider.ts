import { sendShowWebviewEvent } from "@core/controller/ui/subscribeToShowWebview"
import { WebviewProvider } from "@core/webview"
import * as vscode from "vscode"
import { handleGrpcRequest, handleGrpcRequestCancel } from "@/core/controller/grpc-handler"
import { HostProvider } from "@/hosts/host-provider"
import { ExtensionRegistryInfo } from "@/registry"
import { telemetryService } from "@/services/telemetry"
import type { ExtensionMessage } from "@/shared/ExtensionMessage"
import { Logger } from "@/shared/services/Logger"
import { WebviewMessage } from "@/shared/WebviewMessage"

/*
https://github.com/microsoft/vscode-webview-ui-toolkit-samples/blob/main/default/weather-webview/src/providers/WeatherViewProvider.ts
https://github.com/KumarVariable/vscode-extension-sidebar-html/blob/master/src/customSidebarViewProvider.ts
*/

export class VscodeWebviewProvider extends WebviewProvider implements vscode.WebviewViewProvider {
	// Used in package.json as the view's id. This value cannot be changed due to how vscode caches
	// views based on their id, and updating the id would break existing instances of the extension.
	public static readonly SIDEBAR_ID = ExtensionRegistryInfo.views.Sidebar

	private webview?: vscode.WebviewView
	/** Set when this provider backs a detached parallel task window (WebviewPanel). */
	private panel?: vscode.WebviewPanel
	/** Panel instance id for parallel task windows (set by ParallelPanelRegistry). */
	private panelInstanceId?: string
	private disposables: vscode.Disposable[] = []
	private hasResolvedView = false

	override getWebviewUrl(path: string) {
		const host = this.panel?.webview ?? this.webview?.webview
		if (!host) {
			throw new Error("Webview not initialized")
		}
		const uri = host.asWebviewUri(vscode.Uri.file(path))
		return uri.toString()
	}

	override getCspSource() {
		const host = this.panel?.webview ?? this.webview?.webview
		if (!host) {
			throw new Error("Webview not initialized")
		}
		return host.cspSource
	}

	override isVisible() {
		if (this.panel) {
			return true
		}
		return this.webview?.visible || false
	}

	public getWebview(): vscode.WebviewView | undefined {
		return this.webview
	}

	public getPanel(): vscode.WebviewPanel | undefined {
		return this.panel
	}

	/** Exposes the current disposables array so the panel registry can register
	 * lifecycle listeners (selection/visibility) for parallel windows. */
	public getDisposables(): vscode.Disposable[] {
		return this.disposables
	}

	public setPanelInstanceId(panelInstanceId: string): void {
		this.panelInstanceId = panelInstanceId
	}

	public getPanelId(): string | undefined {
		return this.panelInstanceId
	}

	/**
	 * Initializes and sets up the webview when it's first created.
	 *
	 * @param webviewView - The sidebar webview view instance to be resolved
	 * @returns A promise that resolves when the webview has been fully initialized
	 */
	public async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
		// A newer view supersedes any previous one (VS Code re-resolves this same
		// provider when the view is moved between sidebars). Release the previous
		// view's listeners up front in case its onDidDispose fired late or not at all.
		this.disposeView()
		this.webview = webviewView

		webviewView.webview.options = {
			// Allow scripts in the webview
			enableScripts: true,
			localResourceRoots: [vscode.Uri.file(HostProvider.get().extensionFsPath)],
		}

		webviewView.webview.html =
			this.context.extensionMode === vscode.ExtensionMode.Development
				? await this.getHMRHtmlContent()
				: this.getHtmlContent()

		// Sets up an event listener to listen for messages passed from the webview view context
		// and executes code based on the message that is received
		this.setWebviewMessageListener(webviewView.webview)
		telemetryService.capturePanelOpened("sidebar_resolved")

		// Logs show up in bottom panel > Debug Console
		//Logger.log("registering listener")

		// Listen for when the sidebar becomes visible
		// https://github.com/microsoft/vscode-discussions/discussions/840

		// onDidChangeVisibility is only available on the sidebar webview
		// Otherwise WebviewView and WebviewPanel have all the same properties except for this visibility listener
		// WebviewPanel is not currently used in the extension
		webviewView.onDidChangeVisibility(
			async () => {
				if (this.webview?.visible) {
					telemetryService.capturePanelOpened("sidebar_visible")
					// View becoming visible should not steal editor focus.
					await sendShowWebviewEvent(true)
				}
			},
			null,
			this.disposables,
		)

		// Listen for when the view is disposed. This happens when the user moves the
		// view between the primary and secondary sidebars: VS Code destroys the old
		// WebviewView and calls resolveWebviewView again on this same provider with a
		// new one. Only release view-scoped resources here — the controller must stay
		// alive so the re-resolved view keeps working. The controller is disposed on
		// extension deactivation (tearDown -> WebviewProvider.disposeAllInstances).
		webviewView.onDidDispose(
			() => {
				// resolveWebviewView awaits HTML generation, so an old view's dispose
				// event can arrive after a newer view has already been resolved. Only
				// tear down if this view is still the active one.
				if (this.webview === webviewView) {
					this.disposeView()
				}
			},
			null,
			this.disposables,
		)

		// Clear stale task state only when the view first loads after activation.
		// Re-resolves (e.g. the view moved between sidebars) must not terminate an
		// active task.
		if (!this.hasResolvedView) {
			this.hasResolvedView = true
			this.controller.clearTask()
		}

		Logger.log("[VscodeWebviewProvider] Webview view resolved")

		// Title setting logic removed to allow VSCode to use the container title primarily.
	}

	/**
	 * Initializes a detached parallel task window backed by a WebviewPanel.
	 *
	 * Unlike resolveWebviewView (sidebar), a WebviewPanel is not re-resolved by
	 * VS Code, so all setup happens once here. This provider is constructed with
	 * registerAsInstance=false so creating parallel windows never displaces the
	 * primary sidebar singleton returned by WebviewProvider.getInstance().
	 */
	/**
	 * Binds this provider's controller to a parallel panel instance id.
	 *
	 * MUST be called before resolveWebviewPanel(): the controller's panelId is
	 * read when the webview's early gRPC requests (subscribeToState, config
	 * reads/writes) arrive, and any request processed before the binding would
	 * be attributed to the sidebar and touch the shared global StateManager.
	 */
	public bindControllerToPanel(panelId: string): void {
		this.panelInstanceId = panelId
		this.controller.panelId = panelId
	}

	public async resolveWebviewPanel(panel: vscode.WebviewPanel): Promise<void> {
		this.disposeView()
		this.panel = panel

		panel.webview.options = {
			// Allow scripts in the webview
			enableScripts: true,
			localResourceRoots: [vscode.Uri.file(HostProvider.get().extensionFsPath)],
		}

		panel.webview.html =
			this.context.extensionMode === vscode.ExtensionMode.Development
				? await this.getHMRHtmlContent()
				: this.getHtmlContent()

		// Sets up an event listener to listen for messages passed from the panel
		// context and executes code based on the message that is received.
		this.setWebviewMessageListener(panel.webview)
		telemetryService.capturePanelOpened("parallel_panel_resolved")

		panel.onDidDispose(
			() => {
				this.disposeView()
			},
			null,
			this.disposables,
		)

		// A WebviewPanel is never re-resolved by VS Code, so this provider always
		// represents a fresh parallel window: clear any task state unconditionally.
		// The controller's panelId was already bound by bindControllerToPanel()
		// before this method ran, so clearTask() and every subsequent read/write
		// are scoped to this panel, not the sidebar.
		await this.controller.clearTask()

		// Safety re-assert (bindControllerToPanel() normally ran earlier).
		this.controller.panelId = this.panelInstanceId

		Logger.log("[VscodeWebviewProvider] Parallel webview panel resolved")
	}

	/**
	 * Sets up an event listener to listen for messages passed from the webview context and
	 * executes code based on the message that is received.
	 *
	 * IMPORTANT: When passing methods as callbacks in JavaScript/TypeScript, the method's
	 * 'this' context can be lost. This happens because the method is passed as a
	 * standalone function reference, detached from its original object.
	 *
	 * The Problem:
	 * Doing: webview.onDidReceiveMessage(this.controller.handleWebviewMessage)
	 * Would cause 'this' inside handleWebviewMessage to be undefined or wrong,
	 * leading to "TypeError: this.setUserInfo is not a function"
	 *
	 * The Solution:
	 * We wrap the method call in an arrow function, which:
	 * 1. Preserves the lexical scope's 'this' binding
	 * 2. Ensures handleWebviewMessage is called as a method on the controller instance
	 * 3. Maintains access to all controller methods and properties
	 *
	 * Alternative solutions could use .bind() or making handleWebviewMessage an arrow
	 * function property, but this approach is clean and explicit.
	 *
	 * @param webview The webview instance to attach the message listener to
	 */
	private setWebviewMessageListener(webview: vscode.Webview) {
		webview.onDidReceiveMessage(
			(message) => {
				this.handleWebviewMessage(message)
			},
			null,
			this.disposables,
		)
	}

	/**
	 * Sets up an event listener to listen for messages passed from the webview context and
	 * executes code based on the message that is received.
	 *
	 * @param webview A reference to the extension webview
	 */
	/** Resolves once this panel-backed provider's controller has been bound to
	 * its panel instance id. The binding normally happens in
	 * ParallelPanelRegistry.openParallel() BEFORE resolveWebviewPanel(), so the
	 * wait returns immediately; the loop only guards against a webview request
	 * racing ahead of the assignment. Sidebar providers return immediately. */
	private async waitForPanelBinding(): Promise<void> {
		if (!this.panel || this.controller.panelId) {
			return
		}
		const deadline = Date.now() + 2000
		while (!this.controller.panelId && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 10))
		}
		if (!this.controller.panelId) {
			Logger.warn("[VscodeWebviewProvider] Panel request arrived before controller was panel-bound")
		}
	}

	async handleWebviewMessage(message: WebviewMessage) {
		const postMessageToWebview = (response: ExtensionMessage) => this.postMessageToWebview(response)

		switch (message.type) {
			case "grpc_request": {
				if (message.grpc_request) {
					// Parallel panels must never execute a gRPC request under the
					// sidebar's identity: wait for the controller's panel binding so
					// panel-scoped reads/writes hit PanelConfigRegistry, not the
					// shared global StateManager.
					await this.waitForPanelBinding()
					await handleGrpcRequest(this.controller, postMessageToWebview, message.grpc_request)
				}
				break
			}
			case "grpc_request_cancel": {
				if (message.grpc_request_cancel) {
					await handleGrpcRequestCancel(postMessageToWebview, message.grpc_request_cancel)
				}
				break
			}
			case "open_parallel_window": {
				// A parallel task window opened from within a webview (header button).
				// Delegated to the registry which owns parallel panel lifecycle.
				const { ParallelPanelRegistry } = await import("@/hosts/vscode/ParallelPanelRegistry")
				await ParallelPanelRegistry.openParallel(this)
				break
			}
			default: {
				Logger.error("Received unhandled WebviewMessage type:", JSON.stringify(message))
			}
		}
	}

	/**
	 * Sends a message from the extension to the webview.
	 *
	 * @param message - The message to send to the webview
	 * @returns A thenable that resolves to a boolean indicating success, or undefined if the webview is not available
	 */
	private async postMessageToWebview(message: ExtensionMessage): Promise<boolean | undefined> {
		if (this.panel) {
			return this.panel.webview.postMessage(message)
		}
		return this.webview?.webview.postMessage(message)
	}

	/**
	 * Releases resources tied to the current WebviewView without tearing down the
	 * controller, so this provider can be re-resolved with a new WebviewView (e.g.
	 * when the user moves the view to the other sidebar).
	 */
	private disposeView() {
		// WebviewView doesn't have a dispose method, it's managed by VSCode
		// We just need to clean up our disposables
		while (this.disposables.length) {
			const x = this.disposables.pop()
			if (x) {
				x.dispose()
			}
		}
		this.webview = undefined
		this.panel = undefined
	}

	override async dispose() {
		this.disposeView()
		await super.dispose()
	}
}
