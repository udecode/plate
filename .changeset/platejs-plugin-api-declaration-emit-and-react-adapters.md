---
'platejs': patch
---

- Export `Editor` as an interface on `platejs` and `platejs/react` and inline internal return aliases on `toReactPlugin` and `.extend()` so consumer `.d.ts` files emit without `TS2883` errors
- Preserve base plugin `dependencies` in `toReactPlugin` (replacing same-family entries with React descriptors and appending new dependencies), freeze returned descriptors, and throw when passing adapter options to a configured base plugin
- Bind plugin `read` and `update` context helpers (`api`, `read`, `update`, `viewStore`) to the active editor view, key `DOMPlugin` auto-scroll state by runtime owner, allow Plate `conflicts` descriptors when absent, infer `initialViewState` on React `.extend()` and factory `.map()`, widen `editor.read.schema.create(Plugin)` under application schema overrides/properties, and reject Plate plugins in `view.install(...)` and nested dynamic dependencies
- Keep `TransferPlugin` required in React `createEditor` (only `HistoryPlugin` and `AffinityPlugin` are optional on React)
- Remove `applyDeepToNodes`, `ApplyDeepToNodesOptions`, `defaultsDeepToNodes`, `mergeDeepToNodes`, and `PluginName` from `platejs`
