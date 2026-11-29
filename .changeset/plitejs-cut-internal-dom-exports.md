---
'plitejs': patch
---

Remove 22 internal DOM marker, Android text-diff, hotkey compiler, and engine-detection helpers from public `plitejs/dom`, and fix `DOMEditor.hasEditableTarget` for interactive controls inside read-only and writable editors.

**Migration:** Inspect `data-editor-*` DOM attributes directly when checking rendered DOM elements (or use `NodeApi`, `ElementApi`, and `TextApi` from `plitejs` when checking model nodes), use `isHotkey` from `plitejs/dom` instead of `createCompiledHotkeyMatcher`, and check `event.detail === 3` instead of `TRIPLE_CLICK`.
