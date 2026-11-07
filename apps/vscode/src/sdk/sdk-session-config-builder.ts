import type { CoreSessionConfig } from "@cline/core"
import type { StateManager } from "@/core/storage/StateManager"
import { buildSessionConfig, type SessionConfigInput } from "./cline-session-factory"
import { buildAgentHooks, type HookMessageEmitter } from "./hooks-adapter"
import { PanelConfigRegistry } from "./panel-config"

export interface SdkSessionConfigBuilderOptions {
	stateManager: StateManager
	emitHookMessage: HookMessageEmitter
	onConsecutiveMistakeLimitReached?: CoreSessionConfig["onConsecutiveMistakeLimitReached"]
	/**
	 * Returns the owning panel id when this builder serves a parallel task
	 * window (undefined = sidebar). Panel sessions get their ApiConfiguration
	 * from the panel's PanelConfigRegistry overlay and their Cline token from
	 * the panel's pinned saved account, keeping inference isolated per window.
	 */
	getPanelId?: () => string | undefined
}

/**
 * Unlike the CLI interactive runtime, plan-mode sessions do NOT expose a
 * switch_to_act_mode tool: matching the legacy extension, the model cannot
 * switch modes itself and must ask the user to flip the Plan/Act toggle. The
 * plan-mode system prompt (planModeSwitchTool: false in the session factory)
 * carries the matching instructions.
 */
export class SdkSessionConfigBuilder {
	constructor(private readonly options: SdkSessionConfigBuilderOptions) {}

	async build(input: SessionConfigInput): Promise<Awaited<ReturnType<typeof buildSessionConfig>>> {
		// Parallel-panel isolation: threads the panel's merged configuration and
		// pinned account token into session construction so a task running in a
		// panel neither reads nor writes the shared global configuration.
		const panelId = this.options.getPanelId?.()
		const effectiveInput: SessionConfigInput = panelId
			? {
					...input,
					apiConfigurationOverride:
						input.apiConfigurationOverride ??
						PanelConfigRegistry.resolveApiConfiguration(panelId, this.options.stateManager.getApiConfiguration()),
					clineAuthTokenOverride: input.clineAuthTokenOverride ?? PanelConfigRegistry.getSavedAccountToken(panelId),
				}
			: input

		const config = await buildSessionConfig(effectiveInput)
		if (this.options.onConsecutiveMistakeLimitReached) {
			config.onConsecutiveMistakeLimitReached = this.options.onConsecutiveMistakeLimitReached
		}

		config.hooks = buildAgentHooks(this.options.stateManager, this.options.emitHookMessage, input.cwd)

		return config
	}
}
