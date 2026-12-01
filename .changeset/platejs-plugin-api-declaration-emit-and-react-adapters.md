---
'platejs': patch
---

- Export `Editor` as an interface on `platejs` and `platejs/react` and inline internal return aliases on `toReactPlugin` and `.extend()` so consumer `.d.ts` files emit without `TS2883` errors
- Preserve base plugin `dependencies` in `toReactPlugin` (replacing same-family entries with React descriptors and appending new dependencies), freeze returned descriptors, and throw when passing adapter options to a configured base plugin
- Keep `TransferPlugin` required in React `createEditor` (only `HistoryPlugin` and `AffinityPlugin` are optional on React)
- Remove `applyDeepToNodes`, `ApplyDeepToNodesOptions`, `defaultsDeepToNodes`, `mergeDeepToNodes`, and `PluginName` from `platejs`
