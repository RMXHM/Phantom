# Phantom

**An archived engineering experiment in extending the Cline VS Code extension.**

Phantom is a personal, experimental modification of [Cline](https://github.com/cline/cline). It explores two ideas on top of Cline's existing architecture:

1. **Saved multi-account switching** — keep local snapshots of several accounts and switch the active account without a full logout/login cycle.
2. **Parallel task windows** — open detached task panels with their own provider/model configuration, account pin, and controller-scoped state.

> **Project status: discontinued / archived.** This was a one-off portfolio experiment, not a product. It is not maintained, not synchronized with upstream Cline, and does not promise compatibility with future VS Code or Cline releases. No support or ongoing fixes are provided. It is not production-ready.

> [!WARNING]
> **Cline account service wind-down.** Upstream Cline has announced that new account sign-ups and purchases closed on **2026-12-16**, and existing Cline sign-in, the account dashboard, credits, and ClinePass are scheduled to stop working on **2027-01-15**; account data is scheduled for deletion by **2027-02-12**. Phantom is pinned to Cline `4.1.17` and does not include upstream's later wind-down warnings or provider-removal handling. The multi-account feature is built primarily around Cline accounts, so after the cutoff that flow will no longer be useful. Use your own provider API keys if experimenting with the inherited agent.

---

## Relationship with Cline

Phantom is a snapshot of the open-source Cline codebase with one custom feature commit on top, followed by documentation-only archival commits.

| Item | Detail |
| --- | --- |
| **Upstream project** | [Cline](https://github.com/cline/cline) (`cline/cline`) |
| **Upstream base** | `4.1.17`, commit `dac3b35ba485dbab3b5a73aca239b0d07ce071cf` (2026-09-04) |
| **Custom feature commit** | `ca9962695b89027157afcc7127a37aba5f2285ca` — `feat(core):add parallel instances and easy account switch` (2026-11-07) |
| **License** | Apache License 2.0, with original Cline copyright notices preserved (`LICENSE`, `apps/vscode/LICENSE`) |
| **Relationship** | Independent personal modification. **Not** an official Cline product, fork release, or endorsed project. |

Most of the repository — the VS Code agent, CLI, SDK, MCP support, tools, providers, docs, and build system — is inherited Cline code and remains credited to the Cline project. This README distinguishes inherited functionality from the custom changes.

The repository and portfolio piece are named **Phantom**. The custom commit also changed some display strings from “Cline” to **“Phantom”** (including the extension display name and walkthroughs), but that rebrand was incomplete: many UI strings, IDs, assets, and docs still say Cline. No official affiliation with Cline or ownership of its marks is claimed.

---

## The idea and engineering motivation

The starting point was a large, mature VS Code extension with an existing agent runtime, provider system, authentication service, webview UI, and protobuf/gRPC bridge. Rather than recreating that stack, the experiment asked: *how far can I extend Cline's existing architecture before its single-session assumptions get in the way?*

The custom code focuses on two friction points visible in the stock architecture:

- **One active account at a time.** Cline stores the active provider credentials in a shared `providers.json` store and keeps the active Cline identity in a singleton `AuthService`. Changing accounts normally means logging out and logging in again. There was no local notion of multiple saved authentication contexts that could be swapped quickly.
- **One primary task webview.** The extension's provider and controller were built around a single sidebar singleton, with state updates broadcast to active subscribers. Simply opening another webview with the same code would risk both windows sharing configuration, task state, and account credentials.

The custom commit therefore explores local account snapshots and detached task panels while leaving the inherited Cline agent functionality intact. Where the code comments describe earlier attempts — for example, an earlier panel-focus approach that switched the global auth session — those are noted below as part of the iterative development history.

---

## What was implemented

| Area | Status | Summary |
| --- | --- | --- |
| **Quick account switcher** | Implemented for Cline OAuth accounts; partial for API-key providers | Saved account snapshots in `providers.json`, deterministic account IDs, add-account OAuth flow, validated switching, re-auth marking, account dropdown UI. |
| **Parallel task windows** | Experimental core working; incomplete edge cases | Detached VS Code `WebviewPanel` windows with per-panel controller, in-memory configuration overlay, saved-account pinning, per-session credential injection, and controller-scoped state delivery. |
| **Task terminal shell setting** | Supporting / unrelated change | Added `cline.terminal.shellPath` (default `/bin/bash` on non-Windows) and task-terminal plumbing. Not part of the account/parallel design; left documented as a separate change. |
| **Branding / metadata changes** | Incidental and partial | Changed some UI and walkthrough strings to Phantom and added the `New Parallel Task` command/menu entry. Many Cline strings and identifiers remain. |
| **Tests** | Added and passing in a temporary clone | New tests for saved accounts, auth switching, panel configuration, and modified shell/URI tests. See [Testing and validation](#testing-and-validation). |
| **Archival cleanup** | Done | Rewrote this README, added archival notices to `SECURITY.md` and `CONTRIBUTING.md`, and removed the accidental temporary helper script `_fix_panel_config.py` from the repository. |

---

## Technical deep dive

### A. Multi-account switching

#### 1. Storage model: snapshots in the existing credential store

The feature does not introduce a new credential file. `apps/vscode/src/sdk/saved-accounts.ts` stores each saved account as a dedicated provider entry in the SDK's existing `providers.json`:

```text
providers.json
└── providers
    ├── cline                         # currently active session
    ├── saved-account-<accountId>     # saved Cline OAuth credentials (access, refresh, expiry, account ID)
    └── saved-account-<hash>          # saved API key for a supported key-based provider
```

- **Cline accounts** store the OAuth credential set: access token, refresh token, expiry, and account ID. Display metadata (`label`, `email`, `provider`, `needsReauth`, `lastSwitchedAtMs`) lives in the entry's `auth.metadata.savedAccount`.
- **API-key accounts** store the key plus the `apiConfiguration` field it belongs to. The current mapping covers only `openrouter`, `requesty`, and `hicap`.
- **Deterministic IDs:** a Cline account uses its account ID when valid (otherwise a SHA-256-derived 20-character ID from email/account seed); key-based accounts use a deterministic hash of `provider + apiKeyField`. Re-saving the same logical account updates its existing slot rather than creating an orphaned duplicate.
- **Migration and deduplication:** `migrateAndPurgeSavedAccounts()` scans saved entries, groups duplicates by account ID/email or provider key field, keeps and canonicalizes one entry, repairs placeholder `usr-…` labels, and is guarded to run once per session. Tests cover idempotence and canonicalization.
- **Secret boundary:** the list/add/remove RPC handlers explicitly return blank `api_key` and `api_key_field` values to the webview. The webview displays only labels, active state, and re-auth state. The credentials remain in the extension host's `providers.json`.

The inherited `ProviderSettingsManager` writes the file with `0600` permissions and the data directory with `0700` where POSIX modes are supported. That limits casual file access, but it is **not** OS keychain encryption: the tokens are still plaintext on disk.

#### 2. Capturing accounts and handling incomplete profiles

`AuthService` (`apps/vscode/src/sdk/auth-service.ts`) gained snapshot helpers and recovery logic:

- `snapshotWithProfile()` only writes a Cline snapshot after the account has an email/identity. If the profile API is temporarily unavailable at login, the snapshot is deferred in memory.
- `flushDeferredSnapshots()` retries those pending snapshots later (on restore, switch, or refresh), and `repairClineSnapshotLabel()` fixes snapshots whose label was a raw `usr-…` ID once a real email is known.
- Adding an account uses a dedicated **login intent** (`apps/vscode/src/sdk/login-intent.ts`): a `default` login makes the new tokens active; an `add-new-account` login snapshots the outgoing session first, routes the incoming account into its own `saved-account-*` slot, and leaves the active session alone.
- Only one browser login may be in flight at once (`_loginInFlight`), preventing overlapping OAuth flows from corrupting intents.

#### 3. OAuth flow and state validation

The main Cline login path uses the SDK's browser/device OAuth flow, which completes inside the SDK and does not always pass a callback through the extension's URI handler. The custom code handles this in two layers:

- Before opening the browser, `AuthService` records the login intent, including a fresh random nonce and a 10-minute TTL.
- On the legacy URI callback path (`SharedUriHandler` → `Controller.handleAuthCallback`), an optional `state` query parameter is now forwarded and checked against the pending intent: missing/stale intent and nonce mismatch are rejected. `loginNewAccount()` awaits completion of the whole login flow so the webview can immediately refresh the saved-account list.

This prevents a stale callback from being routed into the wrong account context, while the intent flag controls whether resulting credentials become active or are isolated into a saved slot.

#### 4. Switching accounts safely

`AuthService.switchToSavedAccount(accountId)` is deliberately ordered to avoid destroying the current session:

1. Refuse to switch while a login is in flight.
2. If the target is a Cline snapshot, re-snapshot the outgoing account first (its refresh token may have rotated while active).
3. Validate/refresh the incoming credentials *before* overwriting the active slot.
4. If validation yields no usable credentials, keep the active session intact, mark the target `needsReauth`, emit an auth update, and throw `ReauthRequiredError`.
5. Otherwise write the validated tokens into the active `cline` provider slot, resolve user info (falling back to stored identity if the profile endpoint is unavailable), update the snapshot with freshest tokens, clear `needsReauth`, and broadcast auth status so balance/org/model UI refreshes.
6. If the target is an API-key snapshot, write the stored key into the global API configuration and mark it recently switched.

The UI side is `AccountSwitcher.tsx`, rendered inside `AccountView` next to the account identity. It lists saved accounts with `(active)` and `— needs re-auth` markers, provides `+ Add new account`, and calls the RPCs `listSavedAccounts`, `loginNewAccount`, and `switchSavedAccount`. The RPC handlers live under `apps/vscode/src/core/controller/account/`.

```mermaid
sequenceDiagram
    actor User
    participant UI as AccountSwitcher
    participant RPC as Account RPC handlers
    participant Auth as AuthService
    participant Store as providers.json

    Note over User,Store: Add a new account
    User->>UI: + Add new account
    UI->>RPC: loginNewAccount
    RPC->>Auth: loginNewAccount
    Auth->>Store: Snapshot outgoing account (if present)
    Auth->>Auth: Create login intent (add-new-account, nonce)
    Auth-->>User: Browser/device OAuth flow
    User->>Auth: Complete sign-in
    Auth->>Auth: Validate intent/state, resolve profile email
    Auth->>Store: Save saved-account-{id}
    Auth-->>UI: Auth status update, refresh list

    Note over User,Store: Switch saved account
    User->>UI: Select saved account
    UI->>RPC: switchSavedAccount(accountId)
    RPC->>Auth: switchToSavedAccount(accountId)
    Auth->>Store: Re-snapshot outgoing account
    Auth->>Auth: Validate/refresh incoming credentials
    alt Credentials rejected
        Auth->>Store: Mark needsReauth
        Auth-->>UI: ReauthRequiredError (active session untouched)
    else Credentials valid
        Auth->>Store: Write active credentials, refresh snapshot
        Auth-->>UI: Auth status update
    end
```

#### 5. Limitations of the account feature

- Key-based snapshots only cover OpenRouter, Requesty, and Hicap.
- Key-based accounts are never marked active in the dropdown because `listSavedAccountsWithActive()` only computes an active match for Cline sessions.
- The `removeSavedAccount` RPC exists, but there is no remove-account control in the UI.
- Switching credentials is local to the extension host; it does not change or log out sessions in any external browser.
- The current implementation treats a thrown credential-validation error as needing re-auth (the code comment mentions a transient fallback, but the catch path leaves `validated` unset). This is conservative rather than destructive, but it can require re-login on network failures.

---

### B. Parallel task instances

Opening a second webview with Cline's stock controller would not produce an independent task instance: the extension host uses a singleton `StateManager`, a shared `providers.json`, a process-wide `AuthService`, and a single state-broadcast stream. The custom design adds isolation at four layers: **window lifecycle, configuration, credentials, and state delivery**.

#### 1. Detached panels and controller identity

`apps/vscode/src/hosts/vscode/ParallelPanelRegistry.ts` owns parallel windows:

- A new `VscodeWebviewProvider` is constructed with `registerAsInstance = false`, so it does **not** replace the sidebar provider returned by `WebviewProvider.getInstance()` (`apps/vscode/src/core/webview/WebviewProvider.ts`).
- Before the panel's webview is resolved, `bindControllerToPanel(panelId)` assigns a UUID `panelId` to the provider and its `Controller`. This ordering matters because early webview gRPC requests (including state subscription) must already know which panel they belong to.
- `vscode.window.createWebviewPanel("cline.parallelTaskWindow", "Cline - Parallel Task", ViewColumn.Beside, ...)` creates a free-form editor panel rather than another sidebar `WebviewView`. The panel enables scripts, retains context when hidden, and restricts local resources to the extension path.
- `VscodeWebviewProvider` gained a panel-backed path: `resolveWebviewPanel()`, panel-aware `getWebviewUrl()`/`getCspSource()`/`postMessageToWebview()`, and a disposal hook. Unlike a sidebar view, the panel is resolved once and clears its task state on creation.
- The panel can be opened through a webview message (`open_parallel_window`) from `NewParallelTaskButton` in the task header, or through the registered command `cline.newParallelWindow` (hidden from the command palette, available in the sidebar view menu).
- `ParallelPanelRegistry.dispose()` clears the panel's overlay, binding, and registry entry; `disposeAll()` runs during extension teardown.

This uses VS Code's `WebviewPanel` API rather than trying to duplicate the sidebar view. That is the key reason multiple task windows are possible at all: `WebviewPanel`s are free-form and independently managed, whereas the sidebar has a single `WebviewView` identity.

#### 2. Per-panel configuration overlay

`apps/vscode/src/sdk/panel-config.ts` defines `PanelConfigRegistry`, an **in-memory** `Map<panelId, PanelConfigOverride>`:

```ts
interface PanelConfigOverride {
    panelId: string
    apiConfiguration?: Partial<ApiConfiguration>  // only fields this panel changed
    savedAccountId: string | null                 // saved-account pin
    createdAtMs: number
}
```

- `resolveApiConfiguration(panelId, globalConfig)` returns global configuration untouched for the sidebar or an untouched panel; otherwise it merges the panel's field-level overlay over the live global config. Unchanged fields continue to follow global values.
- The panel's effective configuration is obtained through `Controller.getEffectiveApiConfiguration()`.
- Panel-aware branches were added to the API configuration handlers (`apps/vscode/src/core/controller/models/`):
  - `commitModelSelection`: pins only the provider/model fields for the panel.
  - `updateApiConfiguration`, `updateApiConfigurationPartial`, `updateApiConfigurationProto`: normalize against the panel's effective configuration, record only changed fields in the overlay, update the task's API model shim, and post state to that panel only. The shared global `StateManager` is not mutated.
- `getStateToPostToWebview()` returns the panel-merged `apiConfiguration` and includes `panelId` in `ExtensionState`, so each webview renders the model/provider it actually owns.
- The overlay is session-scoped: closing the panel deletes it, and nothing is persisted to disk.

#### 3. Saved-account pinning and session credential injection

For panels, account switching is local rather than global:

- At panel creation, `PanelConfigRegistry.ensureCreated(panelId, AuthService.getInstance())` pins the panel to the currently active saved account, if one exists and matches the current session. If the active account has not been saved yet, the panel starts unpinned and follows global configuration until bound.
- `switchSavedAccount` checks `controller.panelId`: for a panel it sets `PanelConfigRegistry.setSavedAccount(panelId, accountId)` and re-posts that panel's state. It does **not** call `AuthService.switchToSavedAccount()` and does not alter the sidebar's active session.
- `PanelAccountBindingRegistry.apply()` (`account-binding.ts`) is now effectively a diagnostic watermark: an earlier iteration switched the global `AuthService` session when a panel gained focus, but that made concurrent panels collide on the shared credential set. The comment in the code documents this refactor.
- At task session construction, `SdkSessionConfigBuilder.build()` reads `getPanelId()` and passes two overrides into `buildSessionConfig()` (`cline-session-factory.ts`):
  - `apiConfigurationOverride`: the panel's merged configuration.
  - `clineAuthTokenOverride`: for a pinned Cline account, the saved snapshot's access token.
- `buildSessionConfig()` uses the override instead of reading the global `StateManager`, and for the `cline`/`cline-pass` provider injects the token as `clineApiKey` on the session copy. This lets two panels address two accounts without changing the global `AuthService`.

#### 4. Controller-scoped state isolation and cross-window updates

The inherited state stream was a `Set` of subscribers, so one controller's state could be broadcast to every webview. The custom code changes this in `apps/vscode/src/core/controller/state/subscribeToState.ts`:

- `activeStateSubscriptions` is now a `Map<StreamingResponseHandler, Controller>`. Each subscription is permanently associated with the controller that owns that webview.
- `sendStateUpdate(state, sourceController)` delivers the given snapshot **only** to subscribers owned by `sourceController`.
- Other controllers are not sent the source snapshot. Instead they are poked to run `postStateToWebview()` and build their own task-scoped state (own task, own config, own chat context).
- A per-controller `WeakMap` timestamp enforces a `1000 ms` rebroadcast cooldown so cross-window pokes cannot ping-pong indefinitely.
- `WebviewGrpcBridge` and `SdkController` pass their controller through to `sendStateUpdate`; `SdkController.handleGrpcRequest`/webview message plumbing waits briefly for panel binding if an early request races ahead of assignment.

```mermaid
flowchart LR
    subgraph VS["VS Code extension host"]
        Sidebar["Sidebar WebviewView<br/>Provider + Controller"]
        P1["Parallel WebviewPanel 1<br/>Provider + Controller (panelId=P1)"]
        P2["Parallel WebviewPanel 2<br/>Provider + Controller (panelId=P2)"]
        Reg["ParallelPanelRegistry"]
        Overlay["PanelConfigRegistry<br/>per-panel overlay + account pin"]
        State["StateManager<br/>global config + providers.json"]
        Auth["AuthService<br/>saved-account snapshots"]
        Session["SdkSessionConfigBuilder<br/>→ buildSessionConfig"]
    end

    Reg --> P1
    Reg --> P2
    P1 -->|reads/writes effective config| Overlay
    P2 -->|reads/writes effective config| Overlay
    Overlay -->|merge over global| State
    P1 -->|pinned Cline token| Session
    P2 -->|pinned Cline token| Session
    Sidebar -->|global account switch| Auth
    Auth -->|snapshots| State
    State --> Session
    P1 -->|state update| P1
    P2 -->|state update| P2
    P1 -.->|cooldown-guarded poke| P2
    P2 -.->|cooldown-guarded poke| P1
    Sidebar -->|global config / active account| State
```

#### 5. Why this needed more than “just open another window”

A second window would inherit three shared mutable singletons unless each was addressed:

1. **Configuration:** `StateManager` and `providers.json` are process-wide, so changing model/provider in one window would normally affect every window. The overlay creates a panel-local diff without persisting it.
2. **Credentials:** the global `AuthService` has one active session. A panel needs a credential snapshot resolved at session-build time, not a global login swap.
3. **State routing:** task-scoped state (`currentTaskItem`, chat messages, `apiConfiguration`) cannot be broadcast to all subscribers without cross-window contamination. Subscriptions are keyed by controller and only the source controller's snapshot is delivered directly.
4. **Lifecycle:** the sidebar provider must remain the singleton; parallel providers must not displace it, and closing a panel must clean up its overlay/binding/task state.

#### 6. Limitations of parallel windows

- **API-key pinning is metadata-only for panels.** `PanelConfigRegistry.getSavedAccountToken()` returns a token only for `cline` provider snapshots. A panel pinned to an OpenRouter/Requesty/Hicap snapshot has the pin recorded, but its saved API key is not injected into the panel's session configuration.
- **Pinned Cline tokens are not refreshed per panel.** The stored access token is copied into the session; if it expires while a panel is long-running, that panel has no per-panel refresh flow and may need a switch/re-auth.
- **Panels opened before the active account is saved are unpinned.** `ensureCreated` only pins when `AuthService.isAuthenticated()` and `currentSavedAccountId()` resolves.
- **Per-panel active marker reflects the global session.** The account dropdown's active state is computed from the global `AuthService` session, so in a panel it may not match that panel's pin.
- **Overlay changes stay pinned for the panel lifetime.** `setChangedFields` records changed fields, but there is no per-field unpin path; the overlay is reset only when the panel is disposed. Global settings outside `ApiConfiguration` and task history remain shared through `StateManager`.
- **Window chrome is partially Cline-branded.** Panel titles still use `Cline - Parallel Task` / `Cline - Parallel N`.
- **No live end-to-end validation** of two simultaneous authenticated panels was performed during archival verification; see [Testing and validation](#testing-and-validation).

---

### C. Other modifications

These are supporting or incidental changes from the same commit, not headline features:

- **Task terminal shell override** (`apps/vscode/src/utils/shell.ts`, `executeCommandInTerminal.ts`, `VscodeTerminalManager.ts`, `package.json`): adds `cline.terminal.shellPath` (default `/bin/bash`, machine-overridable) and a `getClineTaskShell()` helper. On non-Windows it makes extension-created task terminals use that shell and sets `SHELL` accordingly; on Windows it returns `undefined` and keeps inherited behavior. This is independent of accounts and parallel windows.
- **Branding strings** (`apps/vscode/package.json`, walkthroughs, onboarding/welcome views, webview HTML title): changes some “Cline” display strings to “Phantom”. It is incomplete and does not change package IDs, publisher metadata, repository URLs, or all UI strings.
- **New command wiring:** `cline.newParallelWindow` in `registry.ts` and `extension.ts`, plus sidebar menu entry and `New Parallel Task` command metadata.
- **Webview message/protobuf plumbing:** `open_parallel_window` in `WebviewMessage.ts`; `panelId` in `ExtensionState`; saved-account RPCs in `apps/vscode/proto/cline/account.proto` and `apps/vscode/src/core/controller/account/`.
- **Tests:** `saved-accounts.test.ts`, `auth-service.test.ts`, `panel-config.test.ts`, and updated shell/URI tests.
- **Lockfile churn:** `bun.lock` was rewritten to lockfile version 3. Inherited workflows pin Bun `1.3.13`/`1.3.14`, which cannot parse that version; this is one reason the inherited CI is not used on this archived snapshot. No attempt was made to repair upstream CI.
- **Removed during archival cleanup:** `_fix_panel_config.py`, a temporary patch script that rewrote `panel-config.ts`. It was committed accidentally with the feature work and is not part of the application.

---

## Why the approaches worked

The implementation did not replace Cline's agent runtime. It worked by fitting into seams that already existed:

| Existing abstraction | How the custom work used it |
| --- | --- |
| **`providers.json` + `ProviderSettingsManager`** | Served as a single credential source of truth. Saved accounts became additional provider entries, so snapshot reads/writes, migration, and permissions reuse the existing store rather than a parallel secret format. Deterministic keys make re-snapshotting idempotent. |
| **`AuthService` singleton** | Already owned Cline login, refresh, user info, and token writes. Extending it kept account validation and post-switch UI refreshes consistent with the inherited auth flow. |
| **`WebviewProvider` / `VscodeWebviewProvider`** | Already abstracted message handling and webview assets. Adding a `WebviewPanel` path and `registerAsInstance=false` preserved the sidebar singleton while allowing detached providers. |
| **`Controller` / SDK session builder** | `buildSessionConfig` already centralizes provider, model, base URL, and API-key resolution. Threading a panel config override and token override there isolates inference without forking the provider layer. |
| **gRPC/protobuf handlers** | Existing configuration RPCs were natural interception points: panel branches write to `PanelConfigRegistry` instead of `StateManager`, keeping webview behavior unchanged. |
| **VS Code `WebviewPanel` API** | Provides multiple independently disposable webview instances beside the sidebar, with their own message channels and lifecycle events. |
| **React webview UI** | The account dropdown and parallel button use existing webview components and RPC clients, keeping the UI change localized. |

The core design choices were:

- **Snapshot before swap, validate before commit.** Re-snapshotting the outgoing account preserves rotated refresh tokens; validating the target before writing the active slot means a rejected account becomes `needsReauth` rather than logging the user out.
- **Overlay instead of copy.** Panels merge field-level overrides over the live global configuration, so unchanged settings still follow global changes while touched fields stay local.
- **Credential override at the session boundary.** Injecting a pinned Cline token into the session config copy avoids mutating the global `AuthService` during panel focus or task start.
- **Controller identity for state routing.** Keying subscriptions by controller (not a mutable panel-id string or a global set) makes state delivery 1:1 and avoids leaking task/chat state across windows; the cooldown prevents re-broadcast loops.

These choices also explain the trade-offs: in-memory overlays are intentionally ephemeral, panel-specific credential handling had to be added at multiple integration points (so future handlers could be missed), and the saved-account store inherits plaintext `providers.json` storage rather than OS keychain storage.

---

## Known limitations and unfinished work

- **Archived snapshot:** base is Cline `4.1.17` (2026-09-04); it is not synchronized with later upstream Cline changes, including the upstream Cline account wind-down handling. Upstream Cline itself entered maintenance mode; no future security fixes are promised here either.
- **Cline account cutoff:** the multi-account flow depends primarily on Cline accounts. After **2027-01-15**, Cline sign-in/dashboard/credits/ClinePass are scheduled to stop working; data is scheduled for deletion by **2027-02-12**. This build does not warn the user about that transition.
- **Plaintext credential snapshots:** multiple Cline access/refresh tokens and API keys are stored in `providers.json` in plaintext (file/directory permissions `0600`/`0700` on POSIX where supported, no encryption on Windows). Do not commit `providers.json`, share extension storage, or use this as a credential-management design.
- **Key-based account gaps:** only `openrouter`, `requesty`, and `hicap`; no active marker for key accounts; parallel key pinning does not inject the key; no remove-account UI.
- **Panel gaps:** no per-panel token refresh; panels created before a saved account exists stay unpinned; active marker in a panel reflects the global session; overlay fields remain pinned until panel disposal; some panel window titles still say Cline.
- **Not production-hardened:** no end-to-end test suite for live OAuth switches or two concurrent authenticated panels was run during archival; the inherited CI is incompatible with the custom lockfile version and repository Actions are intentionally disabled.
- **Security policy:** `SECURITY.md` documents that Phantom is archived and not covered by Cline's official security support or vulnerability disclosure program; no active security maintenance or response commitment is provided.
- **Inherited third-party/bundled notices:** the pinned tree has no consolidated third-party notice file; if anyone distributes built extension bundles, they should generate and include required dependency/runtime notices for the Apache-2.0 distribution.

---

## Technology and architecture

| Layer | Technology |
| --- | --- |
| Language / runtime | TypeScript, Node.js, Bun workspaces |
| Extension host | VS Code Extension API (`WebviewView`, `WebviewPanel`, commands, configuration) |
| Webview UI | React, Tailwind-style utility classes, `@vscode/webview-ui-toolkit` |
| Client-host protocol | Protobuf-generated messages over an extension/webview gRPC bridge |
| Agent runtime | Inherited Cline SDK (`@cline/core` and related packages) |
| Tests | Vitest and Bun's built-in test runner |
| UI preview | Storybook (component preview during validation; not committed as a custom story) |

### Key custom files

| File | Role |
| --- | --- |
| `apps/vscode/proto/cline/account.proto` | Saved-account message and RPC additions |
| `apps/vscode/src/sdk/saved-accounts.ts` | Snapshot storage, deterministic IDs, migration/dedup, removal |
| `apps/vscode/src/sdk/auth-service.ts` | Login intents, navigating add-account flow, validated switching, re-auth |
| `apps/vscode/src/sdk/login-intent.ts` | Login intent kind, nonce, TTL |
| `apps/vscode/src/sdk/errors/reauth-required.ts` | Re-auth error type |
| `apps/vscode/src/core/controller/account/*.ts` | Account RPC handlers (list/add/switch/remove/login) |
| `apps/vscode/webview-ui/src/components/account/AccountSwitcher.tsx` | Account dropdown UI |
| `apps/vscode/webview-ui/src/components/account/AccountView.tsx` | Embeds switcher in account view |
| `apps/vscode/src/sdk/panel-config.ts` | Per-panel configuration overlay and account pin |
| `apps/vscode/src/sdk/account-binding.ts` | Panel binding registry; documented focus-follows refactor |
| `apps/vscode/src/hosts/vscode/ParallelPanelRegistry.ts` | Detached panel lifecycle |
| `apps/vscode/src/hosts/vscode/VscodeWebviewProvider.ts` | Panel-capable webview provider |
| `apps/vscode/src/core/webview/WebviewProvider.ts` | Non-singleton provider construction |
| `apps/vscode/src/core/controller/state/subscribeToState.ts` | Controller-scoped state delivery and rebroadcast cooldown |
| `apps/vscode/src/core/controller/state/getStateToPostToWebview.ts` | Panel-merged state snapshot |
| `apps/vscode/src/sdk/webview-grpc-bridge.ts` | Passes source controller with state updates |
| `apps/vscode/src/sdk/SdkController.ts` | `panelId` identity and effective config access |
| `apps/vscode/src/sdk/sdk-session-config-builder.ts` | Injects panel config and pinned token override |
| `apps/vscode/src/sdk/cline-session-factory.ts` | Uses override config and `clineApiKey` injection |
| `apps/vscode/src/core/controller/models/*.ts` | Panel-aware model/API configuration handlers |
| `apps/vscode/src/utils/shell.ts` | `getClineTaskShell()` shell setting helper |

---

## Testing and validation

Validation was performed in a temporary clone outside the working repository so the repository stayed clean. The temp clone used Bun `1.4.2`; dependency install with lifecycle scripts skipped (`--ignore-scripts`), SDK build, protobuf generation, and Storybook production build all succeeded there. (`grpc-tools` needed a local `protoc` symlink in that environment.)

| Test file | Runner | Result |
| --- | --- | --- |
| `apps/vscode/src/sdk/saved-accounts.test.ts` | Vitest | Passed (with auth-service suite: **60 passed** across 2 files) |
| `apps/vscode/src/sdk/auth-service.test.ts` | Vitest | Passed (included in the 60 above) |
| `apps/vscode/src/sdk/panel-config.test.ts` | Bun test | **9 passed** |
| `apps/vscode/src/test/shell.test.ts` | Bun test | **38 passed** |
| `apps/vscode/src/services/uri/SharedUriHandler.test.ts` | Bun test | **17 passed** |
| **Total** | | **124 passing** |

What the tests cover:

- **Saved accounts:** Cline credential snapshot round-trip, `providers.json` keying, key-based snapshots without secrets in metadata, deterministic IDs, `usr-…` label repair, duplicate migration/canonicalization/idempotence, sorting, removal, invalid IDs, re-auth metadata, and metadata updates that preserve secrets.
- **Auth service:** add-account intent routing leaving the active session untouched, concurrent-login rejection, rejected-credential `ReauthRequiredError` with active session preserved, successful credential swap and refresh, snapshot updates, plus existing auth tests.
- **Panel config:** global fallback, field-level overlay, global changes flowing to untouched fields, panel-to-panel isolation, saved-account pin/token exposure, rejection of unknown pins, non-Cline token suppression, and delete cleanup.
- **Shell / URI handler:** inherited shell detection plus new task shell behavior; URI handler state forwarding tests.

What was **not** validated:

- No live VS Code Extension Host end-to-end test of a real OAuth add-account/switch flow was run during archival.
- No live two-window concurrency test with two real Cline accounts was run.
- No live extension-host screenshot was produced; a Storybook component preview with mocked account data was used during the audit, not committed to the repo.
- No performance benchmarks or claim of production reliability is made.
- GitHub Actions was left intentionally disabled rather than repairing inherited Cline CI; the inherited lockfile/Bun mismatch is documented above.

---

## Development process and AI-assisted implementation

Phantom originated from Cline's existing codebase, not from a blank repository. The inherited architecture was used as the foundation: the existing VS Code extension, webview UI, protobuf/gRPC plumbing, `AuthService`, `StateManager`/`providers.json`, and SDK session builder were extended rather than replaced.

**Cline played two distinct roles in this project:**

- **Cline, the software project,** is the open-source AI coding agent whose codebase I modified. Its existing architecture and conventions provided the foundation and remain credited to the upstream project.
- **Cline, the AI coding assistant,** was also used during development as an AI coding assistant. This is confirmed by the developer rather than inferred from Git metadata.

**AI-assisted development:** AI assistance was used to explore the existing architecture, investigate technical possibilities, and help implement the modifications. The project was an experiment in changing a large, complex VS Code extension, including approaches whose feasibility was not obvious at the start — for example, preserving multiple authentication contexts inside Cline's existing credential store and giving detached task panels independent configuration, credentials, and state. The implementation and its limitations should be evaluated from the actual source code in this repository and the documented behavior above, not from assumptions about what the assistant did or did not contribute.

**Scope of attribution:** The Git history contains a single squashed custom commit (`ca9962695`) and does not preserve conversations, prompts, or individual development sessions. No specific session details are reconstructed or invented here, and Cline did not independently perform all of the work: the repository is the author's exploratory modification and implementation, developed with AI assistance. The custom commit also includes the kinds of artifacts one would expect from an exploratory change: a partial Phantom rebrand, an unrelated task-shell override, an accidental patch script, and a lockfile rewrite. The archival cleanup removes the patch script and documents the rest honestly rather than presenting the work as a finished product.

---

## Credits and licensing

### Original project

Phantom is based on [Cline](https://github.com/cline/cline), an open-source AI coding agent. All inherited features and code remain the work of the Cline project and its contributors. Upstream source for this snapshot is commit `dac3b35ba485dbab3b5a73aca239b0d07ce071cf` (`4.1.17`).

### License

This repository retains the upstream **Apache License 2.0**:

- `LICENSE` — Apache License 2.0, Copyright 2026 Cline Bot Inc.
- `apps/vscode/LICENSE` — Apache License 2.0 for the extension package.

Original copyright and license notices are preserved. No ownership is claimed over upstream Cline code.

### Custom modifications

The custom experiment (`ca9962695`) was written by RMXHM in 2026. It is provided as-is under the same Apache-2.0 terms, with no warranty and no support. See [LICENSE](./LICENSE).

### Non-affiliation

Phantom is not affiliated with, sponsored by, or endorsed by Cline. “Cline” and associated names/marks belong to their respective owners. Some custom UI text refers to “Phantom”; that naming is incomplete and does not indicate an official rebrand or endorsement.
