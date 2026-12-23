---
'platejs': patch
---

- Fix `CaretSlot` hook calls under React Compiler so floating toolbars and AI menus follow nested editor roots in production builds.
- Recognize production `Minified React error #321` in `isReactHookContextError` so `renderStaticHtml` falls back cleanly for React-Compiled components.
- Route printable `keydown` events when a block `NodeSelection` is active with an empty DOM selection.
- Pass `toDOMPoint` and `getSelectionForEditable` into `DndKit` pointer handlers so code-block pointer-down caret snapping stays active alongside drag-and-drop.
