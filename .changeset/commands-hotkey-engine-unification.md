---
'platejs': patch
---

- Unify `isHotkey`, plugin shortcut dispatch, and `<CommandBar>` onto one realm-aware, AltGr-safe hotkey engine with strict platform `Mod+` isolation, typed-character priority over layout fallbacks, literal digit fallback, and narrow Apple `Cmd/Ctrl+Option+<letter>` fallback (preventing AZERTY `Cmd+W` and QWERTZ `Ctrl+Y` from misfiring `Mod+Z`)
- Fix `CodeBlockPlugin.configure({ shortcuts })` so configured `toggle` keys override the default unbound binding
- Remove unused `preventDefault` and `target` fields from `PluginShortcutSpec` and shortcut compilation
