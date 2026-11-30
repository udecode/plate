---
'plitejs': patch
---

- Isolate speculative `assignFreshNodeKey` and `setNodeKey` writes inside the active overlay and keep overlay-backed snapshot indexes out of the global cache
- Fix read-value isolation for frozen containers holding mutable built-ins, array expando properties, and `Date`/`Map`/`Set`/`SharedArrayBuffer` values nested past depth 16
- Enforce `contentMarks: false` in string-key `editor.read.schema.getProperty` reads and reject voids and mixed block/inline siblings in `canPlaceAtPath` on undeclared parents
- Bound reserved element ID minting retries and throw when a generator produces `undefined` or exhausts fresh IDs instead of returning an empty string or falling back to `fill.*`
- Omit `structure` from `SchemaTextBlockOptions`, reject forbidden keys (including explicit `undefined` and union branches) on `schema.element.textBlock`, make `schema.content` namespace-only, preserve schema descendant lookup on `ReadValue<V>`, and add optional per-root typing to `EditorDocumentValue<V, TRoots>`
