---
'@platejs/cli': patch
---

- Narrow `plate generate` to emit exact `Value`, `Document`, named-root value types, and static `schema` handles without unreachable `Editor` / `Mutations` types or hardcoded `platejs/react` imports.
- Fix JSON property type printing across `Readonly` / utility aliases, `node_modules` declarations, `set`-of-`json` properties (`authored`), and application `schema.properties` handles while rejecting host/callable/deep types.
- Derive narrowed per-element text interfaces from `textAllowedByParentType` (for `contentMarks: false` blocks), emit `prefix` + `remainder` child tuples with fixed slot properties, and evaluate conditional targets with same-key union merging.
- Resolve ESM package entries via `mainFields: ['module', 'main']` without app-specific stubs, harden artifact locking and atomic backup swap/rollback, and trim `plate migrate new` to three files (`from.ts`, `to.ts`, `migration.ts`).
