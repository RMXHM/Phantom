import type { ApiConfiguration } from "@shared/api"
import { Empty } from "@shared/proto/cline/common"
import { UpdateApiConfigurationPartialRequest } from "@shared/proto/cline/models"
import { convertProtoToApiConfiguration } from "@shared/proto-conversions/models/api-configuration-conversion"
import { Logger } from "@/shared/services/Logger"
import type { Controller } from "../index"
import { clearOrganizationForClinePassProviderSelection } from "./handleClinePassProviderSelection"
import { normalizeProviderSwitchModel } from "./providerSwitchNormalization"
import { createTaskApiModelShim, resolveActiveModelIdFromApiConfiguration } from "./taskApiModel"

/**
 * Updates API configuration with partial values using FieldMask
 *
 * Allows clients to update individual API configuration fields without
 * overwriting the entire configuration. Only fields specified in the update_mask
 * are updated from api_configuration.
 *
 * @param controller The controller instance
 * @param request The partial update API configuration request with FieldMask
 * @returns Empty response
 */
export async function updateApiConfigurationPartial(
	controller: Controller,
	request: UpdateApiConfigurationPartialRequest,
): Promise<Empty> {
	try {
		// Validate request
		if (!request.updateMask || request.updateMask.length === 0) {
			throw new Error("update_mask is required and must contain at least one field")
		}

		if (!request.apiConfiguration) {
			throw new Error("api_configuration is required")
		}

		// Get current config and convert new values from proto format
		// Panels diff against their EFFECTIVE config (overlay merged), so
		// already-diverged fields are not clobbered by the global snapshot.
		const currentConfig = controller.getEffectiveApiConfiguration()
		const newConfigValues = convertProtoToApiConfiguration(request.apiConfiguration)

		// Apply only the fields specified in the mask
		const updatedConfig = { ...currentConfig }
		for (const field of request.updateMask) {
			;(updatedConfig as Record<string, any>)[field] = (newConfigValues as Record<string, any>)[field]
		}

		// Parallel panel: pin only the masked fields that actually changed to
		// the panel's overlay; the shared global store is never mutated.
		if (controller.panelId) {
			const { PanelConfigRegistry } = await import("@/sdk/panel-config")
			for (const field of request.updateMask) {
				PanelConfigRegistry.setApiFields(controller.panelId, {
					[field]: (newConfigValues as Record<string, any>)[field],
				} as Partial<ApiConfiguration>)
			}

			// Update the task API model shim from the panel's effective config
			if (controller.task) {
				const currentMode = controller.stateManager.getGlobalSettingsKey("mode")
				const modelId = resolveActiveModelIdFromApiConfiguration(controller.getEffectiveApiConfiguration(), currentMode)
				controller.task.api = createTaskApiModelShim(modelId)
			}

			// Notify this panel's webview only
			await controller.postStateToWebview()
			return Empty.create()
		}

		const normalizedConfig = normalizeProviderSwitchModel(controller.getProviderConfigStore(), currentConfig, updatedConfig)

		// Update storage and task API model shim
		controller.stateManager.setApiConfiguration(normalizedConfig)
		clearOrganizationForClinePassProviderSelection(controller, normalizedConfig)
		if (controller.task) {
			const currentMode = controller.stateManager.getGlobalSettingsKey("mode")
			const modelId = resolveActiveModelIdFromApiConfiguration(normalizedConfig, currentMode)
			controller.task.api = createTaskApiModelShim(modelId)
		}
		controller.handleApiConfigurationChanged(currentConfig, normalizedConfig)

		// Notify webview
		await controller.postStateToWebview()

		return Empty.create()
	} catch (error) {
		Logger.error(`Failed to update API configuration (partial): ${error}`)
		throw error
	}
}
