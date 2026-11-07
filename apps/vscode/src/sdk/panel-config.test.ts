import { beforeEach, describe, expect, it, mock } from "bun:test"

// getSavedAccount resolves providers.json through the ProviderSettingsManager.
// Route it through a mutable delegate so tests control which saved accounts
// "exist" without touching disk.
let getSavedAccountImpl: (id: string) => ReturnType<typeof import("./saved-accounts").getSavedAccount> = () => null
mock.module("./saved-accounts", () => ({
	getSavedAccount: (id: string) => getSavedAccountImpl(id),
}))

mock.module("@/shared/services/Logger", () => ({
	Logger: { error: () => {}, log: () => {}, warn: () => {}, debug: () => {} },
}))

import type { ApiConfiguration } from "@shared/api"
import { PanelConfigRegistry } from "./panel-config"

const GLOBAL_CONFIG = {
	actModeApiProvider: "anthropic",
	planModeApiProvider: "anthropic",
	actModeApiModelId: "claude-sonnet-4",
	planModeApiModelId: "claude-sonnet-4",
	anthropicApiKey: "global-key",
} as unknown as ApiConfiguration

describe("PanelConfigRegistry", () => {
	beforeEach(() => {
		PanelConfigRegistry.clear()
		getSavedAccountImpl = () => null
	})

	it("returns the global configuration untouched for panels without overrides", () => {
		const resolved = PanelConfigRegistry.resolveApiConfiguration("p1", GLOBAL_CONFIG)
		expect(resolved).toBe(GLOBAL_CONFIG)
		expect(PanelConfigRegistry.hasApiOverrides("p1")).toBe(false)
	})

	it("panel-changed fields override global; unset fields follow global", () => {
		PanelConfigRegistry.ensureCreated("p1")
		PanelConfigRegistry.setApiFields("p1", { actModeApiProvider: "openrouter" } as Partial<ApiConfiguration>)

		const resolved = PanelConfigRegistry.resolveApiConfiguration("p1", GLOBAL_CONFIG)
		expect(resolved.actModeApiProvider).toBe("openrouter")
		// Unset fields still follow the global snapshot.
		expect(resolved.planModeApiProvider).toBe(GLOBAL_CONFIG.planModeApiProvider)
		expect(resolved.actModeApiModelId).toBe(GLOBAL_CONFIG.actModeApiModelId)
		// The global snapshot itself is never mutated.
		expect(GLOBAL_CONFIG.actModeApiProvider).toBe("anthropic")
	})

	it("later global changes flow through to panels that never diverged on that field", () => {
		PanelConfigRegistry.ensureCreated("p1")
		PanelConfigRegistry.setApiFields("p1", { actModeApiProvider: "openrouter" } as Partial<ApiConfiguration>)

		const nextGlobal = { ...GLOBAL_CONFIG, actModeApiModelId: "gpt-5" } as unknown as ApiConfiguration
		const resolved = PanelConfigRegistry.resolveApiConfiguration("p1", nextGlobal)
		// Panel's explicit field sticks…
		expect(resolved.actModeApiProvider).toBe("openrouter")
		// …while fields it never touched follow the updated global value.
		expect(resolved.actModeApiModelId).toBe("gpt-5")
	})

	it("merges successive field updates without dropping earlier ones", () => {
		PanelConfigRegistry.setApiFields("p1", { actModeApiProvider: "openrouter" } as Partial<ApiConfiguration>)
		PanelConfigRegistry.setApiFields("p1", { openRouterApiKey: "panel-key" } as Partial<ApiConfiguration>)

		const resolved = PanelConfigRegistry.resolveApiConfiguration("p1", GLOBAL_CONFIG)
		expect(resolved.actModeApiProvider).toBe("openrouter")
		expect((resolved as Record<string, unknown>).openRouterApiKey).toBe("panel-key")
		expect(PanelConfigRegistry.hasApiOverrides("p1")).toBe(true)
	})

	it("keeps panels isolated from one another", () => {
		PanelConfigRegistry.setApiFields("p1", { actModeApiProvider: "openrouter" } as Partial<ApiConfiguration>)
		PanelConfigRegistry.setApiFields("p2", { actModeApiProvider: "gemini" } as Partial<ApiConfiguration>)

		expect(PanelConfigRegistry.resolveApiConfiguration("p1", GLOBAL_CONFIG).actModeApiProvider).toBe("openrouter")
		expect(PanelConfigRegistry.resolveApiConfiguration("p2", GLOBAL_CONFIG).actModeApiProvider).toBe("gemini")
	})

	it("pins a panel to an existing saved account and exposes its cline token", () => {
		getSavedAccountImpl = (id: string) =>
			id === "acct-1"
				? ({
						id: "acct-1",
						label: "Work",
						email: "work@example.com",
						provider: "cline",
						clineCredentials: { accessToken: "token-1" },
					} as ReturnType<typeof import("./saved-accounts").getSavedAccount>)
				: null

		expect(PanelConfigRegistry.setSavedAccount("p1", "acct-1")).toBe(true)
		expect(PanelConfigRegistry.getSavedAccountId("p1")).toBe("acct-1")
		expect(PanelConfigRegistry.getSavedAccountToken("p1")).toBe("token-1")

		// Unpinning restores global-follow.
		expect(PanelConfigRegistry.setSavedAccount("p1", null)).toBe(true)
		expect(PanelConfigRegistry.getSavedAccountId("p1")).toBe(null)
		expect(PanelConfigRegistry.getSavedAccountToken("p1")).toBe(undefined)
	})

	it("rejects pins to unknown saved accounts", () => {
		expect(PanelConfigRegistry.setSavedAccount("p1", "does-not-exist")).toBe(false)
		expect(PanelConfigRegistry.getSavedAccountId("p1")).toBe(null)
	})

	it("does not expose a token for non-cline provider snapshots", () => {
		getSavedAccountImpl = (id: string) =>
			id === "key-acct"
				? ({
						id: "key-acct",
						label: "OR",
						email: "",
						provider: "openrouter",
						apiKey: "sk-or-key",
						apiKeyField: "openRouterApiKey",
					} as ReturnType<typeof import("./saved-accounts").getSavedAccount>)
				: null

		expect(PanelConfigRegistry.setSavedAccount("p1", "key-acct")).toBe(true)
		expect(PanelConfigRegistry.getSavedAccountToken("p1")).toBe(undefined)
	})

	it("delete drops the override so the panel reverts to global", () => {
		PanelConfigRegistry.setApiFields("p1", { actModeApiProvider: "openrouter" } as Partial<ApiConfiguration>)
		PanelConfigRegistry.delete("p1")
		expect(PanelConfigRegistry.get("p1")).toBeUndefined()
		expect(PanelConfigRegistry.resolveApiConfiguration("p1", GLOBAL_CONFIG)).toBe(GLOBAL_CONFIG)
	})
})
