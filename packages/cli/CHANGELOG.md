# @platejs/cli

## 54.0.0-beta.29

### Patch Changes

- [`dd6eaff`](https://github.com/udecode/plate/commit/dd6eaff628e5636e21196fa66e08969104c89a7e) by [@zbeyens](https://github.com/zbeyens) – Resolve same-namespace `registryDependencies` transitively during `plate sync`.

## 54.0.0-beta.28

## 54.0.0-beta.27

## 54.0.0-beta.26

## 54.0.0-beta.25

## 54.0.0-beta.24

## 54.0.0-beta.23

### Patch Changes

- [`ebc3a56`](https://github.com/udecode/plate/commit/ebc3a56c9690eaeaaad9fdbb585a6d5bcc69869d) by [@zbeyens](https://github.com/zbeyens) –
  - Default `plate sync` style resolution to `ui-sdk-nova` when `components.json` omits `style`
  - Preserve `import { cn } from 'cn'` during `plate sync` so files installed with `npx shadcn@latest add` match without false-positive review conflicts

## 54.0.0-beta.22

## 54.0.0-beta.21

## 54.0.0-beta.20

### Patch Changes

- [`9ab5607`](https://github.com/udecode/plate/commit/9ab560723c5105609a0f971dfa850e4d805908f9) by [@zbeyens](https://github.com/zbeyens) – Add the `v53-to-v54` codemod (`plate codemod v53-to-v54`) to consolidate `@platejs/*` imports into `platejs/*`, rename v53 shell components, hooks, plugins, and literal element types, and clean up migrated `package.json` dependencies.

## 54.0.0-beta.19

## 54.0.0-beta.18

## 54.0.0-beta.17

## 54.0.0-beta.16

## 54.0.0-beta.15

## 54.0.0-beta.14

### Patch Changes

- [`7df6585`](https://github.com/udecode/plate/commit/7df6585a0c520d1a6a56d7bb566d9c8e88cc2b02) by [@zbeyens](https://github.com/zbeyens) – Fix CLI startup failing when `platejs` is not installed alongside `@platejs/cli` (such as under `npx`)

## 54.0.0-beta.13

### Patch Changes

- [`101ecde`](https://github.com/udecode/plate/commit/101ecded0e5fdfd712c6bc65820bd0a8c478f20b) by [@zbeyens](https://github.com/zbeyens) –

  - Add `plate sync` for three-way hash-tracked shadcn registry UI updates that preserve local customizations and write upstream review patches
  - Add `plate skills sync` for syncing SHA-256 verified `SkillBundleV1` skill bundles with Bearer token support via `--token-env`

- [`8bf4dd4`](https://github.com/udecode/plate/commit/8bf4dd41cae0843cf08430f5f27194bdfaf6831b) by [@zbeyens](https://github.com/zbeyens) – Forward `plate verify [args...]` verbatim to a local `plate-verify` executable in `node_modules/.bin` or `PATH`.

## 54.0.0-beta.12

## 54.0.0-beta.11

### Patch Changes

- [`49d5e7a`](https://github.com/udecode/plate/commit/49d5e7a04bdde3d777d3c55a77818f3d11185877) by [@zbeyens](https://github.com/zbeyens) – Map `plitejs/sync/postgres` imports to `platejs/sync/postgres` in `plate codemod plite-to-plate`

## 54.0.0-beta.10

### Patch Changes

- [`c006703`](https://github.com/udecode/plate/commit/c006703caf41807bc7e3e95bb3846430aa3b9c3b) by [@zbeyens](https://github.com/zbeyens) – Report removed `plitejs/dom` helpers in `plate codemod` diagnostics.

## 54.0.0-beta.9

### Patch Changes

- [`84e1614`](https://github.com/udecode/plate/commit/84e1614bea549878eed2e23198d7a607f3fa1c35) by [@zbeyens](https://github.com/zbeyens) –

  - Narrow `plate generate` to emit exact `Value`, `Document`, named-root value types, and static `schema` handles without unreachable `Editor` / `Mutations` types or hardcoded `platejs/react` imports.
  - Fix JSON property type printing across `Readonly` / utility aliases, `node_modules` declarations, `set`-of-`json` properties (`authored`), and application `schema.properties` handles while rejecting host/callable/deep types.
  - Derive narrowed per-element text interfaces from `textAllowedByParentType` (for `contentMarks: false` blocks), emit `prefix` + `remainder` child tuples with fixed slot properties, and evaluate conditional targets with same-key union merging.
  - Resolve ESM package entries via `mainFields: ['module', 'main']` without app-specific stubs, harden artifact locking and atomic backup swap/rollback, and trim `plate migrate new` to three files (`from.ts`, `to.ts`, `migration.ts`).

- [`8ae1716`](https://github.com/udecode/plate/commit/8ae171652e3b9ec1010433cebf88b2fd8316bdc5) by [@zbeyens](https://github.com/zbeyens) –

  - Import `isNominalPluginDescriptor` from `platejs/compiler` when bundling editor entries in `plate generate`

- [`8bcb16c`](https://github.com/udecode/plate/commit/8bcb16ca53c2036fd9e01c29d99e98be9b229998) by [@zbeyens](https://github.com/zbeyens) –

  - Add `--export <name>` to `plate migrate run` (default `EditorMigrations`) while keeping static single-export bundling.
  - Allow mixed raw and persisted envelope files in one `plate migrate run --from <version>` run, matching `migrateDocument` raw-fallback behavior.
  - Include `legacy` and `mapRanges` guidance in the `plate migrate new` migration template.

- [`f41097b`](https://github.com/udecode/plate/commit/f41097b7f404d24d38217538c7eabda7d3c7760a) by [@zbeyens](https://github.com/zbeyens) – Update `plate codemod plite-to-plate` diagnostics for removed `plitejs/history` internal type re-exports (`CarriedRun`, `HistoryBatchJSON`, `HistoryControlTx`, `SerializedEditorSelection`)

- [`bf9b87c`](https://github.com/udecode/plate/commit/bf9b87c35fc8b27c05ba7903d5d0413ea0cd76db) by [@zbeyens](https://github.com/zbeyens) – Update `plate codemod plite-to-plate` diagnostics for renamed `plitejs/react` `usePath` and removed `useElementPath`, `useOptionalElement`, `useContentRoot`, and renderer capability exports

- [`29bcbd6`](https://github.com/udecode/plate/commit/29bcbd62fd52eae12183b302bcb3ebdecc40df9c) by [@zbeyens](https://github.com/zbeyens) – Update the `plite-to-plate` codemod to handle `definePluginCompartment` alongside legacy `definePluginSlot`.

- [`3c2d532`](https://github.com/udecode/plate/commit/3c2d53236875b8f418d62e38a29889fe6c4748ee) by [@zbeyens](https://github.com/zbeyens) – Drop removed Yjs codemod mappings and keep `plitejs/sync` `sync` and `SyncPlugin` imports on `plitejs/sync` with a manual diagnostic in `plate codemod plite-to-plate`

- [`4d4154c`](https://github.com/udecode/plate/commit/4d4154ce856834c94fba1788c66f634bde5286e8) by [@zbeyens](https://github.com/zbeyens) – Update the `plite-to-plate` codemod classification for the native-DOM pagination surface (`PaginationSurface`, `PaginationSurfaceProps`, `useTableRowPageBreak`) and remove retired `PagedEditorContent` and Pretext pagination symbols.

## 54.0.0-beta.8

### Minor Changes

- [`4bf170b`](https://github.com/udecode/plate/commit/4bf170b7eadbbeae6e1555f694a61c300405dd93) by [@zbeyens](https://github.com/zbeyens) – Update `plate codemod plite-to-plate` for unified Plite and Plate naming: remove obsolete `EditorStateSelectorOptions` and `useEditorEditableElement` rules, diagnose removed `useOptionalEditorReadOnly` and multi-root `useEditorContext` differences, support legacy `PagedEditablePage*` type renames, and resolve aliased `*EditorContent*` bindings for `root` lifting, render props, spread props, `<EditorRoot readOnly>` override conflicts, and 3-arg `useEditorSelector` / `useStateFieldValue` `deferred` checks.

### Patch Changes

- [`d5f3a59`](https://github.com/udecode/plate/commit/d5f3a595540cb5ecc7b4558f25d7ce9042e4e666) by [@zbeyens](https://github.com/zbeyens) – Allow `--from 0` in `plate migrate run` to match `migrateDocument` source version `0`.

## 54.0.0-beta.7

### Patch Changes

- [`2c357bb`](https://github.com/udecode/plate/commit/2c357bbbafab6651fab715ff983f3df17cda9cd1) by [@zbeyens](https://github.com/zbeyens) – Add `plate codemod plite-to-plate` to automate migrating Plite projects to Plate (rewriting imports, JSX components, `DOMEditor` calls, plugin options, and `package.json`, with structured diagnostics and `TODO` comments for manual steps), and mark `platejs` as an optional peer dependency

## 54.0.0-beta.6

## 54.0.0-beta.5

## 54.0.0-beta.4

## 54.0.0-beta.3

## 54.0.0-beta.2
