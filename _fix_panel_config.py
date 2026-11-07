import re

p = 'apps/vscode/src/sdk/panel-config.ts'
with open(p) as f:
    s = f.read()

# Replace ensureCreated method: from the doc comment through closing brace
# The file uses real tab chars; match with \t
old_method_re = re.compile(
    r'\t/\*\* Creates an override for a panel.*?'
    r'\*/\n'
    r'\tstatic ensureCreated\(panelId: string\): void \{\n'
    r'\t\tif \(!PanelConfigRegistry\.overrides\.has\(panelId\)\) \{\n'
    r'\t\t\tPanelConfigRegistry\.overrides\.set\(panelId, \{\n'
    r'\t\t\t\tpanelId,\n'
    r'\t\t\t\tsavedAccountId: null,\n'
    r'\t\t\t\tcreatedAtMs: Date\.now\(\),\n'
    r'\t\t\t\}\n'
    r'\t\t\}\n'
    r'\t\}\n',
    re.DOTALL
)

new_method = (
    '\t/** Creates an override for a panel and pins it to the currently active saved-account\n'
    ' * snapshot (passed via `authService`). Normal case: a parallel window is independent\n'
    ' * from the sidebar and from other panels for account state from the moment it opens.\n'
    ' *\n'
    ' * When `authService` is null/undefined (extension startup before local-auth completes),\n'
    ' * the panel stays unpinned (`savedAccountId: null`) and follows the global active account\n'
    ' * until focus-follows applies one at panel activation time. That makes "follow global"\n'
    ' * an opt-in state reached by omission, not the created-at-default.\n'
    ' */\n'
    '\tstatic ensureCreated(panelId: string, authService: AuthService | null = null): void {\n'
    '\t\tif (PanelConfigRegistry.overrides.has(panelId)) {\n'
    '\t\t\treturn\n'
    '\t\t}\n'
    '\t\tlet savedAccountId: string | null = null\n'
    '\t\tif (authService !== null && authService._clineAuthInfo?.userInfo?.id) {\n'
    '\t\t\tsavedAccountId = authService._clineAuthInfo.userInfo.id\n'
    '\t\t}\n'
    '\t\tPanelConfigRegistry.overrides.set(panelId, {\n'
    '\t\t\tpanelId,\n'
    '\t\t\tsavedAccountId,\n'
    '\t\t\tcreatedAtMs: Date.now(),\n'
    '\t\t})\n'
    '\t}\n'
)

matches = list(old_method_re.finditer(s))
print(f'Found {len(matches)} matches for ensureCreated')
if not matches:
    idx = s.find('ensureCreated')
    if idx >= 0:
        print('Context around ensureCreated:')
        print(repr(s[idx-50:idx+400]))
    exit(1)

s = old_method_re.sub(new_method, s, count=1)

with open(p, 'w') as f:
    f.write(s)
print('OK: panel-config.ts updated')
