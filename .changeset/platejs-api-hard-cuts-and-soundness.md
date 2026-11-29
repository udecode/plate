---
'platejs': patch
---

- Remove `ElementStatePlugin`, `ElementStateApi`, `ElementStateDefinition`, `PLUGINS.elementState`, `AffinityPluginUpdate`, `AffinityEdgeNodes`, `editor.update.affinity.setSelection`, `DomPluginState['clipboardFormatKey']`, `DebugPluginState['isProduction']`, stale v1 `DebugErrorType` tags, `AnyObject`, `createHotkey`, and six unused root helper/type exports (`isPluginNodeClass`, `isPluginElementClass`, `WithRequiredName`, `PluginOwnUpdate`, `InferPluginReadGroups`, `InferPluginUpdateGroups`)
- Move `isNominalPluginDescriptor` from `platejs` and `platejs/react` to `platejs/compiler`
- Remove `process.env.NODE_ENV` checks from `DebugPlugin`, defaulting `logLevel` to `'error'` (dropping `api.debug.warn`, `info`, and `log` calls in development unless `logLevel` is raised) and `throwErrors` to `true` across all runtimes
- Refuse disabling required core plugins (`debug`, `html`, `override`, `inputRules`) at `createEditor` time, and subtract statically disabled optional core plugins (`HistoryPlugin`, `AffinityPlugin`, `TransferPlugin`, `DOMPlugin`) from concrete editor types respecting last-wins plugin tuple order; erased `(editor: Editor)` helpers expecting `history` now reject history-disabled concrete editors, while `renderStaticHtml` accepts any `EditorReference`
- Project default element updates method-by-method under application schema policies (`remove` and `set` stay available across policies, `insert` and `upsert` stay available under `root`-only schemas, and `toggle` stays omitted)
- Tighten widened `tx.plugin(string)` to return `unknown`, restore `boolean` return types on `editor.update.nodes.unwrap` and `wrap`, specialize React plugin portal APIs, and narrow `.configure({ enabled: true })`
- Reject unknown fields and array inputs with a `TypeError` in `definePlugin`, `.extend()`, `.configure()`, and `toReactPlugin()`, and refresh derived toggle eligibility across live Plite schema swaps
