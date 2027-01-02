# @platejs/cli

## 54.0.0

### Minor Changes

- [`4bf170b7eadbbeae6e1555f694a61c300405dd93`](https://github.com/udecode/plate/commit/4bf170b7eadbbeae6e1555f694a61c300405dd93) – Update `plate codemod plite-to-plate` for unified Plite and Plate naming: remove obsolete `EditorStateSelectorOptions` and `useEditorEditableElement` rules, diagnose removed `useOptionalEditorReadOnly` and multi-root `useEditorContext` differences, support legacy `PagedEditablePage*` type renames, and resolve aliased `*EditorContent*` bindings for `root` lifting, render props, spread props, `<EditorRoot readOnly>` override conflicts, and 3-arg `useEditorSelector` / `useStateFieldValue` `deferred` checks.

### Patch Changes

- [`2c357bbbafab6651fab715ff983f3df17cda9cd1`](https://github.com/udecode/plate/commit/2c357bbbafab6651fab715ff983f3df17cda9cd1) – Add `plate codemod plite-to-plate` to automate migrating Plite projects to Plate (rewriting imports, JSX components, `DOMEditor` calls, plugin options, and `package.json`, with structured diagnostics and `TODO` comments for manual steps), and mark `platejs` as an optional peer dependency

- [`388a1b86cbf4d177e465ad3246ecdde8e5f16f56`](https://github.com/udecode/plate/commit/388a1b86cbf4d177e465ad3246ecdde8e5f16f56) – Update v53-to-v54 codemod targets for board and ink imports to `platejs/board`, `platejs/board/react`, and `platejs/ink`, rewrite `platejs/labs/board` and `platejs/labs/ink` paths in imports, re-exports, `import()`, and `require()`, and report the ink exports that moved or were removed.

- [`37b53be1ee3153427b8b0822638e3951db4133db`](https://github.com/udecode/plate/commit/37b53be1ee3153427b8b0822638e3951db4133db) – Add `--json` output mode to `plate codemod` emitting one machine-readable JSON summary (including `CodemodDiagnostic` entries and `package.json` changes) to stdout while implying non-interactive mode, routing install output to stderr, and rejecting `--print`.

- [`b416826badf22bab7f00d69fa073f38ecd210c18`](https://github.com/udecode/plate/commit/b416826badf22bab7f00d69fa073f38ecd210c18) – Update v53-to-v54 codemod to map `@platejs/test-utils` to `platejs/test` and preserve `@platejs/playwright`

- [`cbecdf85dd2ecac1936e7f47d20a1ce43f116691`](https://github.com/udecode/plate/commit/cbecdf85dd2ecac1936e7f47d20a1ce43f116691) – Fix `v53-to-v54` codemod split `import type` and value import merging, isolate per-file syntax errors in CLI runs, and add diagnostics for `editor.api.*`, `editor.getOption`/`setOption`/`getOptions`, `usePluginOption`/`useEditorPlugin`, and stale Slate `package.json` overrides.

- [`baeea7c5c567e238cc3a046fc4d32a062db3acd6`](https://github.com/udecode/plate/commit/baeea7c5c567e238cc3a046fc4d32a062db3acd6) – Fix the `v53-to-v54` codemod messages for `getTableGridAbove` and `TableProvider`, which named functions that `platejs` does not export

- [`e9145db165c4b7e6c0cc8fd3f20ccd883db0236b`](https://github.com/udecode/plate/commit/e9145db165c4b7e6c0cc8fd3f20ccd883db0236b) – Fix `v53-to-v54` codemod peer-version bumps for `@platejs/playwright`, remove false `jsx` namespace warnings on `@platejs/test-utils`, suppress duplicate manual-package diagnostics on removed test-utils exports, and diagnose `@platejs/playwright` default imports and subpath re-exports.

- [`6488f3ec1f51cfba0f30cd5c9d08d74f11784692`](https://github.com/udecode/plate/commit/6488f3ec1f51cfba0f30cd5c9d08d74f11784692) – Fix `v53-to-v54` codemod rewrites and diagnostics surfaced by real v53 apps: rename re-exported local identifiers (`export { FindReplacePlugin }`), map `platejs/static#serializeHtml` to `renderStaticHtml` and `createStaticEditor` to `createEditor`, map `deserializeMd` to `markdownDeserialize`, stop rewriting `toPlatePlugin` to `nodeView` or non-Plate `.withComponent()` calls, strip `useEditor<T>()` type arguments, and flag `useEditorSelector(fn, [])`, `editor.getType()`, and missing removed v53 exports.

- [`9179ca6a654e162342c409486fff9e8f830638e2`](https://github.com/udecode/plate/commit/9179ca6a654e162342c409486fff9e8f830638e2) – Refine `v53-to-v54` `<Plate>` child classification for control containers, HTML/conditional controls, and custom `*Editor` surfaces; add deterministic rewrites for `exportToDocx`, `serializeMd`, `deserializeMd`, `TRange` (preserving DOM global `Range` via `Range as TRange`), `jsx` from `@platejs/test-utils`, `isDefined`, and `CreatePlateEditorOptions`; emit `v53-plugin-builder-shape`, `platejs-version-unbumped` (persisting across reruns and auto-bumping once residual legacy imports are gone), `.overrideEditor`, and editor property/history diagnostics (`editor-children-removed`, `editor-selection-removed`, `editor-history-removed`, scoped to Plate files and `*editor` receivers); and emit manual diagnostics for removed v53 exports (`KEYS`, `NodeApi`/`ElementApi`/`TextApi`/`PathApi`/`RangeApi`, `withHOC`, `TPlateEditor`, `H1Plugin`-`H6Plugin`, `CodeLinePlugin`, and `TableCellHeaderPlugin`).

- [`84e1614bea549878eed2e23198d7a607f3fa1c35`](https://github.com/udecode/plate/commit/84e1614bea549878eed2e23198d7a607f3fa1c35) –

  - Narrow `plate generate` to emit exact `Value`, `Document`, named-root value types, and static `schema` handles without unreachable `Editor` / `Mutations` types or hardcoded `platejs/react` imports.
  - Fix JSON property type printing across `Readonly` / utility aliases, `node_modules` declarations, `set`-of-`json` properties (`authored`), and application `schema.properties` handles while rejecting host/callable/deep types.
  - Derive narrowed per-element text interfaces from `textAllowedByParentType` (for `contentMarks: false` blocks), emit `prefix` + `remainder` child tuples with fixed slot properties, and evaluate conditional targets with same-key union merging.
  - Resolve ESM package entries via `mainFields: ['module', 'main']` without app-specific stubs, harden artifact locking and atomic backup swap/rollback, and trim `plate migrate new` to three files (`from.ts`, `to.ts`, `migration.ts`).

- [`7ebb416687543ec41a2468d930c65cfb401d735b`](https://github.com/udecode/plate/commit/7ebb416687543ec41a2468d930c65cfb401d735b) – Add the optional `@platejs/cli/compiler` entrypoint to compile editor schemas and compare schema contracts.

- [`8ae171652e3b9ec1010433cebf88b2fd8316bdc5`](https://github.com/udecode/plate/commit/8ae171652e3b9ec1010433cebf88b2fd8316bdc5) –

  - Import `isNominalPluginDescriptor` from `platejs/compiler` when bundling editor entries in `plate generate`

- [`b6185f242b1d0c39e1c3126f8e3ffee391ad4cad`](https://github.com/udecode/plate/commit/b6185f242b1d0c39e1c3126f8e3ffee391ad4cad) –

  - Type generated `Document['roots']` with declared named-root and element `contentRoots` grammars and require consecutive named schema versions (`from.version + 1`) in `plate migrate new`.

- [`3ce314e9d3b2183a215e0b6d7bdf6d1f1b0065ef`](https://github.com/udecode/plate/commit/3ce314e9d3b2183a215e0b6d7bdf6d1f1b0065ef) – Stop emitting `export const fingerprint` in `from.ts` generated by `plate migrate new`, since `defineDocumentMigrations` no longer takes `sourceFingerprints`.

- [`191c444cbddb8f8cda1f0a0f977e6554f02f415e`](https://github.com/udecode/plate/commit/191c444cbddb8f8cda1f0a0f977e6554f02f415e) – Externalize prebuilt `platejs` and `plitejs` ESM entrypoints during `plate generate` and `plate migrate run` instead of rebundling them

- [`0c44b2306f5c59202a6392a7a7b2505463a8d926`](https://github.com/udecode/plate/commit/0c44b2306f5c59202a6392a7a7b2505463a8d926) – Speed up `plate generate` by lazily loading other subcommands and evaluating editor modules directly under Bun.

- [`fb0463fe9c60718e894ec73a175a76135b578307`](https://github.com/udecode/plate/commit/fb0463fe9c60718e894ec73a175a76135b578307) – Use request filesystem layers instead of callback FS RPC in `plate generate` to prevent TypeScript IPC stalls

- [`5ed15cda257f0d58b333a3b2ab46fcd814775622`](https://github.com/udecode/plate/commit/5ed15cda257f0d58b333a3b2ab46fcd814775622) – Fix `v53-to-v54` codemod manual guidance to reference `@plate/inline-combobox` and `@plate/slash` instead of nonexistent registry items.

- [`16372a7b5ee5f54edfa8c3b0a4c03303af29e247`](https://github.com/udecode/plate/commit/16372a7b5ee5f54edfa8c3b0a4c03303af29e247) – Fix `plate generate` preserving exact generated element unions under `unknown: 'preserve'` schemas and recognizing `unknown` on exported application schemas.

- [`7df6585a0c520d1a6a56d7bb566d9c8e88cc2b02`](https://github.com/udecode/plate/commit/7df6585a0c520d1a6a56d7bb566d9c8e88cc2b02) – Fix CLI startup failing when `platejs` is not installed alongside `@platejs/cli` (such as under `npx`)

- [`8bcb16ca53c2036fd9e01c29d99e98be9b229998`](https://github.com/udecode/plate/commit/8bcb16ca53c2036fd9e01c29d99e98be9b229998) –

  - Add `--export <name>` to `plate migrate run` (default `EditorMigrations`) while keeping static single-export bundling.
  - Allow mixed raw and persisted envelope files in one `plate migrate run --from <version>` run, matching `migrateDocument` raw-fallback behavior.
  - Include `legacy` and `mapRanges` guidance in the `plate migrate new` migration template.

- [`d5f3a595540cb5ecc7b4558f25d7ce9042e4e666`](https://github.com/udecode/plate/commit/d5f3a595540cb5ecc7b4558f25d7ce9042e4e666) – Allow `--from 0` in `plate migrate run` to match `migrateDocument` source version `0`.

- [`3e9f5f0906fa343cd4492ef449b65b5395e97275`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) – Print a warning in `plate migrate run` for text that a migration had to repair

- [`6dc14fa70c119908bfe6be737ca023ec1082240c`](https://github.com/udecode/plate/commit/6dc14fa70c119908bfe6be737ca023ec1082240c) – Update `plate generate` type materialization and v53-to-v54 codemod rewrites for native `platejs` kernel APIs and `platejs/sync/e2ee`

- [`c006703caf41807bc7e3e95bb3846430aa3b9c3b`](https://github.com/udecode/plate/commit/c006703caf41807bc7e3e95bb3846430aa3b9c3b) – Report removed `plitejs/dom` helpers in `plate codemod` diagnostics.

- [`2da4ae295deec281ac5300c9414f725676a17c4d`](https://github.com/udecode/plate/commit/2da4ae295deec281ac5300c9414f725676a17c4d) – Report manual migration diagnostics in `plate codemod plite-to-plate` for `plitejs/react` `EditorDOMSpec` imports and `<EditorContent domSpec>` props, directing callers to Plate plugin `domSpec` contracts.

- [`f41097b7f404d24d38217538c7eabda7d3c7760a`](https://github.com/udecode/plate/commit/f41097b7f404d24d38217538c7eabda7d3c7760a) – Update `plate codemod plite-to-plate` diagnostics for removed `plitejs/history` internal type re-exports (`CarriedRun`, `HistoryBatchJSON`, `HistoryControlTx`, `SerializedEditorSelection`)

- [`30618054d90858dfb68af390a1e0aef6870d5301`](https://github.com/udecode/plate/commit/30618054d90858dfb68af390a1e0aef6870d5301) – Report manual migration diagnostics in `plate codemod plite-to-plate` for `plitejs/pagination/react` `PliteUsePageBoxOptions` imports, directing callers to `UsePageBoxOptions` in `platejs/pagination/react`.

- [`bf9b87c35fc8b27c05ba7903d5d0413ea0cd76db`](https://github.com/udecode/plate/commit/bf9b87c35fc8b27c05ba7903d5d0413ea0cd76db) – Update `plate codemod plite-to-plate` diagnostics for renamed `plitejs/react` `usePath` and removed `useElementPath`, `useOptionalElement`, `useContentRoot`, and renderer capability exports

- [`29bcbd62fd52eae12183b302bcb3ebdecc40df9c`](https://github.com/udecode/plate/commit/29bcbd62fd52eae12183b302bcb3ebdecc40df9c) – Update the `plite-to-plate` codemod to handle `definePluginCompartment` alongside legacy `definePluginSlot`.

- [`cbf9d74d96de226004a1f16694c39748092d2e76`](https://github.com/udecode/plate/commit/cbf9d74d96de226004a1f16694c39748092d2e76) –

  - Remove the retired beta-only `plite-to-plate` codemod from `@platejs/cli`; use `plate codemod v53-to-v54` for Plate v53 upgrades.

- [`3c2d53236875b8f418d62e38a29889fe6c4748ee`](https://github.com/udecode/plate/commit/3c2d53236875b8f418d62e38a29889fe6c4748ee) – Drop removed Yjs codemod mappings and keep `plitejs/sync` `sync` and `SyncPlugin` imports on `plitejs/sync` with a manual diagnostic in `plate codemod plite-to-plate`

- [`c1aed33cb182a226d4ddecd31e09881bb207f78d`](https://github.com/udecode/plate/commit/c1aed33cb182a226d4ddecd31e09881bb207f78d) – Report a migration diagnostic in `plate codemod plite-to-plate` for removed `VirtualizedEditable` and `VirtualizedEditorContent` imports, directing callers to `<EditorContent virtualized />`.

- [`d034e8032c95dcd2108bd8da68c1f0134057a6c3`](https://github.com/udecode/plate/commit/d034e8032c95dcd2108bd8da68c1f0134057a6c3) – Speed up `plate generate` by scoping its TypeScript project root files to ambient declarations and the target editor entry.

- [`cbdeeb7b7de22f2a069ed86fcf9b8e2d892ddb71`](https://github.com/udecode/plate/commit/cbdeeb7b7de22f2a069ed86fcf9b8e2d892ddb71) –

  - Update `plitejs/dom` migration diagnostics for `writeDOMSelection` removal and the editable-scoped DOM selection helpers.

- [`ad545af183e101a69edd6a3b87d3b76551dd0b81`](https://github.com/udecode/plate/commit/ad545af183e101a69edd6a3b87d3b76551dd0b81) – Skip TypeScript type materialization when an editor has no JSON properties to materialize and before `plate migrate new` finishes schema diff and version validation

- [`101ecded0e5fdfd712c6bc65820bd0a8c478f20b`](https://github.com/udecode/plate/commit/101ecded0e5fdfd712c6bc65820bd0a8c478f20b) –

  - Add `plate sync` for three-way hash-tracked shadcn registry UI updates that preserve local customizations and write upstream review patches
  - Add `plate skills sync` for syncing SHA-256 verified `SkillBundleV1` skill bundles with Bearer token support via `--token-env`

- [`a313dac630b776dc2c1afbf12339b3cd0d34f9c0`](https://github.com/udecode/plate/commit/a313dac630b776dc2c1afbf12339b3cd0d34f9c0) – Rewrite canonical `@/components/*`, `@/hooks/*`, and `@/lib/*` registry imports cleanly under custom `components.json` aliases in `plate sync`

- [`49d5e7a04bdde3d777d3c55a77818f3d11185877`](https://github.com/udecode/plate/commit/49d5e7a04bdde3d777d3c55a77818f3d11185877) – Map `plitejs/sync/postgres` imports to `platejs/sync/postgres` in `plate codemod plite-to-plate`

- [`8fa2c96046c367612d6a3ec8860caeeb74fd9ec1`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) – Remove support for a `plate sync` state file that has no `items` map

- [`dd6eaff628e5636e21196fa66e08969104c89a7e`](https://github.com/udecode/plate/commit/dd6eaff628e5636e21196fa66e08969104c89a7e) – Resolve same-namespace `registryDependencies` transitively during `plate sync`.

- [`8b0c8a9cbe1695e12e7faaa65db06dd9b78e4659`](https://github.com/udecode/plate/commit/8b0c8a9cbe1695e12e7faaa65db06dd9b78e4659) – Match untouched files whose leading license or header comments were stripped by `shadcn add` during `plate sync`, preventing false review conflicts and seeding clean sync state.

- [`5265d5b198e6e2ccfe20ee30bb9fb49d74de7cfb`](https://github.com/udecode/plate/commit/5265d5b198e6e2ccfe20ee30bb9fb49d74de7cfb) – Auto-merge disjoint local and upstream edits in `plate sync` and add `--json` output to `plate sync` and `plate skills sync`

- [`ebc3a56c9690eaeaaad9fdbb585a6d5bcc69869d`](https://github.com/udecode/plate/commit/ebc3a56c9690eaeaaad9fdbb585a6d5bcc69869d) –

  - Default `plate sync` style resolution to `ui-sdk-nova` when `components.json` omits `style`
  - Preserve `import { cn } from 'cn'` during `plate sync` so files installed with `npx shadcn@latest add` match without false-positive review conflicts

- [`b406bc2f649dde9242469a01f4fc7423c732de53`](https://github.com/udecode/plate/commit/b406bc2f649dde9242469a01f4fc7423c732de53) – Upgrade `typescript` dependency to `7.1.2` and use stable `typescript/async` and `typescript/ast` compiler APIs

- [`2ffb91fadf393a2597acf2584c57e65260855bd9`](https://github.com/udecode/plate/commit/2ffb91fadf393a2597acf2584c57e65260855bd9) – Diagnose removed v53 `Value`, `BasicBlocksPlugin`, `BasicMarksPlugin`, `BaseBasicBlocksPlugin`, and `BaseBasicMarksPlugin` imports during `plate codemod v53-to-v54`

- [`9ab560723c5105609a0f971dfa850e4d805908f9`](https://github.com/udecode/plate/commit/9ab560723c5105609a0f971dfa850e4d805908f9) – Add the `v53-to-v54` codemod (`plate codemod v53-to-v54`) to consolidate `@platejs/*` imports into `platejs/*`, rename v53 shell components, hooks, plugins, and literal element types, and clean up migrated `package.json` dependencies.

- [`7cf5e5a49453f200469c39d73054a1fd70fbaf78`](https://github.com/udecode/plate/commit/7cf5e5a49453f200469c39d73054a1fd70fbaf78) – Update `plate verify` help text to reflect 37 available security checks across 4 packs and 6 suites

- [`82cc77919af756c98150b8d6fd572593f6dee14e`](https://github.com/udecode/plate/commit/82cc77919af756c98150b8d6fd572593f6dee14e) – Bootstrap, Ed25519-verify, and cache the signed `plate-verify` release bundle in `plate verify` when `PLATE_VERIFY_KEY` is set, and expose `@platejs/cli`'s bundled `esbuild` via `NODE_PATH` for TypeScript entrypoints.

- [`8bf4033caa6f3a895ccbde1cb9bf2e91e3bf0107`](https://github.com/udecode/plate/commit/8bf4033caa6f3a895ccbde1cb9bf2e91e3bf0107) – Print usage, suites, and setup steps for `plate verify --help` and `plate help verify` without failing when `plate-verify` is absent, diagnose legacy `@udecode/plate-*` packages and imports in `v53-to-v54`, remove the unconditional `plate generate` codemod nudge, and reframe CLI copy around runtime-first workflows

- [`a5fe4245980583b25f93be1578721a42a1869199`](https://github.com/udecode/plate/commit/a5fe4245980583b25f93be1578721a42a1869199) – Fall back to the locally cached Ed25519-verified `plate-verify` release bundle when `GET /verify/releases/latest?format=manifest` hits a transient 5xx or network outage (still failing closed on `401`/`403` revocation).

- [`8bf4dd41cae0843cf08430f5f27194bdfaf6831b`](https://github.com/udecode/plate/commit/8bf4dd41cae0843cf08430f5f27194bdfaf6831b) – Forward `plate verify [args...]` verbatim to a local `plate-verify` executable in `node_modules/.bin` or `PATH`.

- [`3c2c801ea89fbb69066cb47223dacdeeb7b9f412`](https://github.com/udecode/plate/commit/3c2c801ea89fbb69066cb47223dacdeeb7b9f412) – Point the removed `withHOC` diagnostic to `slotView('wrapRoot', Component)`

- [`9d50952b886fa1178349c4f3564af4c9150302d2`](https://github.com/udecode/plate/commit/9d50952b886fa1178349c4f3564af4c9150302d2) – Upgrade runtime dependencies (`zod` to `4.6.7` and `esbuild` to `0.28.2`)

- [`4d4154ce856834c94fba1788c66f634bde5286e8`](https://github.com/udecode/plate/commit/4d4154ce856834c94fba1788c66f634bde5286e8) – Update the `plite-to-plate` codemod classification for the native-DOM pagination surface (`PaginationSurface`, `PaginationSurfaceProps`, `useTableRowPageBreak`) and remove retired `PagedEditorContent` and Pretext pagination symbols.

- [`3b73e7a2373aa8f3b82be4b2feaad11618b115bb`](https://github.com/udecode/plate/commit/3b73e7a2373aa8f3b82be4b2feaad11618b115bb) –
  - Update v53-to-v54 migration codemod and generator targets to emit curated `platejs` and `platejs/labs/*` subpaths

## 54.0.0-beta.221

## 54.0.0-beta.220

## 54.0.0-beta.219

## 54.0.0-beta.218

## 54.0.0-beta.217

## 54.0.0-beta.216

### Patch Changes

- [`8fa2c96`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) by [@zbeyens](https://github.com/zbeyens) – Remove support for a `plate sync` state file that has no `items` map

## 54.0.0-beta.215

### Patch Changes

- [`2ffb91f`](https://github.com/udecode/plate/commit/2ffb91fadf393a2597acf2584c57e65260855bd9) by [@zbeyens](https://github.com/zbeyens) – Diagnose removed v53 `Value`, `BasicBlocksPlugin`, `BasicMarksPlugin`, `BaseBasicBlocksPlugin`, and `BaseBasicMarksPlugin` imports during `plate codemod v53-to-v54`

## 54.0.0-beta.214

## 54.0.0-beta.213

## 54.0.0-beta.212

## 54.0.0-beta.211

## 54.0.0-beta.210

## 54.0.0-beta.209

### Patch Changes

- [`7ebb416`](https://github.com/udecode/plate/commit/7ebb416687543ec41a2468d930c65cfb401d735b) by [@zbeyens](https://github.com/zbeyens) – Add the optional `@platejs/cli/compiler` entrypoint to compile editor schemas and compare schema contracts.

## 54.0.0-beta.208

## 54.0.0-beta.207

## 54.0.0-beta.206

### Patch Changes

- [`388a1b8`](https://github.com/udecode/plate/commit/388a1b86cbf4d177e465ad3246ecdde8e5f16f56) by [@zbeyens](https://github.com/zbeyens) – Update v53-to-v54 codemod targets for board and ink imports to `platejs/board`, `platejs/board/react`, and `platejs/ink`, rewrite `platejs/labs/board` and `platejs/labs/ink` paths in imports, re-exports, `import()`, and `require()`, and report the ink exports that moved or were removed.

## 54.0.0-beta.205

### Patch Changes

- [`baeea7c`](https://github.com/udecode/plate/commit/baeea7c5c567e238cc3a046fc4d32a062db3acd6) by [@zbeyens](https://github.com/zbeyens) – Fix the `v53-to-v54` codemod messages for `getTableGridAbove` and `TableProvider`, which named functions that `platejs` does not export

## 54.0.0-beta.204

## 54.0.0-beta.203

## 54.0.0-beta.202

## 54.0.0-beta.201

## 54.0.0-beta.200

## 54.0.0-beta.199

## 54.0.0-beta.198

## 54.0.0-beta.197

## 54.0.0-beta.196

## 54.0.0-beta.195

### Patch Changes

- [`3e9f5f0`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) by [@zbeyens](https://github.com/zbeyens) – Print a warning in `plate migrate run` for text that a migration had to repair

- [`6dc14fa`](https://github.com/udecode/plate/commit/6dc14fa70c119908bfe6be737ca023ec1082240c) by [@zbeyens](https://github.com/zbeyens) – Update `plate generate` type materialization and v53-to-v54 codemod rewrites for native `platejs` kernel APIs and `platejs/sync/e2ee`

- [`3c2c801`](https://github.com/udecode/plate/commit/3c2c801ea89fbb69066cb47223dacdeeb7b9f412) by [@zbeyens](https://github.com/zbeyens) – Point the removed `withHOC` diagnostic to `slotView('wrapRoot', Component)`

## 54.0.0-beta.194

## 54.0.0-beta.193

## 54.0.0-beta.192

## 54.0.0-beta.191

## 54.0.0-beta.190

## 54.0.0-beta.189

## 54.0.0-beta.188

## 54.0.0-beta.187

## 54.0.0-beta.186

## 54.0.0-beta.185

## 54.0.0-beta.184

## 54.0.0-beta.183

## 54.0.0-beta.182

## 54.0.0-beta.181

### Patch Changes

- [`3b73e7a`](https://github.com/udecode/plate/commit/3b73e7a2373aa8f3b82be4b2feaad11618b115bb) by [@zbeyens](https://github.com/zbeyens) –
  - Update v53-to-v54 migration codemod and generator targets to emit curated `platejs` and `platejs/labs/*` subpaths

## 54.0.0-beta.180

## 54.0.0-beta.179

### Patch Changes

- [`e9145db`](https://github.com/udecode/plate/commit/e9145db165c4b7e6c0cc8fd3f20ccd883db0236b) by [@zbeyens](https://github.com/zbeyens) – Fix `v53-to-v54` codemod peer-version bumps for `@platejs/playwright`, remove false `jsx` namespace warnings on `@platejs/test-utils`, suppress duplicate manual-package diagnostics on removed test-utils exports, and diagnose `@platejs/playwright` default imports and subpath re-exports.

## 54.0.0-beta.178

### Patch Changes

- [`b416826`](https://github.com/udecode/plate/commit/b416826badf22bab7f00d69fa073f38ecd210c18) by [@zbeyens](https://github.com/zbeyens) – Update v53-to-v54 codemod to map `@platejs/test-utils` to `platejs/test` and preserve `@platejs/playwright`

## 54.0.0-beta.177

### Patch Changes

- [`6488f3e`](https://github.com/udecode/plate/commit/6488f3ec1f51cfba0f30cd5c9d08d74f11784692) by [@zbeyens](https://github.com/zbeyens) – Fix `v53-to-v54` codemod rewrites and diagnostics surfaced by real v53 apps: rename re-exported local identifiers (`export { FindReplacePlugin }`), map `platejs/static#serializeHtml` to `renderStaticHtml` and `createStaticEditor` to `createEditor`, map `deserializeMd` to `markdownDeserialize`, stop rewriting `toPlatePlugin` to `nodeView` or non-Plate `.withComponent()` calls, strip `useEditor<T>()` type arguments, and flag `useEditorSelector(fn, [])`, `editor.getType()`, and missing removed v53 exports.

## 54.0.0-beta.176

## 54.0.0-beta.175

### Patch Changes

- [`0c44b23`](https://github.com/udecode/plate/commit/0c44b2306f5c59202a6392a7a7b2505463a8d926) by [@zbeyens](https://github.com/zbeyens) – Speed up `plate generate` by lazily loading other subcommands and evaluating editor modules directly under Bun.

- [`a313dac`](https://github.com/udecode/plate/commit/a313dac630b776dc2c1afbf12339b3cd0d34f9c0) by [@zbeyens](https://github.com/zbeyens) – Rewrite canonical `@/components/*`, `@/hooks/*`, and `@/lib/*` registry imports cleanly under custom `components.json` aliases in `plate sync`

## 54.0.0-beta.174

## 54.0.0-beta.173

## 54.0.0-beta.172

## 54.0.0-beta.171

## 54.0.0-beta.170

### Patch Changes

- [`9179ca6`](https://github.com/udecode/plate/commit/9179ca6a654e162342c409486fff9e8f830638e2) by [@zbeyens](https://github.com/zbeyens) – Refine `v53-to-v54` `<Plate>` child classification for control containers, HTML/conditional controls, and custom `*Editor` surfaces; add deterministic rewrites for `exportToDocx`, `serializeMd`, `deserializeMd`, `TRange` (preserving DOM global `Range` via `Range as TRange`), `jsx` from `@platejs/test-utils`, `isDefined`, and `CreatePlateEditorOptions`; emit `v53-plugin-builder-shape`, `platejs-version-unbumped` (persisting across reruns and auto-bumping once residual legacy imports are gone), `.overrideEditor`, and editor property/history diagnostics (`editor-children-removed`, `editor-selection-removed`, `editor-history-removed`, scoped to Plate files and `*editor` receivers); and emit manual diagnostics for removed v53 exports (`KEYS`, `NodeApi`/`ElementApi`/`TextApi`/`PathApi`/`RangeApi`, `withHOC`, `TPlateEditor`, `H1Plugin`-`H6Plugin`, `CodeLinePlugin`, and `TableCellHeaderPlugin`).

## 54.0.0-beta.169

## 54.0.0-beta.168

## 54.0.0-beta.167

## 54.0.0-beta.166

## 54.0.0-beta.165

## 54.0.0-beta.164

## 54.0.0-beta.163

## 54.0.0-beta.162

## 54.0.0-beta.161

## 54.0.0-beta.160

## 54.0.0-beta.159

## 54.0.0-beta.158

## 54.0.0-beta.157

## 54.0.0-beta.156

### Patch Changes

- [`37b53be`](https://github.com/udecode/plate/commit/37b53be1ee3153427b8b0822638e3951db4133db) by [@zbeyens](https://github.com/zbeyens) – Add `--json` output mode to `plate codemod` emitting one machine-readable JSON summary (including `CodemodDiagnostic` entries and `package.json` changes) to stdout while implying non-interactive mode, routing install output to stderr, and rejecting `--print`.

- [`cbecdf8`](https://github.com/udecode/plate/commit/cbecdf85dd2ecac1936e7f47d20a1ce43f116691) by [@zbeyens](https://github.com/zbeyens) – Fix `v53-to-v54` codemod split `import type` and value import merging, isolate per-file syntax errors in CLI runs, and add diagnostics for `editor.api.*`, `editor.getOption`/`setOption`/`getOptions`, `usePluginOption`/`useEditorPlugin`, and stale Slate `package.json` overrides.

## 54.0.0-beta.155

## 54.0.0-beta.154

### Patch Changes

- [`cbf9d74`](https://github.com/udecode/plate/commit/cbf9d74d96de226004a1f16694c39748092d2e76) by [@zbeyens](https://github.com/zbeyens) –
  - Remove the retired beta-only `plite-to-plate` codemod from `@platejs/cli`; use `plate codemod v53-to-v54` for Plate v53 upgrades.

## 54.0.0-beta.153

## 54.0.0-beta.152

## 54.0.0-beta.151

## 54.0.0-beta.150

## 54.0.0-beta.149

## 54.0.0-beta.148

## 54.0.0-beta.147

## 54.0.0-beta.146

## 54.0.0-beta.145

## 54.0.0-beta.144

## 54.0.0-beta.143

## 54.0.0-beta.142

## 54.0.0-beta.141

## 54.0.0-beta.140

## 54.0.0-beta.139

## 54.0.0-beta.138

## 54.0.0-beta.137

## 54.0.0-beta.136

## 54.0.0-beta.135

## 54.0.0-beta.134

## 54.0.0-beta.133

## 54.0.0-beta.132

## 54.0.0-beta.131

## 54.0.0-beta.130

## 54.0.0-beta.129

### Patch Changes

- [`7cf5e5a`](https://github.com/udecode/plate/commit/7cf5e5a49453f200469c39d73054a1fd70fbaf78) by [@zbeyens](https://github.com/zbeyens) – Update `plate verify` help text to reflect 37 available security checks across 4 packs and 6 suites

## 54.0.0-beta.128

## 54.0.0-beta.127

## 54.0.0-beta.126

## 54.0.0-beta.125

## 54.0.0-beta.124

## 54.0.0-beta.123

### Patch Changes

- [`fb0463f`](https://github.com/udecode/plate/commit/fb0463fe9c60718e894ec73a175a76135b578307) by [@zbeyens](https://github.com/zbeyens) – Use request filesystem layers instead of callback FS RPC in `plate generate` to prevent TypeScript IPC stalls

## 54.0.0-beta.122

## 54.0.0-beta.121

## 54.0.0-beta.120

## 54.0.0-beta.119

## 54.0.0-beta.118

### Patch Changes

- [`9d50952`](https://github.com/udecode/plate/commit/9d50952b886fa1178349c4f3564af4c9150302d2) by [@zbeyens](https://github.com/zbeyens) – Upgrade runtime dependencies (`zod` to `4.6.7` and `esbuild` to `0.28.2`)

## 54.0.0-beta.117

## 54.0.0-beta.116

## 54.0.0-beta.115

## 54.0.0-beta.114

## 54.0.0-beta.113

## 54.0.0-beta.112

## 54.0.0-beta.111

## 54.0.0-beta.110

## 54.0.0-beta.109

## 54.0.0-beta.108

## 54.0.0-beta.107

### Patch Changes

- [`5265d5b`](https://github.com/udecode/plate/commit/5265d5b198e6e2ccfe20ee30bb9fb49d74de7cfb) by [@zbeyens](https://github.com/zbeyens) – Auto-merge disjoint local and upstream edits in `plate sync` and add `--json` output to `plate sync` and `plate skills sync`

- [`b406bc2`](https://github.com/udecode/plate/commit/b406bc2f649dde9242469a01f4fc7423c732de53) by [@zbeyens](https://github.com/zbeyens) – Upgrade `typescript` dependency to `7.1.2` and use stable `typescript/async` and `typescript/ast` compiler APIs

- [`8bf4033`](https://github.com/udecode/plate/commit/8bf4033caa6f3a895ccbde1cb9bf2e91e3bf0107) by [@zbeyens](https://github.com/zbeyens) – Print usage, suites, and setup steps for `plate verify --help` and `plate help verify` without failing when `plate-verify` is absent, diagnose legacy `@udecode/plate-*` packages and imports in `v53-to-v54`, remove the unconditional `plate generate` codemod nudge, and reframe CLI copy around runtime-first workflows

## 54.0.0-beta.106

## 54.0.0-beta.105

## 54.0.0-beta.104

## 54.0.0-beta.103

## 54.0.0-beta.102

## 54.0.0-beta.101

## 54.0.0-beta.100

## 54.0.0-beta.99

## 54.0.0-beta.98

## 54.0.0-beta.97

## 54.0.0-beta.96

## 54.0.0-beta.95

## 54.0.0-beta.94

## 54.0.0-beta.93

## 54.0.0-beta.92

## 54.0.0-beta.91

## 54.0.0-beta.90

### Patch Changes

- [`a5fe424`](https://github.com/udecode/plate/commit/a5fe4245980583b25f93be1578721a42a1869199) by [@zbeyens](https://github.com/zbeyens) – Fall back to the locally cached Ed25519-verified `plate-verify` release bundle when `GET /verify/releases/latest?format=manifest` hits a transient 5xx or network outage (still failing closed on `401`/`403` revocation).

## 54.0.0-beta.89

## 54.0.0-beta.88

## 54.0.0-beta.87

## 54.0.0-beta.86

## 54.0.0-beta.85

## 54.0.0-beta.84

## 54.0.0-beta.83

## 54.0.0-beta.82

## 54.0.0-beta.81

## 54.0.0-beta.80

## 54.0.0-beta.79

## 54.0.0-beta.78

### Patch Changes

- [`8b0c8a9`](https://github.com/udecode/plate/commit/8b0c8a9cbe1695e12e7faaa65db06dd9b78e4659) by [@zbeyens](https://github.com/zbeyens) – Match untouched files whose leading license or header comments were stripped by `shadcn add` during `plate sync`, preventing false review conflicts and seeding clean sync state.

## 54.0.0-beta.77

## 54.0.0-beta.76

## 54.0.0-beta.75

## 54.0.0-beta.74

## 54.0.0-beta.73

## 54.0.0-beta.72

## 54.0.0-beta.71

## 54.0.0-beta.70

## 54.0.0-beta.69

## 54.0.0-beta.68

## 54.0.0-beta.67

## 54.0.0-beta.66

## 54.0.0-beta.65

### Patch Changes

- [`ad545af`](https://github.com/udecode/plate/commit/ad545af183e101a69edd6a3b87d3b76551dd0b81) by [@zbeyens](https://github.com/zbeyens) – Skip TypeScript type materialization when an editor has no JSON properties to materialize and before `plate migrate new` finishes schema diff and version validation

## 54.0.0-beta.64

## 54.0.0-beta.63

### Patch Changes

- [`b6185f2`](https://github.com/udecode/plate/commit/b6185f242b1d0c39e1c3126f8e3ffee391ad4cad) by [@zbeyens](https://github.com/zbeyens) –
  - Type generated `Document['roots']` with declared named-root and element `contentRoots` grammars and require consecutive named schema versions (`from.version + 1`) in `plate migrate new`.

## 54.0.0-beta.62

## 54.0.0-beta.61

## 54.0.0-beta.60

### Patch Changes

- [`3061805`](https://github.com/udecode/plate/commit/30618054d90858dfb68af390a1e0aef6870d5301) by [@zbeyens](https://github.com/zbeyens) – Report manual migration diagnostics in `plate codemod plite-to-plate` for `plitejs/pagination/react` `PliteUsePageBoxOptions` imports, directing callers to `UsePageBoxOptions` in `platejs/pagination/react`.

## 54.0.0-beta.59

## 54.0.0-beta.58

## 54.0.0-beta.57

## 54.0.0-beta.56

## 54.0.0-beta.55

## 54.0.0-beta.54

## 54.0.0-beta.53

## 54.0.0-beta.52

## 54.0.0-beta.51

## 54.0.0-beta.50

## 54.0.0-beta.49

## 54.0.0-beta.48

## 54.0.0-beta.47

## 54.0.0-beta.46

## 54.0.0-beta.45

## 54.0.0-beta.44

## 54.0.0-beta.43

## 54.0.0-beta.42

## 54.0.0-beta.41

### Patch Changes

- [`5ed15cd`](https://github.com/udecode/plate/commit/5ed15cda257f0d58b333a3b2ab46fcd814775622) by [@zbeyens](https://github.com/zbeyens) – Fix `v53-to-v54` codemod manual guidance to reference `@plate/inline-combobox` and `@plate/slash` instead of nonexistent registry items.

- [`16372a7`](https://github.com/udecode/plate/commit/16372a7b5ee5f54edfa8c3b0a4c03303af29e247) by [@zbeyens](https://github.com/zbeyens) – Fix `plate generate` preserving exact generated element unions under `unknown: 'preserve'` schemas and recognizing `unknown` on exported application schemas.

- [`82cc779`](https://github.com/udecode/plate/commit/82cc77919af756c98150b8d6fd572593f6dee14e) by [@zbeyens](https://github.com/zbeyens) – Bootstrap, Ed25519-verify, and cache the signed `plate-verify` release bundle in `plate verify` when `PLATE_VERIFY_KEY` is set, and expose `@platejs/cli`'s bundled `esbuild` via `NODE_PATH` for TypeScript entrypoints.

## 54.0.0-beta.40

## 54.0.0-beta.39

## 54.0.0-beta.38

## 54.0.0-beta.37

### Patch Changes

- [`2da4ae2`](https://github.com/udecode/plate/commit/2da4ae295deec281ac5300c9414f725676a17c4d) by [@zbeyens](https://github.com/zbeyens) – Report manual migration diagnostics in `plate codemod plite-to-plate` for `plitejs/react` `EditorDOMSpec` imports and `<EditorContent domSpec>` props, directing callers to Plate plugin `domSpec` contracts.

- [`c1aed33`](https://github.com/udecode/plate/commit/c1aed33cb182a226d4ddecd31e09881bb207f78d) by [@zbeyens](https://github.com/zbeyens) – Report a migration diagnostic in `plate codemod plite-to-plate` for removed `VirtualizedEditable` and `VirtualizedEditorContent` imports, directing callers to `<EditorContent virtualized />`.

## 54.0.0-beta.36

## 54.0.0-beta.35

## 54.0.0-beta.34

## 54.0.0-beta.33

## 54.0.0-beta.32

## 54.0.0-beta.31

### Patch Changes

- [`191c444`](https://github.com/udecode/plate/commit/191c444cbddb8f8cda1f0a0f977e6554f02f415e) by [@zbeyens](https://github.com/zbeyens) – Externalize prebuilt `platejs` and `plitejs` ESM entrypoints during `plate generate` and `plate migrate run` instead of rebundling them

- [`d034e80`](https://github.com/udecode/plate/commit/d034e8032c95dcd2108bd8da68c1f0134057a6c3) by [@zbeyens](https://github.com/zbeyens) – Speed up `plate generate` by scoping its TypeScript project root files to ambient declarations and the target editor entry.

- [`cbdeeb7`](https://github.com/udecode/plate/commit/cbdeeb7b7de22f2a069ed86fcf9b8e2d892ddb71) by [@zbeyens](https://github.com/zbeyens) –
  - Update `plitejs/dom` migration diagnostics for `writeDOMSelection` removal and the editable-scoped DOM selection helpers.

## 54.0.0-beta.30

### Patch Changes

- [`3ce314e`](https://github.com/udecode/plate/commit/3ce314e9d3b2183a215e0b6d7bdf6d1f1b0065ef) by [@zbeyens](https://github.com/zbeyens) – Stop emitting `export const fingerprint` in `from.ts` generated by `plate migrate new`, since `defineDocumentMigrations` no longer takes `sourceFingerprints`.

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
