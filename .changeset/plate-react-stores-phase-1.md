---
'platejs': patch
---

- Remove the legacy `scope` string option from `useElementSelector` and throw when called outside a matching `ElementProvider` (pass a plugin descriptor as the first argument to scope to an ancestor element).
- Add explicit `editor`, field-key, and `{ equalityFn }` support to `useViewStore`, matching `usePluginStore`, and stop explicit-editor `usePluginStore` and `useViewStore` calls from subscribing to editor context changes.
- Remove `zustand` from `platejs` runtime dependencies.
