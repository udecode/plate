---
'platejs': patch
---

Preserve `.configure()` overrides (`component`, `initialState`, `initialViewState`, `renderStatic`, and plugin options) across `definePlugin` and `withReactExtensions` when an unconfigured handle appears later in the same editor's `plugins` list.
