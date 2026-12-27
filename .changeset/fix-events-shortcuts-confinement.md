---
'platejs': patch
---

- Fix cross-bucket shortcut priority ordering across `Mod`/`Ctrl`/`Meta` and space aliases, and align `pluginShortcuts` with `compileKeymap`
- Gate `domEventFacet` handlers in `PlateView` and nested roots across `readOnly`, `AuthoredPlugin` preview views, and block-read-only lenses, and type `editOnlyFacet` policy keys
- Fix `BaseCopilotPlugin` read-only event policy and `mouseDownCapture` dismissal, and fix nested-root `Mod+Shift+ArrowUp`/`ArrowDown` shortcut lookup casing
- Short-circuit `BlockPlaceholderPlugin` selection and empty-block checks before querying the DOM for an editor placeholder
- Default `formatShortcutLabel` platform via `usesAppleDOMHotkeys()` and render Apple keycap glyphs for arrows, Backspace, Delete, Escape, and Tab
