import type { ApiConfiguration } from "@shared/api"
import { toLegacyApiProvider } from "@/shared/model-catalog/provider-helpers"
import { Empty } from "@/shared/proto/cline/common"
import { CommitModelSelectionRequest } from "@/shared/proto/cline/models"
import { getProviderModelIdKey } from "@/shared/storage/provider-keys"
import {
	hasProviderCatalogStateController,
	type ProviderCatalogController,
	parseModeRequest,
	parseProviderIdRequest,
	toModelSelection,
} from "./providerCatalogShared"

export async function commitModelSelection(
	controller: ProviderCatalogController,
	request: CommitModelSelectionRequest,
): Promise<Empty> {
	const providerId = parseProviderIdRequest(request.providerId)
	const mode = parseModeRequest(request.mode)
	const selection = toModelSelection(request, providerId)

	// Parallel panel: pin ONLY the provider + model fields to the panel's
	// overlay. The provider catalog (providers.json) stays global — selections
	// made inside a parallel window must not switch models in other windows.
	const panelId = (controller as { panelId?: string }).panelId
	if (panelId) {
		const { PanelConfigRegistry } = await import("@/sdk/panel-config")
		const legacyProvider = toLegacyApiProvider(providerId.toString())
		PanelConfigRegistry.setApiFields(panelId, {
			[`${mode}ModeApiProvider`]: legacyProvider,
			[getProviderModelIdKey(legacyProvider, mode)]: selection.modelId,
		} as Partial<ApiConfiguration>)
		await (controller as { postStateToWebview?: () => Promise<void> }).postStateToWebview?.()
		return Empty.create()
	}

	const previousApiConfiguration = hasProviderCatalogStateController(controller)
		? controller.stateManager.getApiConfiguration?.()
		: undefined
	const cachedModels = controller.getProviderCatalog().peekModels(providerId)
	const baseModelInfoHint = cachedModels?.ok ? cachedModels.models.get(selection.modelId) : undefined
	if (baseModelInfoHint) {
		controller.getProviderConfigStore().commitSelection(providerId, mode, selection, baseModelInfoHint)
	} else {
		controller.getProviderConfigStore().commitSelection(providerId, mode, selection)
	}

	if (hasProviderCatalogStateController(controller)) {
		controller.stateManager.setGlobalStateBatch({
			[`${mode}ModeApiProvider`]: toLegacyApiProvider(providerId.toString()),
			[getProviderModelIdKey(toLegacyApiProvider(providerId.toString()), mode)]: selection.modelId,
		})
		await controller.stateManager.flushPendingState?.()
		const nextApiConfiguration = controller.stateManager.getApiConfiguration?.()
		if (nextApiConfiguration) {
			controller.handleApiConfigurationChanged?.(previousApiConfiguration ?? {}, nextApiConfiguration)
		}
		// A model-only commit changes state the chat view renders (the model
		// label under the input reads `apiConfiguration` from pushed state),
		// so push the updated state instead of waiting for an unrelated
		// action (e.g. sending a message) to refresh it.
		await controller.postStateToWebview?.()
	}

	return Empty.create()
}
