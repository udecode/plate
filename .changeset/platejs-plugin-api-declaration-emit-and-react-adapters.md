---
'platejs': patch
---

- Export `Editor` as an interface on `platejs` and `platejs/react` so consumer `.d.ts` files emit cleanly without `TS2883` errors
- Bind plugin `read` and `update` context helpers (`api`, `read`, `update`, `viewStore`) to the active editor view, key `DOMPlugin` auto-scroll state by runtime owner, allow Plate `conflicts` descriptors when absent, widen `editor.read.schema.create(Plugin)` under application schema overrides/properties, and reject Plate plugins in `view.install(...)` and nested dynamic dependencies
- Keep `TransferPlugin` required in React `createEditor` (only `HistoryPlugin` and `AffinityPlugin` are optional on React)
- Remove `applyDeepToNodes`, `ApplyDeepToNodesOptions`, `defaultsDeepToNodes`, `mergeDeepToNodes`, and `PluginName` from `platejs`
