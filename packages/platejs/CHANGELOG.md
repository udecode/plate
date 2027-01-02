# platejs

## 54.0.0

### Major Changes

- [`b50ef8e37d3f81bcc14d606c4588a2f3f02c501b`](https://github.com/udecode/plate/commit/b50ef8e37d3f81bcc14d606c4588a2f3f02c501b) – Release the Plate v2 beta, a rewrite of Plate v53 that is not a drop-in upgrade.

  - The `@platejs/*` feature packages, such as `@platejs/table` and `@platejs/ai`, are now part of `platejs`, so install `platejs` alone.
  - The editor runs on `plitejs` instead of Slate.

### Minor Changes

- [`fe9007333bf6eaa697a7d32c942863067f31b5e4`](https://github.com/udecode/plate/commit/fe9007333bf6eaa697a7d32c942863067f31b5e4) – Re-export `useEditorEditableElement`, `UseEditorSelectorOptions`, and `UseStateFieldValueOptions` by identity from `platejs/react`.

- [`a82b28097f9d8b9042553102a61a091a2fefd19c`](https://github.com/udecode/plate/commit/a82b28097f9d8b9042553102a61a091a2fefd19c) – Rename `PagedEditablePageAttributes`, `PagedEditablePageView`, and `PagedEditableRenderPageProps` re-exports in `platejs/pagination/react` to `PagedEditorContentPageAttributes`, `PagedEditorContentPageView`, and `PagedEditorContentRenderPageProps` to match `PagedEditorContent`.

- [`af255ebe1904a606f103204d3e268aea8daa0ce4`](https://github.com/udecode/plate/commit/af255ebe1904a606f103204d3e268aea8daa0ce4) – Enable remote sync server ink agents, richer `platejs/ai` ink/comment tools, SVG-first WebMCP outputs, and automatic ink restore on suggestion rejection:

  - Add `ink?: boolean` to `SyncServerAgentOptions` (`createSyncServerAgent`), exposing synchronous single-revision `<prefix>_read_ink` (with `svg`, `clusters`, `suggestions`, and `blockRevisions`) and `<prefix>_set_ink_digitized` under `suggest` and `edit` grants.
  - Widen `<prefix>_read_ink` with `author`, `roundId`, and `includePrior` filters, attach `clusters`, `priorMarkIds`, leaf-level `suggestions`, and pure-JS `svg` to `EditorInkPassage`, and return `code: 'denied'` when `BaseInkPlugin` is not installed.
  - Widen `<prefix>_set_ink_digitized` with `roundId`, `changeIds`, and `threadIds` stored in `InkDigitizedMeta`, and automatically restore digitized ink when a mounted ink agent observes all linked `changeIds` rejected and no linked `threadIds` remain.
  - Widen `<prefix>_comment` with `kind?: 'answer' | 'note' | 'question'` (explicit `kind` wins over `question`'s `'answer'` default) and surface `CommentInvalidReason` on invalid comment mutations.
  - Strip raw base64 PNG data URLs from WebMCP `<prefix>_read_ink` tool results in `registerEditorTools`.

- [`38eb5de630efafc070eb1ab102a141a270cbfda6`](https://github.com/udecode/plate/commit/38eb5de630efafc070eb1ab102a141a270cbfda6) – Re-export the eight drag and geometry types (`DOMDragApi`, `DOMDragStart`, `DOMDropEdge`, `DOMDropTarget`, `DOMDropTargetInput`, `DOMDropTargetOptions`, `DOMGeometryRect`, `DropIndicator`) from `platejs/dom`, `GaveWrite` and `SplitGave` from `platejs/authored`, and `TypedText` and `TypedTextListener` from `platejs/react` by identity. Rename the internal `inkRecords` plugin name from `'ink-records'` to `'inkRecords'`.

- [`f988d6695d392e5cb3c56a1e60373b1a661bc64f`](https://github.com/udecode/plate/commit/f988d6695d392e5cb3c56a1e60373b1a661bc64f) – Search every document root in `BaseFindPlugin` in recursive owner reading order, update changed roots incrementally without polling unchanged boards, isolate match decorations and observer notifications per view root, and allow `update.select()` to select matches in any root from any view.

- [`fee2c16b3c66ca08ce158806abc79dbd6aae5cb6`](https://github.com/udecode/plate/commit/fee2c16b3c66ca08ce158806abc79dbd6aae5cb6) – Add derived sequential footnote display numbering (`numbering: 'literal' | 'document' | 'page'` and `numberingFormat: 'decimal' | 'lower-roman' | 'upper-roman' | 'lower-alpha' | 'upper-alpha' | 'symbol'`), `BaseFootnotePlugin.read.label({ ref })`, `formatFootnoteOrdinal`, `useFootnoteLabel({ ref })`, and explicit `tx.footnote.renumber()` while keeping stored `ref` keys stable for CRDT sync and GFM Markdown. Also update `PagedFootnotesBand` to stay reactive on ref renames and render page-bottom notes in citation order.

- [`6d42192fbac7ed9e1cf06ede2782888cb05484c4`](https://github.com/udecode/plate/commit/6d42192fbac7ed9e1cf06ede2782888cb05484c4) – Add `BaseLockPlugin.read.containsLocked` covering self, ancestors, descendants, and owned content roots, cache per-table span indices for O(1) row-drag hover vetoes, and migrate `UploadPlugin` to `editor.api.dom.drag.resolveTarget`.

- [`d2cc369348f43f57df8b01ef51ba1aeb1dae76e7`](https://github.com/udecode/plate/commit/d2cc369348f43f57df8b01ef51ba1aeb1dae76e7) – Accept `clipboardFormatKey` on `platejs/react`'s `createEditor` and `useCreateEditor` via `DOMPlugin` store state and chained plugin `activate` stages, validate `editor.install`, `tx.plugins.reconfigure`, and slotted plugin inputs before any cleanup to reject Plate plugins with a `createEditor({ plugins })` and `store.set({ ... })` error, reject unsupported `schema` keys at runtime on both object and factory schemas, and drop `history`, `HistoryOptions`, `HistoryPlugin`, `HistoryPluginTypes`, and `HistoryPluginTypeProvider` from `platejs/history` in favor of `HistoryPlugin.configure(...)`.

- [`353fcec6ab5b8ad6f3c9a310d20157eeae16f757`](https://github.com/udecode/plate/commit/353fcec6ab5b8ad6f3c9a310d20157eeae16f757) – Replace `shouldUpdate` on `useEditorSelector` and `useEditorState` with declarative `dependsOn`, and re-export `EditorSelectorDependency` and `EditorSelectorDependencies` from `platejs/react`.

  - Migrate `UseEditorSelectorOptions` and `UseEditorStateOptions` to `{ dependsOn?, equalityFn? }` and update Plate's built-in hooks, `NodeSelection`, `FieldPlugin`, and `ListPlugin` to declare their dependencies with `dependsOn`.
  - Commit normalized `dependsOn` changes in a layout effect rather than mutating selector filters during render, and include `equalityFn` in `useEditorSelector`'s snapshot cache key.

- [`c95c7081a173747ecd5404487508b2bfb7973ee9`](https://github.com/udecode/plate/commit/c95c7081a173747ecd5404487508b2bfb7973ee9) – Replace `editor.branch(options?)` with standalone `createBranch(editor, options?)` (exported from `plitejs` and `platejs` roots) and lazily host authored settlement transforms, cutting bare `createEditor()` browser bundles by ~209 KB minified (~53 KB gzipped). Also harden lens transaction read wrappers to fail closed on unlisted methods.

- [`d8a67ef3bdb114d8a02e067cb3ef1bbb7d5392a4`](https://github.com/udecode/plate/commit/d8a67ef3bdb114d8a02e067cb3ef1bbb7d5392a4) – Add stateless `platejs/reference` entrypoint (`BaseReferencePlugin`, `extractDocumentReferences`, `evaluateReferenceDrift`) unifying rename-safe wikilinks, block references, and version-pinned citations with RFC 3986 Markdown, HTML, DOCX, and plain-text codecs.

### Patch Changes

- [`b7b37b4a1283c983134f0800bc0e2217e4f314d9`](https://github.com/udecode/plate/commit/b7b37b4a1283c983134f0800bc0e2217e4f314d9) –

  - Confine `commitBranch` receipts to the active lens view, refuse read-only targets with `'locked'`, and remove duplicate mutation-budget evaluation in `editor_edit`.
  - Forward `budget` on initial mount and `recordProviders` through `useEditorAgent`.
  - Honor pinned named roots in `editor_list_comments({ blockId })` and per-turn fresh lenses in `createSyncServerAgent` presence checks.
  - Enforce `additionalProperties: false` in editor tool input validation and preserve custom `blocks` schemas in `registerEditorTools` fallback catalogs.

- [`5c61d1e236b3747587c90623f0b5a62bb5358b04`](https://github.com/udecode/plate/commit/5c61d1e236b3747587c90623f0b5a62bb5358b04) – Support optional `dataUrl` image payloads on `PromptStashAttachment` and `StarterAttachmentRef` in `validateStarterChatTurnRequest`

- [`7126f37b76828cf800acdccad4c95b2fe2af0123`](https://github.com/udecode/plate/commit/7126f37b76828cf800acdccad4c95b2fe2af0123) – Add optional `onTrace` lifecycle hook and `EditorAgentTraceEvent` type to `platejs/ai` (`createEditorAgent`, `createSyncServerAgent`, and `useEditorAgent`).

- [`ff14d1c1edd5e1e1e332293effddeadc6aebec23`](https://github.com/udecode/plate/commit/ff14d1c1edd5e1e1e332293effddeadc6aebec23) – Add optional `targetText` phrase anchoring to `StarterInkStroke`

- [`034dd218c3c019949fa8c1753d3313dda8411974`](https://github.com/udecode/plate/commit/034dd218c3c019949fa8c1753d3313dda8411974) – Fix `createEditorAgent` replacement edits and minimal text landing on blocks with `held` split leaves after rejecting prior suggestions, and guard optional property `lifecycle` metadata during block-prop copy.

- [`b7c068ab885ffe25ea9b44e55eff38cce52a1a8a`](https://github.com/udecode/plate/commit/b7c068ab885ffe25ea9b44e55eff38cce52a1a8a) –

  - Export headless `BaseCopilotPlugin`, `BaseAiBlockPlugin`, and `BaseLiveBlockPlugin` (plus `createBaseLiveBlockPlugin`, `insertLiveBlock`, `liveBlockDocStateSet`, `liveBlockSessionStateSet`, `liveBlockToolSchema`, `createLiveBlockAgentAdapter`, and `liveBlockAgentAdapter`) from `platejs/ai`.
  - Replace no-op `SpeculativeLane` stubs in `platejs/core` with a transaction-isolated, session-scoped speculative lane registry and simplify `useSpeculativeLane` / `useSpeculativeLanes` in `platejs/store/react`.
  - Remove unused headless `AIPlugin` and legacy `ai*` exports from `platejs/ai`, remove `WEB_MCP_TOOL_REGISTRY`, `getRegisteredWebMCPTools`, `copilotIsSuggested`, `getSuggestionPlainText`, and `aiExportContextMarkdown` from `platejs/ai/react`, and replace `export * from './ai-contracts'` with explicit exports.
  - Enforce `LockPolicyPort` locks on lens views across `aiDraftSession`, `editorAgentEdit`, and `BaseCopilotPlugin`.
  - Fix `diffDocumentBlocks` to use monotone weighted LCS over exact matches and unique block IDs so cross-boundary edits emit separate deletes and inserts.
  - Dispose headless `BaseCopilotPlugin` timers, in-flight completions, lanes, and subscriptions on `editor.destroy()`.
  - Fix `authoredWithdraw` not to record a settled `authored-verdicts` entry so re-proposed tracked changes retain authored review marks.

- [`e68b10f4a1dcabe3285cad4bdce141c0cffb47f1`](https://github.com/udecode/plate/commit/e68b10f4a1dcabe3285cad4bdce141c0cffb47f1) – Add deterministic offline AI demo responder subpath (`platejs/ai/demo`) and neutral client-side document export primitives (`exportWorkspaceDocument`, `downloadWorkspaceExport`, `useWorkspaceExport`, safe CSV/HTML/filename/Content-Disposition helpers) to `platejs/workspace` and `platejs/workspace/react`

- [`8bcce3b53fc2d6337df9414d0ad6e5b0dccd6816`](https://github.com/udecode/plate/commit/8bcce3b53fc2d6337df9414d0ad6e5b0dccd6816) – Strip trailing empty paragraphs and trailing hard breaks from AI draft output before previewing or applying replacements so Accept keeps the caret at the end of the replaced text.

- [`f8393f69540adf0fdb788d41d78f54a036721c0f`](https://github.com/udecode/plate/commit/f8393f69540adf0fdb788d41d78f54a036721c0f) –

  - Unify `platejs/ai` onto `LocalEditorAgent` (`executeSync` and `commitBranch`), `getEditorTools`, and `parseEditorEdits`; remove the redundant `workspaceProtocol` exports (`AIEditPatch*`, `AIWorkspaceContext`, `applyAIEditPatches`, `commitAIEditBranch`, `getAIEditPatchSchema`, `parseAIEditPatches`, `serializeAIWorkspaceContext`).
  - Update `useEditorAgent` in `platejs/ai/react` to return `LocalEditorAgent`.
  - Enforce `MutationBudget`, pending-suggestion conflict checks, lens-pruned container guards, and direct-edit agent attribution across local and branch-bound edits.

- [`3c881e87cbabf7282e7f684a49ac1c15cfb7a130`](https://github.com/udecode/plate/commit/3c881e87cbabf7282e7f684a49ac1c15cfb7a130) – Anchor `aiOpen` to the first block when no editor selection is active.

- [`44d856d330e52152b0891c83fdaadd64cb7ea0dd`](https://github.com/udecode/plate/commit/44d856d330e52152b0891c83fdaadd64cb7ea0dd) – Fix `aiOpen` anchoring on whole-document select-all ranges so the inline AI menu and preview stay anchored to the last selected block

- [`6fc7971c739b9e991e57f424997a90573bf03925`](https://github.com/udecode/plate/commit/6fc7971c739b9e991e57f424997a90573bf03925) –

  - Add `computeAIDraftDiff`, `extractAIPlainText`, `AIDraftSnapshot.sourceText`, and `AIPlugin` `showChanges` / `turnCount` state (`setShowChanges`, `toggleShowChanges`, `preserveShowChanges`) for live inline AI diff toggling without mutating `SpeculativeLane` or canonical document state.

- [`450748a6689a58c3e8b894760932a35a44bb1974`](https://github.com/udecode/plate/commit/450748a6689a58c3e8b894760932a35a44bb1974) –

  - Fix `SpeculativeLane` transaction staging so lane-only transactions preserve document version and work under `stateFields: 'deny'` lenses, and record `baseValue` on `createBranch` for direct `commitBranch` conflict detection.
  - Enforce lens confinement and stable block identity across `aiDraftSession`, `writeProposal`, `inlineAIRequest`, `hasEditableAISelection`, `serializeAIEditContext`, `annotatePendingAuthoredBlocks`, and `readWorkspaceAiRecordRefs`; add `readLens` to `useWorkspaceAiSession`.
  - Make `applyAiBlockRefresh` verify `updateResult` and structural block equality, make Copilot type-ahead rollback-safe with `copilotStop` lane cleanup, and guard late `AIPlugin` stream writes after `aiSetError`.
  - Remove unused exports (`WorkspaceAiSessionStatus`, `EditorAgentCaretRect`, `EditorAgentCaretGeometry`, `AIDefinition`, `CopilotPluginState`, and `aiSetShowChanges` from `platejs/ai/react`; `EditorAgentTarget`, `EditorInkPassageMark`, and duplicate headless Copilot exports from `platejs/ai`).

- [`12b3172d07ddcd16e6b463e8741abc22670ebfcb`](https://github.com/udecode/plate/commit/12b3172d07ddcd16e6b463e8741abc22670ebfcb) –

  - Enforce `maxErrorRatio` and `root` options in `relocateTextQuoteAnchor` and `relocateTextQuoteAnchorInNodes`, supporting bounded Levenshtein fuzzy recovery when `maxErrorRatio > 0` and strict fail-closed exact matching when `maxErrorRatio: 0`.
  - Implement `mapSelectionBookmark` over canonical `mapPoint` and preserve named `root` across `createSelectionBookmark`, `mapSelectionBookmark`, and `resolveSelectionBookmark`.
  - Return the final resolved location from `anchor.release()`.

- [`478736713e03279ca3da437712a37c98c5102350`](https://github.com/udecode/plate/commit/478736713e03279ca3da437712a37c98c5102350) – Coalesce whitespace bridges and collapse low-overlap full rewrites in `diffWords` and `writeProposal` so tracked AI rewrites read as whole deleted and inserted runs instead of word-by-word interleaving.

- [`10f6fcbc561e21dd2a04ed0fca9c24a727228260`](https://github.com/udecode/plate/commit/10f6fcbc561e21dd2a04ed0fca9c24a727228260) – Keep deleted blocks before inserted replacements on multi-cell Backspace and paste in Suggesting mode, route printable key typing over multi-cell table grid selections through `insertText`, and refuse same-table row moves crossing a vertical `rowSpan` merge in Suggesting mode.

- [`31c56dd293f7c34a830f16463a44e5dc4b4b4c57`](https://github.com/udecode/plate/commit/31c56dd293f7c34a830f16463a44e5dc4b4b4c57) – Fix `projectAuthoredDocument` to respect settled verdict outcomes in `records['authored-verdicts']` instead of concatenating deleted and inserted leaves, and prevent `authoredPropose` ID allocation from colliding with previously settled verdict IDs.

- [`fe251576b36cb2387d9f0e2913425055e8eacef3`](https://github.com/udecode/plate/commit/fe251576b36cb2387d9f0e2913425055e8eacef3) – Wire `settleInput` and `subscribeTypedText` on mounted editors, prevent non-typing `beforeinput` paste/drop events from opening comboboxes, enforce `LockPolicyPort` vetoes, isolate multi-view and nested-editor combobox focus, and eliminate the extra mount re-render in `useCombobox`.

- [`cdaf9ed47cf0d048fc4d52a2e5d2f70e338c529d`](https://github.com/udecode/plate/commit/cdaf9ed47cf0d048fc4d52a2e5d2f70e338c529d) – Remove retired pre-54.0.0 public aliases and narrow leaky barrels:

  - Remove all `Base*Plugin`, `Base*PluginOptions`, `Base*PluginState`, `BaseLintOptions`, and `BaseUploadOptions` exports in favor of canonical `*Plugin`, `*PluginOptions`, `*PluginState`, `LintOptions`, and `UploadOptions` names (`UploadPlugin.configure({ dragDrop: false })` replaces `BaseUploadPlugin`).
  - Export headless `NonPrintingPlugin` and `NonPrintingPluginOptions` (plus its non-printing helpers) from the new `platejs/non-printing` subpath alongside `platejs/non-printing/react`. `FormatPainterPlugin` (browser/DOM-only) now lives solely in `platejs/react`.
  - Remove Slate-era `platejs/react` aliases (`EditorProvider`/`EditorProviderProps` -> `Plate`/`PlateProps`, `EditorController`/`EditorControllerProps` -> `EditorRoot`/`EditorRootProps`, React `EditorView`/`EditorViewProps` and `EditorContent`/`EditorContentProps` -> `PlateView`/`PlateViewProps`, `RenderElementProps`/`RenderUnknownElementProps`/`RenderVoidProps` -> `EditorElementProps`, `RenderLeafProps` -> `EditorLeafProps`, `RenderTextProps` -> `EditorTextProps`, and `RenderPlaceholderProps`). Core `type EditorView` on `platejs` and `platejs/core` is preserved.
  - Register the `platejs/lens` subpath and narrow `platejs`, `platejs/core`, and `platejs/dom` barrels to explicit public exports:
    - Move `HtmlPlugin`, `compileHtmlToNodes`, `htmlParse*`, `htmlSerialize`, `htmlDeserialize`, and all `Html*` diagnostic/parse/serialize types (`HtmlAuthoredProjectionDiagnostic`, `HtmlDiagnostic`, `HtmlDocumentParseResult`, `HtmlErrorDiagnostic`, `HtmlModelLocation`, `HtmlParseLimits`, `HtmlSerializeResult`, `HtmlSliceParseResult`, `HtmlSourceLocation`, `HtmlWarningDiagnostic`) to `platejs/html`.
    - Move `CollabHistoryPlugin` and replay types to `platejs/history`, all lens/sensitivity exports to `platejs/lens`, `SchemaPropertyKey`/`SchemaTarget` to `platejs/compiler`, and plugin points to `platejs/core`.
    - Rename `createEditorView` -> `createView`, `Slice` -> `ContentSlice`, `DecorationSourceObject` -> `DecorationSource`, `DocxImportInline` -> `DocxInline`, `CanTransaction` -> `EditorCanTransaction`, `EditorRuntimeCarrier` -> `Editor`, and `ReadElement` -> `ElementNode`.
    - Stop re-exporting internal HTML sanitizer/render helpers from `platejs` and `platejs/core` (`applyInjectsToSpec`, `defaultElementSpec`, `escapeHtml*`, `forEachInjectProp`, `render*ToHtml`, `sanitize*`, `serializeAttrs`, `serializeStyle`, etc.) and internal DOM reconciler/selection/controller plumbing from `platejs/dom` (`attachInputController`, `ChildTextIndex`, `createDomReconcilerCore`, `createDomScheduler`, `createForeignSurfaceRegistry`, `createLinearSlotView`, `dataTransferFormats`, `fromDOMPoint`, `parseHtmlElements`, `readDOMSelection*`, `reconcileCommitToDOM`, `toDOMPoint`, `writeDOMSelection*`, `SLOT_DIRTY_*`, etc.).

- [`f6b11143af08ddbd2d0ac4a4b8200a33c590919d`](https://github.com/udecode/plate/commit/f6b11143af08ddbd2d0ac4a4b8200a33c590919d) –

  - Add AX-first `Reader` (`editor['~state']`, `editor.state`), `Command` tokens (`defineCommand`, `override`, `tx.run`), `Facet` (`defineFacet`, `provide`, `facet`), and `Extension` (`defineExtension`, `setExtensions`) primitives alongside built-in overridable command tokens (`InsertText`, `InsertBreak`, `InsertData`, `Delete`, `DeleteSlice`, `ReplaceSlice`, `MoveSelection`, `ToggleMark`, `InitializeSelection`).
  - Add flat pure tree helpers (`nodeAt`, `nodeText`, `pathNext`, `rangeEdges`, etc.) and projected `Reader`-taking query functions under `platejs` and `platejs/core`.
  - Align `ranges.get` across `read` and `tx`: omitting the argument returns the whole-document (or active root) range, passing explicit `'main'` returns `root: 'main'` on the range and both points, while `ranges.get(null)` and `ranges.get(nodeSelection)` return `null`.
  - Route DOM `InsertBreak` through `OverridePlugin` / built-in command overrides so pressing Enter inside a heading splits to a paragraph.
  - Clarify text delete and query edge cases: `editor.update.text.delete()` removes a horizontal rule when the caret is inside it and selects it when immediately after it; `deleteBackward({ reverse: false })` deletes forward; word/line/block deletes at formatting boundaries remove the full unit across adjacent leaves consistently with in-leaf deletes; and `read.nodes.*({ at: key })` accepts runtime `NodeKey` values.
  - Align `tx` read helpers with `read` query semantics: `tx.text.string([])` joins blocks without newlines and honors an explicit `'main'` root override over a range's root; `tx.nodes.get(at, { type })` filters by type; and `Extension.configure()` preserves non-plain option object identity (`Object.is`) so mutually late-configuring extensions that construct fresh non-plain instances (`URL`, `Map`, `RegExp`, `Date`) on every pass throw a cycle error instead of silently keeping stale instances.

- [`30ce3f163777dc66632d361c4db2d9a643aa1b2c`](https://github.com/udecode/plate/commit/30ce3f163777dc66632d361c4db2d9a643aa1b2c) –

  - Export remaining flat tree and selection helpers (`nodeFindTextRanges`, `nodeExtractProps`, `nodeMatches`, `isNodeList`, `nodeParent`, `nodeAncestor`, `nodeAncestors`, `nodeLevels`, `nodeCommon`, `nodeDescendant`, `nodeFragment`, `isRangeSelection`, `selectionText`, `selectionEquals`) from `platejs` and `platejs/core`.
  - Implement the `at` path filter in `nodeFindTextRanges` (and `NodeApi.findTextRanges`), throwing `RangeError` when the target path does not exist.

- [`1eabcad2d4a5d11a252d3f0f5f4f5e9c6dea72d6`](https://github.com/udecode/plate/commit/1eabcad2d4a5d11a252d3f0f5f4f5e9c6dea72d6) –

  - Export direct editor query, verb, and point-based text helpers (`textInsertAt`, `textDeleteAt`, `childrenGet`, `nodesGet`, `selectionGet`, `valueGet`, `canUpdate`, list helpers, and domain verbs) from `platejs` and `platejs/core`.
  - Export built-in overridable node command tokens (`InsertNodes`, `SetNodes`, `RemoveNodes`) so `tx.run(...)` preserves plugin `around('insertNodes' | 'setNodes' | 'removeNodes')` middleware and `semantic-command` commit tags. Plain-verb calls inside `editor.update((tx) => ...)` (`marksAdd`, `marksRemove`, `nodesMove`, `nodesMerge`, `nodesSplit`, `nodesUnset`) do not add the `semantic-command` commit tag; only overridable `tx.run(...)` commands set it. Command `around(...)` middleware is non-reentrant per handler and command name: an override that re-issues its own command skips itself on the nested call while still running other plugins' overrides. Calling `next()` late (after an `insertText` or `insertBreak` `around` handler has returned) applies in a fresh update and returns `true` rather than the `Commit` object.
  - Return-value differences on no-op and read-only calls: `paragraphToggle(editor)` returns `false` when the block is already a paragraph; `promptEditorSubmit(readOnlyView)` returns `false` instead of submitting; and read-only view calls to `columnGroup`, `details`, `footnote`, `list`, `table`, and `toc` insert/toggle/upsert/wrap/clear helpers return `true` without writing where legacy `.update` threw.
  - Export typed, port-backed standalone DOM, HTML, Markdown, History, Authored, Sync, Copilot, and feature helper functions from their owning entrypoints (`platejs`, `platejs/dom`, `platejs/html`, `platejs/markdown`, `platejs/authored`, `platejs/sync`, `platejs/table`, `platejs/comments`, `platejs/board`, `platejs/ink`, `platejs/lock`, `platejs/field`, `platejs/find`, `platejs/upload`, `platejs/media`, `platejs/ai`, `platejs/ai/react`, and sibling feature subpaths).
  - Update structural adapter types `SyncCommentEditorLike` (expects `applyRemote` and `subscribeEvent` at the top level) and `CalcEditorSource` (requires `Reader`). Real editors satisfy both shapes; custom hand-written stubs must implement the updated properties.
  - Export the `BrowserHandle` interface from `platejs/testing`.

- [`1df6fc8f0faad7cfe3e1b0fbace0aceaa9e5afce`](https://github.com/udecode/plate/commit/1df6fc8f0faad7cfe3e1b0fbace0aceaa9e5afce) –

  - Unify plugin authoring across `platejs` and `platejs/core` on `definePlugin({ key, options?, requires?, conflicts?, build })`, `Plugin`, `PluginNode`, `PluginHandle`, `PluginSpec`, `CompiledPlugins`, `compilePlugins`, `setPlugins`, `isPlugin`, and `createEditor({ plugins })`. Invalid plugin specs, unknown keys in `definePlugin()` or `.configure()`, non-plugin entries in `plugins`, non-array `build()` returns, and `createEditor({ extensions })` fail fast at runtime with a `TypeError`.
  - Remove legacy plugin, extension, and kit exports from `platejs` and `platejs/core`: `defineExtension`, `compileExtensions`, `isExtension`, `setExtensions`, `createKit`, `defineSurface`, `defineTxExtension`, `StandardSurfacesPlugin`, `isConfiguredPlugin`, `normalizePluginSpecInput`, `pluginNodeType`, `getPluginActivateSteps`, `getPluginExtendFns`, `getPluginLineage`, `getPluginParent`, `applyKitInjectsToSpec`, `mergeShortcutsMaps`, `reconfigureEditorPlugins`, `registerEditorAdmissionCheck`, `registerFormatCodecs`, `runNormalizedCommandMiddleware`, `withFullPluginHooks`, `assertCoreEnabled`, `isDescendantHandle`, `extractDualBundle`, `editorCommands`, and `editorReads`. Use `definePlugin`, `compilePlugins`, `setPlugins`, `isPlugin`, `applyInjectsToSpec`, `pluginElementType`, `pluginOptions`, `pluginShortcuts`, facets, and standalone commands instead.
  - Remove legacy node, path, point, range, and selection namespace bags (`NodeApi`, `ElementApi`, `TextApi`, `PathApi`, `PointApi`, `RangeApi`, `SelectionApi`) from `platejs` and `platejs/core`. Use standalone query and path helpers (`nodeGet`, `nodesFind`, `pathCompare`, `pathEquals`, `pointCompare`, `rangeIncludes`, `selectionGet`).
  - Remove `usePlugin` from `platejs/react`. Use `hasPlugin`, `pluginOptions`, `usePluginStore`, and `useViewStore` instead.
  - Remove legacy 45-field plugin definitions, 2-arg `definePlugin(name, spec)`, `.extend()`, the legacy `defineCommand(name, { build })` overload, `editor.api`, `editor.read`, `editor.plugin()`, `editor.commands`, and the `editor.update.<group>` method bag; reject removed v53 plugin keys in `toReactPlugin()` and `.configure()`. Use `editor.update(fn)`, `updateResult`, standalone query and transform functions, and `tx.run(Command, input)`.
  - Remove legacy plugin, extension, kit, and bag TypeScript types (`AnyPlugin`, `AnyPluginHandle`, `CompiledExtensions`, `CompiledKit`, `CompiledPluginEntry`, `ConfigureOptions`, `ConfiguredPlugin`, `CreateKitOptions`, `EditorApi`, `EditorDomApi`, `EditorRead`, `EditorReadView`, `EditorRuntimeMeta`, `EditorUpdateHelper`, `Extension`, `ExtensionHandle`, `ExtensionNode`, `ExtensionSpec`, `ExtractPluginApi`, `ExtractPluginCommands`, `ExtractPluginNode`, `ExtractPluginOptions`, `ExtractPluginState`, `PluginCapabilitiesInput`, `PluginCodecSpec`, `PluginConfigureExtras`, `PluginContext`, `PluginExtendResult`, `PluginHandleAccess`, `PluginInstanceAccess`, `ReactPluginExtendInput`, `ReadNodesHelper`, `ReadNodesOptions`, `ReadSelectionHelper`, `RootPluginCodecSpec`, `RootPluginFormatMap`, `RootPluginHandle`, `RootPluginRuleEntry`, `RootPluginSpecBase`, `RootPluginSpecInput`, `RootScope`, `RootTransaction`).
  - Export `createView` as the canonical view factory (`platejs`, `platejs/core`, `platejs/react`, and `platejs/authored/react`), `updateResult`, `rootEditor`, `canCommand`, `getEditorSelection`, `getPluginStore`, `getPluginViewStore`, `resetPluginStores`, `BlockquoteToggle`, `CodeBlockToggle`, `ListSet`, `recordSet`, `recordPatch`, `recordDelete`, `recordHas`, `joinKeepsPrefixOccupant`, and core facets and helpers (`nodeSchema`, `markSchema`, `propertySchema`, `recordSetSchema`, `schemaContribution`, `schemaFacet`, `keymap`, `keymapFacet`, `provide`, `override`, `defineFacet`, `facet`, `capabilityFacet`, `lifecycleFacet`, `commitListener`, `correctionFacet`, `invariantFacet`, `inputRuleFacet`, `formatFacet`, `htmlRule`, `markdownRule`, `docxRule`, `plainTextRule`, `dataTransferFormatFacet`, `decorationFacet`, `injectFacet`, `slotFacet`, `componentFacet`, `domElementSpecFacet`, `domLeafSpecFacet`, `domEventFacet`, `editingRuleFacet`, `editOnlyFacet`, `renderStaticFacet`, `pluginStoreFacet`, `contributionFacet`, `sliceExportFacet`, `sliceImportFacet`, `sliceLandingFacet`, `sliceRebaseFacet`, `gridReplaceFacet`, `nodeSelectableFacet`, `trailingBlockClickFacet`, `runReadHooks`) from `platejs` and `platejs/core`; export `defineStateField`, `defineEffect`, and the deprecated `createEditorView` alias from `platejs` (with `createEditorView` also on `platejs/react`).
  - Export `boardShapeInsert` from `platejs/board` and media insertion commands (`InsertImage`, `InsertVideo`, `InsertAudio`, `InsertFile`, `InsertMediaEmbed`, and `InsertMediaCommandInput`) from `platejs/media`.

- [`81233d2e483ac415efafbb0214befe0e147661da`](https://github.com/udecode/plate/commit/81233d2e483ac415efafbb0214befe0e147661da) – Unify `platejs/react` on native `nodeView`, `markView`, `overlay`, `ViewFeature`, and `withReactExtensions`, and remove the legacy `toReactPlugin`, `registryWidgetAdapter`, `overlays`, and `EditorViewStages` React adapter APIs.

  **Migration:**

  - Replace `toReactPlugin(Base, { component })` and `.withComponent(Comp)` with `nodeView({ type, spec, component, hydrate })`, `markView({ mark, spec, component })`, or `.configure({ component })`.
  - Replace `toReactPlugin(Base, { slots, decorate, ... })` and legacy React `.configure({ slots, on, inject, render, editOnly, lifecycle })` overrides with `withReactExtensions(Base, () => [...])` and explicit facet providers (`provide(slotFacet, ...)`, `provide(injectFacet, ...)`, `provide(editOnlyFacet, ...)`, `provide(lifecycleFacet, ...)`, `keymap(...)`, `onEvent(...)`).
  - Replace `stages={[nestedRoots(), overlays()]}` and `EditorViewStages` with `features={[nestedRoots(), decorations()]}` and `EditorViewFeatures`. `decorations()` preserves external text/HTML drop handling (deduplicated with `DndPlugin`); use `externalDrop()` from `platejs/dnd/react` for standalone drop handling without `decorations()` or `DndPlugin`.
  - Replace `registryWidgetAdapter(...)` with `nodeViews(...)` when ad-hoc `components` maps or custom `externalTextLabels` are needed.

- [`21832eacf09e1172c8f380ef5cb0fcd841425dde`](https://github.com/udecode/plate/commit/21832eacf09e1172c8f380ef5cb0fcd841425dde) –

  - Replace `HorizontalRuleRules.markdown({ variant })` with one `HorizontalRuleRules.markdown({ variants })` rule defaulting to `['-', '_', '*']` (`---`, `___ `, `*** `).
  - Land the caret in an editable block after inserting or upserting a horizontal rule with `{ select: true }`, keeping the divider selected when no writable block can follow.
  - Add `initialState.levels` to `BaseHeadingPlugin` (default `[1, 2, 3, 4, 5, 6]`), honored by `canSetLevel`, `insert`, `upsert`, `setLevel`, `toggle`, and `HeadingRules.markdown()`, and fix `toggle` to promote mixed selections before resetting.
  - Allow `BaseBlockquotePlugin` `Shift+Tab` (`untab`) to lift direct non-code-block children such as headings, lift only direct quote children on `Shift+Tab`, empty Enter, and Backspace at block start, run `untab` at lower priority than code blocks, and return `boolean` from `wrap` and `untab` with atomic `wrap` preflight.

  **Migration:** Replace separate `HorizontalRuleRules.markdown({ variant })` entries with one call:

  ```tsx
  HorizontalRulePlugin.configure({
    component: HrElement,
    inputRules: [HorizontalRuleRules.markdown()],
  });
  ```

- [`24651f9a8b2b18aa4c688372f5439939140c77d2`](https://github.com/udecode/plate/commit/24651f9a8b2b18aa4c688372f5439939140c77d2) –

  - Fix Backspace or Delete that empties a heading turning it into a paragraph. The empty heading stays, and the next Backspace turns it into a paragraph.
  - Fix Turn into Quote, the blockquote shortcut and `editor.plugin(BlockquotePlugin).update.wrap()` putting each selected block in its own blockquote. Adjacent selected blocks now share one blockquote.

- [`8c920b63f4473c877ffdc8c02fced5baab706097`](https://github.com/udecode/plate/commit/8c920b63f4473c877ffdc8c02fced5baab706097) –

  - Fix `BaseHeadingPlugin.read.canSetLevel` checking `main` instead of the selected named root in multi-root editors
  - Fix `HorizontalRuleRules.markdown` (`---`) refusing in Suggesting (`propose`) mode

- [`ae5aa07720264583313e8e54269a9e3056682d16`](https://github.com/udecode/plate/commit/ae5aa07720264583313e8e54269a9e3056682d16) – Support block `NodeSelection` in `BaseFontColorPlugin`, `BaseFontBackgroundColorPlugin`, `BaseFontFamilyPlugin`, `BaseFontSizePlugin`, `BaseKbdPlugin`, and `BaseScriptPlugin` so applying, reading, or clearing style marks across selected blocks updates all writable text leaves.

- [`89ba24c343003f3b85c9cf9e152225a3c607a1fc`](https://github.com/udecode/plate/commit/89ba24c343003f3b85c9cf9e152225a3c607a1fc) –

  - Add `Mod+Enter` shortcut in `BaseDetailsPlugin` summary to toggle disclosure open and closed
  - Guard `BaseCalloutPlugin` backward `Delete` unwrap and trailing empty `InsertBreak` exit against locked and schema-constrained parents
  - Fix `dateInsert` with an explicit `Point` target so the trailing spacer lands at `at`
  - Generalize `BaseEquationPlugin` backward `Delete` selection to work when block equations are nested inside containers
  - Avoid inserting a duplicate space in `referenceInsert` with `trailingSpace: true` when followed by an existing space

- [`41d3b8597f6cde4193805543c402c43712c0355b`](https://github.com/udecode/plate/commit/41d3b8597f6cde4193805543c402c43712c0355b) –

  - Allow moving paragraphs inside and between board notes in `SyncPlugin` shared rooms while keeping whole-shape moves blocked.
  - Export `BoardShownStyle` and `BoardShownStyles` from `platejs/board/react`.
  - Remove inline paint from `[data-board-select-box]` and `[data-board-frame-preview]` previews and derive unreadable-image placeholder and transparent-canvas export colors from the host theme.
  - Validate positive finite `height` on `BaseBoardPlugin` (reporting invalid `data-editor-html-board-height` attributes on HTML decode) and 3-tuple finite points on `BaseBoardStrokePlugin`.
  - Fix multi-board `restack`, named-root paste into an empty board, locked-shape `Cut` clipboard preflight, extreme-zoom ellipse outlines, and single-writer `BoardShape` cursor/resize attributes.

  **Migration:**

  - **Schema fingerprint (`validationVersion: 1` on `board.height`):** Validating `board.height` as a positive finite number changes the derived full-board schema fingerprint from `fnv1a64:27af7e408a220c1c` to `fnv1a64:8600a0f12413723e`:
    - Apps with a named schema (`schema: { id, version }`): bump `schema.version`, pass a `migrate` handler to `createSyncServer` (and `schema.migrations` for stored envelopes) that clamps or deletes any non-positive or non-finite `board.height` (or returns valid documents unchanged), and let the server promote existing rooms automatically.
    - Apps storing `{ document, schema }` envelopes on the default derived identity: reopen each document through `createEditor` and save a fresh envelope.
    - Apps storing bare document JSON: ensure every `board` element's `height` is a positive finite number (or omit it for the `480` default).
    - Populated sync rooms on the default derived identity: start a new room seeded with the validated document.

- [`ce9584c36cf92f84188fe0e8c9588a3894046c82`](https://github.com/udecode/plate/commit/ce9584c36cf92f84188fe0e8c9588a3894046c82) – Preserve the board viewport center when the board container resizes

- [`ae242d4dfe2d8ca3cbed2c9232289c08b363f5bd`](https://github.com/udecode/plate/commit/ae242d4dfe2d8ca3cbed2c9232289c08b363f5bd) – Speed up board picture export by encoding PNGs synchronously without Blink idle-task stalls, gating the WebKit font-load wait to WebKit with embedded fonts, and caching static CSS property metadata and sRGB lookups.

- [`513f13d460d8ca9efaea30cb5ee6080cd33a8ab7`](https://github.com/udecode/plate/commit/513f13d460d8ca9efaea30cb5ee6080cd33a8ab7) – Measure the board container before revealing a shape so switching to Viewing keeps the active note in view

- [`e2b2a370b059ff0d3f491876aa373c14e218a483`](https://github.com/udecode/plate/commit/e2b2a370b059ff0d3f491876aa373c14e218a483) – Preserve theme colors in board PNG and SVG exports.

- [`674c595a6169220377f7b1dc8605ef319b98be9a`](https://github.com/udecode/plate/commit/674c595a6169220377f7b1dc8605ef319b98be9a) – Fix `BaseBookmarkPlugin` duplicating bookmark slugs on Enter splits, block duplicates, direct writes, and colliding HTML pastes, and reveal collapsed blocks when scrolling in `BookmarkPlugin.api.jump`.

- [`ce7aaa02acd1c0b7ace25e985715c1a36cb52d03`](https://github.com/udecode/plate/commit/ce7aaa02acd1c0b7ace25e985715c1a36cb52d03) –

  - Add `FormattingPlugin.update.capitalize` (`lowercase`, `uppercase`, `title`) preserving inline marks across split text leaves and multi-block selections in one undo step
  - Add `BaseBookmarkPlugin` and `BookmarkPlugin` with Word `CT_Bookmark` slug validation, set/rename/remove/jump commands, and HTML/DOCX round-trip preservation

- [`7dc47562a0a8a69d67ed5daef117b7cdb0e7bc38`](https://github.com/udecode/plate/commit/7dc47562a0a8a69d67ed5daef117b7cdb0e7bc38) – Add `setModelSelection` to `BrowserHandle` in `platejs/testing` to update or clear model selection without focusing the editable element.

- [`4a3b13ebeca9d92dc78b85041c6e2d4309a4feb8`](https://github.com/udecode/plate/commit/4a3b13ebeca9d92dc78b85041c6e2d4309a4feb8) –

  - Redesign `BaseCalloutPlugin` as a multi-block container (`blockContent`, `min: 1`) with `wrap`, `unwrap`, `toggle`, and `upsert` transforms, direct-child Enter/Backspace container rules, neutral optional `variant`/`icon`/`backgroundColor` properties (removing the hardcoded `'💡'` schema default and making DOCX callout `icon` optional), prioritized GitHub Flavored Markdown Alerts (`> [!NOTE]` .. `> [!CAUTION]`) with `<callout>` MDX fallback, and v53-to-v54 flat callout migration (apps persisting named v54 documents with flat callouts should bump their schema version and wrap flat callout children into a paragraph).
  - Add `BaseDetailsPlugin.api.reveal(target)` to open closed ancestor Details in the calling view for a `Location` or `NodeKey`, following named-root owners and working in read-only views.
  - Keep display math (`$$`) containing disallowed HTML-like tags lossless across Markdown round-trips while remaining safe for plain CommonMark readers.

- [`9dcba9dd4252a9a59a280ab65f24ed3382092f03`](https://github.com/udecode/plate/commit/9dcba9dd4252a9a59a280ab65f24ed3382092f03) –

  - Fix `BaseCalloutPlugin` `wrap` and `toggle` on node-selected containers and cross-container text ranges

- [`842897a5da759a00589985c3b65fc95c3656dcd6`](https://github.com/udecode/plate/commit/842897a5da759a00589985c3b65fc95c3656dcd6) –

  - Add `BaseDetailsPlugin.update.toggle()`, return `boolean` atomically from `wrap` and `unwrap` with schema and lock pre-checks, and defer `reveal`, `insert`, and `wrap` view-store opens until transaction end without leaking guards or mutating during `editor.can` dry runs.
  - Forward `callout.variant` through DOCX export and add `DocxCalloutVariantStyle` (`DocxExportStyles['callout']['variants']`) for neutral caller-supplied callout variant shading and left accent borders.

- [`dbbb189c81acdf72978d8e356feefe46432a2f79`](https://github.com/udecode/plate/commit/dbbb189c81acdf72978d8e356feefe46432a2f79) – Add optional `actions` (`CalloutAction[]`) schema property and HTML, Markdown, and Word export support to `BaseCalloutPlugin` in `platejs/callout`.

  **Migration:** Editors installing `BaseCalloutPlugin` get an updated compiled schema fingerprint; regenerate schema artifacts with `plate generate` if your app pins fingerprints.

- [`ff098c55618cf52da1a2d248cce1030defba40cd`](https://github.com/udecode/plate/commit/ff098c55618cf52da1a2d248cce1030defba40cd) – Support `listStyle: 'no-strikethrough'` and `'strikethrough'` on task lists in `BaseListPlugin`, HTML serialization, and DOCX export.

- [`3566084e482a91b4484d86480d73e0e307911d79`](https://github.com/udecode/plate/commit/3566084e482a91b4484d86480d73e0e307911d79) – Allow `extractDocumentReferences` and `evaluateReferenceDrift` in `platejs/reference` to recognize custom inline element types via `inlineTypes` (plus built-in `field` inline elements), and move `BaseReferencePlugin` HTML decode priority from `11` to `15` so `BaseReferencePlugin` and `BaseInlineEquationPlugin` coexist without HTML priority collision.

- [`8bf84f324d9cb97b4effa533bcac6008343f2234`](https://github.com/udecode/plate/commit/8bf84f324d9cb97b4effa533bcac6008343f2234) – Validate media and link `url` properties against their role policies in plugin schemas and reject foreign non-image `blob:` and `data:image/` URLs when parsing untrusted clipboard slices.

- [`43c783ec763da5887ba535a755b09541d1c97cf0`](https://github.com/udecode/plate/commit/43c783ec763da5887ba535a755b09541d1c97cf0) –

  - Preserve plugin `plainText` format encoders on clipboard copy when `HtmlPlugin` is not installed
  - Embed `data-editor-fragment` metadata in `text/html` copied from `EditorPreview`
  - Restore `Mod+Shift+V` paste without formatting as plain lines without Markdown or rich-format decoding

- [`1a4861c7a2644549fbd0842bffeae7d14f3d42e4`](https://github.com/udecode/plate/commit/1a4861c7a2644549fbd0842bffeae7d14f3d42e4) – Apply the first formatted paste synchronously when an editor mounts. DOM hosts can opt into measured virtualization, highlights, peer selection tracking, and drag handling through mount options.

- [`2b4ac66b363135430f033262298cfc6f101526b5`](https://github.com/udecode/plate/commit/2b4ac66b363135430f033262298cfc6f101526b5) –

  - Add `unknown: 'preserve'` schema support and `SyncOptions.onContentError({ editor, error, disableSync })` pause-and-quarantine with automatic resume on compatible remote state or plugin upgrades.
  - Add `contentType: 'markdown'` support on `createEditor`/`useCreateEditor` `initialValue` and `setContent` via `MarkdownPlugin`.
  - Add `editor.unmount()` to detach mounted DOM views without destroying document, history, or sync connections, and harden `SyncPlugin` and `<PlateView>` teardown.

- [`cc35a2fb672660c53e18c53147a51d334c5dd5ec`](https://github.com/udecode/plate/commit/cc35a2fb672660c53e18c53147a51d334c5dd5ec) –

  - Add `insertTrigger` option to `openComboboxTrigger` so button-triggered menus open without inserting literal trigger text
  - Hide empty block placeholders while an active combobox is open on the focused empty block

- [`9b59846e1615b71ffb010bc49c2cfd04e237bf04`](https://github.com/udecode/plate/commit/9b59846e1615b71ffb010bc49c2cfd04e237bf04) – Forward `ArrowLeft`, `ArrowRight`, and `Backspace` keys to `useCombobox` `onKeyDown` handlers while a combobox popup is open so hierarchical menus can opt in to keyboard drill-in and back-out.

- [`d0e40148732ce40f7ea60397ed515fc14e301234`](https://github.com/udecode/plate/commit/d0e40148732ce40f7ea60397ed515fc14e301234) – Support `string | readonly string[]` triggers in `useCombobox` so CJK/IME currency variants (`¥`, `￥`, `＄`) can trigger `$` skill comboboxes alongside `$`, and revert CJK/IME currency delimiters from `MathRules.markdown`

- [`325120dd26e71ae8e795d5df1bde730be52d2d54`](https://github.com/udecode/plate/commit/325120dd26e71ae8e795d5df1bde730be52d2d54) –

  - Unify `isHotkey`, plugin shortcut dispatch, and `<CommandBar>` onto one realm-aware, AltGr-safe hotkey engine with strict platform `Mod+` isolation, typed-character priority over layout fallbacks, literal digit fallback, and narrow Apple `Cmd/Ctrl+Option+<letter>` fallback (preventing AZERTY `Cmd+W` and QWERTZ `Ctrl+Y` from misfiring `Mod+Z`)
  - Fix `CodeBlockPlugin.configure({ shortcuts })` so configured `toggle` keys override the default unbound binding
  - Remove unused `preventDefault` and `target` fields from `PluginShortcutSpec` and shortcut compilation

- [`db2eff68dc5924f739c7ff0a874cdaae0cb36089`](https://github.com/udecode/plate/commit/db2eff68dc5924f739c7ff0a874cdaae0cb36089) –

  - Accept safe inline `link` nodes in `isPlainCommentBody` comment admission.

- [`945c6c4a140b136641cc6c8d9cb819127b360adc`](https://github.com/udecode/plate/commit/945c6c4a140b136641cc6c8d9cb819127b360adc) –

  - Separate multi-block comment excerpts with `·` in `BaseCommentsPlugin.api.begin()` and `fromDocxComments()` instead of concatenating sibling block text directly.

- [`e850a4ceb9412dd5b9346d1d42ed314b87d3ce40`](https://github.com/udecode/plate/commit/e850a4ceb9412dd5b9346d1d42ed314b87d3ce40) – Add `storage: 'crdt'` option (`CommentStorageMode`) to `BaseCommentsPlugin` and `CommentsPlugin` to persist and sync comment threads, replies, resolve state, app data, and quote-verified anchors natively over `platejs/sync` while keeping `storage: 'external'` as the default.

- [`f4e228886db0797149188c3006521ff611ab6992`](https://github.com/udecode/plate/commit/f4e228886db0797149188c3006521ff611ab6992) –

  - Fix typing slowdown in large documents with CRDT comments: refreshing a comment anchor after an edit now reads only the blocks around the comment.
  - Fix unresolved comments re-checking their block on every keystroke while their quoted text is still missing.
  - Fix every keystroke next to a CRDT comment syncing a rewritten comment record to all peers when the comment's anchor still resolves to the same text.

- [`ffbbfd0dd4c445904908d5981c468f252530a1eb`](https://github.com/udecode/plate/commit/ffbbfd0dd4c445904908d5981c468f252530a1eb) – Keep comments in a `CommentStore` outside of the document. Comments stay out of document undo, and people who may only read a document can comment on it.

  - Add `store` and `actorId` to `CommentsPlugin`, with `memoryComments`, `memoryFeed`, `remoteComments` (writes offline and sends each command once) and `createEncryptedCommentStore` (a relay that cannot read them)
  - Add `reduceComment`, `isCommentCommand`, `hashComment` and `advanceCommentContext` to decide about a command on a server without an editor
  - Add `commentsReact`, `commentsUnreact`, `commentsRetarget` and `commentsStore`
  - Add the attachment states `detached` and `waiting`, and `isPartial`, to `commentsAttachment`
  - Add `syncOrder` and the type `RoomStore` to `platejs/sync`, and `cutOverRoom` to `platejs/sync/server`
  - Cover only the letters that a comment was made on. Text typed at its edge or in the middle stays out of it, and undo brings back a comment whose text was deleted
  - Move a comment with text that is cut and pasted in the same editor
  - Write Word comment reactions in the format that Word specifies, and read them into `message.reactions`. Two people with one name stay two people
  - Keep a Word comment on a place without text where it is
  - Remove `mutate`, `storage`, `history` and `initialState` from `CommentsPlugin`, the type `CommentsPluginViewState`, and `commentsApplyRemote`, `commentsDiscardOrphan`, `parseCommentCommand`, `decideCommentCommand`, `bindSyncCommentUpdates`, `broadcastCommentUpdate` and `parseCommentSyncPayload`
  - Remove `authoredThreads`, `authoredThread`, `authoredThreadRange`, `authoredComment`, `authoredReply`, `authoredEditComment`, `authoredDeleteComment`, `authoredResolve` and `useAuthoredThreads`. Use `platejs/comments` with a `{ type: 'change', id }` target for a comment on a suggestion

  **Migration:** Pass saved comments as an option, and replace `mutate` and `commentsApplyRemote` with a `store`:

  ```tsx
  CommentsPlugin.configure({ initialComments: { anchors, threads } });
  CommentsPlugin.configure({
    actorId: principal.actor,
    store: remoteComments(server, principal),
  });
  ```

  Read the ID of a new thread from the result of `commentsCreateThread`, which takes no `id`. Read reactions from `message.reactions` and not from `message.data.reactions`. Name another author with `userId` on the action, as in `commentsReply(editor, threadId, body, { userId: 'ai' })`.

  A sync room that holds comments in its document opens as before with `LegacyCommentsPlugin` from `platejs/migrations` beside `CommentsPlugin`. Move them out once, and then remove that plugin:

  ```ts
  await cutOverRoom({ plugins, retired: legacyComments, room, save, store });
  ```

- [`c9ecf13759fd64cc24d42c533f26f8aa3208a12d`](https://github.com/udecode/plate/commit/c9ecf13759fd64cc24d42c533f26f8aa3208a12d) –

  - Publish comment anchor, orphan, and CRDT thread updates once per editor commit instead of firing intermediate notifications before reconciliation completes.
  - Preserve CRDT comment anchor convergence across unresolved hydration, anchor detachment, and failed live re-anchors.

- [`104ec8e75f56101f32f1179fb4baae895fa9b94c`](https://github.com/udecode/plate/commit/104ec8e75f56101f32f1179fb4baae895fa9b94c) – Export `useActiveCommentIds`, `usePendingComment`, `useCommentThread`, and `useOpenCommentThreadIds` from `platejs/comments/react`, retain unchanged `useCommentThreadIndex` map references across range edits, and activate newly created comment threads atomically on `api.create()` composer handoff.

- [`482cabd9e2689af926a041e60c65b2812c76a44d`](https://github.com/udecode/plate/commit/482cabd9e2689af926a041e60c65b2812c76a44d) – Keep range comments attached across suggested block and table row moves (in previews and on accept/reject) and recover moved or re-identified anchors with fuzzy `TextQuoteSelector` relocation.

- [`76cb641740198961c01f3795c47a4da8d9f4cfc0`](https://github.com/udecode/plate/commit/76cb641740198961c01f3795c47a4da8d9f4cfc0) – Avoid Web Crypto randomness during read-only comment lookups and runtime initialization so editors with `CommentsPlugin` prerender cleanly under Next.js Cache Components

- [`b6185f242b1d0c39e1c3126f8e3ffee391ad4cad`](https://github.com/udecode/plate/commit/b6185f242b1d0c39e1c3126f8e3ffee391ad4cad) –

  - Widen `compileEditor` `plugins` to accept `RuntimePluginReference[]` and initialize host `userId` and model accessors during schema compilation to match `createEditor`.

- [`2e533f7dbfed76360f15ca2ef9d2f1ec7f735989`](https://github.com/udecode/plate/commit/2e533f7dbfed76360f15ca2ef9d2f1ec7f735989) –

  - Validate `lossPolicy`, `projection`, parse `limits`, options objects, detached `plugins` arrays, `importDocx` `ArrayBuffer`/`Blob` sources, `parsePlaceholders` string `tag`, and `editor.api.markdown.stream()` `mode`/`incompleteLinks` upfront before plugin compilation, browser DOM lookup, `signal.aborted`, or document assertion
  - Accept root-scoped `propose-only` `EditorView` instances cleanly across `exportDocx`, HTML, Markdown, Plain Text, and `renderStaticHtml`, and validate `renderStaticHtml` options, forbidden `props`, and `projection` before reading editor state
  - Block resource-bearing CSS `url(...)` inside `serializeHtml` style objects, write trimmed URLs from `decideHtmlAttribute`, and preserve admitted MathML elements during post-`prepareDocument` HTML sanitization
  - Project editor state during `editor.api.markdown.serialize()` so serializer callbacks observe the requested document and authored projection
  - Enforce `maxBytes` on untrimmed input in `editor.api.markdown.parseInline()` and inline `editor.api.markdown.stream()`, and validate both preview and final inline output against the editor schema (`markdown-schema-invalid`)
  - Avoid false `named-root` omission warnings when `exportDocx` reuses an exact retained DOCX source
  - Unwrap malformed navigation URLs, trim link URLs before custom link decoders run, and omit raw unsafe URLs from diagnostic messages during `importDocx`
  - Narrow `WordPastePlugin` Office-HTML marker detection so non-Office HTML containing `"mso"` substrings skips `DOMParser`
  - Compare Markdown default property values structurally in property-omission diagnostics

- [`f63322364ea4d0ef1664dbe1ab544c9e98bc17b3`](https://github.com/udecode/plate/commit/f63322364ea4d0ef1664dbe1ab544c9e98bc17b3) – Fix `CopilotPlugin` `acceptNextWord` to advance the ghost text anchor past newly inserted rich inline leaves.

- [`0203ca11c0e7dc8695b3a433bed19c610b388bee`](https://github.com/udecode/plate/commit/0203ca11c0e7dc8695b3a433bed19c610b388bee) – Cancel pending debounced `CopilotPlugin` auto-triggers when typing or selection moves before the debounce delay elapses.

- [`59d2bf72a61730cd90df8ac15d36e4408541a0a3`](https://github.com/udecode/plate/commit/59d2bf72a61730cd90df8ac15d36e4408541a0a3) – Add in-process `completeOptions.complete` callback support to `CopilotPlugin` (`platejs/ai/react`) for sync, async, and `AsyncIterable<string>` completions alongside HTTP `api` transport.

- [`fd0987d4683511849096fe346b96935b232b85f9`](https://github.com/udecode/plate/commit/fd0987d4683511849096fe346b96935b232b85f9) – Split core history, focus, and selection helpers into leaf modules so multi-chunk bundlers tree-shake the editor runtime from shell bundles

- [`31ff88051d6af377aabe87bf8cd2d75b853a8e7f`](https://github.com/udecode/plate/commit/31ff88051d6af377aabe87bf8cd2d75b853a8e7f) – Remove `platejs/excalidraw` and `platejs/excalidraw/react` in favor of `platejs/board`, and convert legacy v53 `excalidraw` drawings in `migrateV54`

  - Remove the `platejs/excalidraw` and `platejs/excalidraw/react` entrypoints, the `@excalidraw/excalidraw` optional peer dependency, and `PLUGINS.excalidraw` (replaced by `PLUGINS.board`).
  - Convert legacy v53 `excalidraw` elements on a best-effort basis to `board` blocks with an exclusive `shapes` content root inside `migrateV54` whenever the target schema installs `BaseBoardPlugin` and does not declare a custom `excalidraw` element (rotation angles, unsupported element types such as embeds/iframes, and schema-rejected image URLs such as SVG data URLs are dropped).

  **Migration:** Replace `platejs/excalidraw` and `platejs/excalidraw/react` with `platejs/board` and `platejs/board/react`, and run `migrateDocument` with `migrateV54` on stored v53 documents. Apps that keep Excalidraw's file format can define a custom `excalidraw` void element plugin, which `migrateV54` leaves untouched.

- [`03dbbb410139c6170f5f0a7f72179a53503c7682`](https://github.com/udecode/plate/commit/03dbbb410139c6170f5f0a7f72179a53503c7682) – Fix `useMemoryDatabase` crashing when a database block renders in a lens view, such as a live deck slide

- [`74f36c106a25cf02da959e609e790326eb041670`](https://github.com/udecode/plate/commit/74f36c106a25cf02da959e609e790326eb041670) –

  - Compute the formulas of `platejs/labs/workspace/supertags` in exact decimals: `0.1 + 0.2` is `0.3`, `round(1.005, 2)` is `1.01`, and `round(-2.5, 0)` is `-3`, because ties round away from zero. `formatted` keeps every digit. `value` and the numbers of supertag front matter stay JavaScript numbers, which round whole numbers above 2^53
  - Allow deeper parentheses and function calls in supertag formulas, join text with `+`, and count numeric text and `true` as numbers in function arguments, so `sum(4, "2", true)` is `7`. An aggregate over a supertag, such as `sum(#deal.amount)`, still adds only the values that are numbers
  - Return `#BUDGET!` from record formulas, and `limit-exceeded` from supertag formulas, when a result reaches 10^26
  - Refuse XLSX export with `tableio-budget-exceeded` when a relational workspace is over budget or any evaluated cell holds `#BUDGET!`, while keeping single-cell decimal overflows local so other portal rows stay visible
  - Read folded `>` text, lists over several lines and nested lists in the front matter of `platejs/database/records`, and keep an indented `---` or `...` as a part of its text
  - Keep `#deal` as text in the front matter of `platejs/database/records` wherever a value or a list item starts with it
  - Stop counting a front matter map such as `{kind: decimal, value: "12"}` as a number in `platejs/database/records`
  - Read supertag front matter and `.base` views as YAML 1.2, with trailing comments and with `|` and `>` text

    **Migration:** Put a space after each colon, and put quotes around digits that are text:

    ```yaml
    tags: [#deal]
    amount: 12 # net
    code: "007"
    ```

  - Refuse supertag front matter that puts several tags in one text, such as `tags: task, #deal` or `tags: task, deal`, so that the restricted fields of a tag cannot show. `platejs/database/records` still reads such a text as a plain property, without any tag

    **Migration:** Write the tags as a list:

    ```yaml
    tags: [task, deal]
    ```

  - Keep every column of a CSV or XLSX file when a repeated header gets the name of another one: `Price,Price,Price (2)` is read as `Price`, `Price (3)` and `Price (2)`
  - Keep the non-public fields of an invalid supertag schema out of search text
  - Stop a chain of row automations with `rule-cycle-detected` as soon as a rule comes back, also through another row
  - Keep `lastEditedBy` when a system actor answers an update request

- [`950bb132f7fc07d4e9abd77c960a5c9e4f965631`](https://github.com/udecode/plate/commit/950bb132f7fc07d4e9abd77c960a5c9e4f965631) – Harden `platejs/database` runtime, history, and view hooks, and remove internal runtime plumbing exports (`createDatabaseAutoUpdateController`, `appendRows`, `applyRowValues`, `writeTooBig`, `invertSchemaChange`, `labelForSchemaChange`, snapshot view/row mutation helpers, and history key/timeout constants) from the `platejs/database` barrel.

  **Migration:** Replace direct `createDatabaseAutoUpdateController` calls with `createDatabaseRuntime({ autofill })`.

- [`1b4a57a033833162bc66e04a8449c1c2a89b697d`](https://github.com/udecode/plate/commit/1b4a57a033833162bc66e04a8449c1c2a89b697d) –

  - Unify `platejs/database` onto one `RecordSource` core (`createDocRecordSource`, `createExternalRecordSource`, `createMemoryRecordSource`), one `DatabasePlugin` (removing the duplicate `platejs/database/react` plugin override), columnar `createViews` / `useDatabaseView`, exact decimal aggregates, and per-row `orderToken` move safety
  - Add pending-action reservations (`reserve`) to `createHistoryCoordinator` in `platejs/history`, replacing `databaseHistory`
  - Enforce non-empty branded `DatabaseId` in `databaseInsert` and transaction record budgets via `DatabasePlugin`

  **Migration:** Import `DatabasePlugin` from `platejs/database` and wrap database views in `<DatabaseProvider host={host}>` from `platejs/database/react`:

  ```tsx
  import { DatabasePlugin } from 'platejs/database';
  import { DatabaseProvider } from 'platejs/database/react';
  ```

- [`3bb79f0df79e819e2bf25e38eb26c8e7c0f9596e`](https://github.com/udecode/plate/commit/3bb79f0df79e819e2bf25e38eb26c8e7c0f9596e) –

  - Fix `useDatabaseView` to filter and sort rows via `applyViewQuery` and seed new rows from active filter defaults via `defaultRowValuesForFilters`.
  - Fix table column handle drag reordering to delegate to `tableMoveColumn` so rows containing merged cells move in lockstep without corrupting column alignment.

- [`baafbc121151c560c2ffe78877187f492bf36c24`](https://github.com/udecode/plate/commit/baafbc121151c560c2ffe78877187f492bf36c24) – Fix `useDatabaseView().addNewRow` to generate 16-character base58 row IDs with `createDatabaseKey()` instead of non-base58 local keys rejected by `isDatabaseNewRowId`.

- [`23f7a08364c5f43e3a5b9719b28533d33304c4eb`](https://github.com/udecode/plate/commit/23f7a08364c5f43e3a5b9719b28533d33304c4eb) – Cancel browser text `dragstart` during desktop drag selection started outside an existing selection so press-and-hold delays do not hijack text selection into drag-and-drop

- [`29cae86e9540aa152e3bb7d704138da5ed73fff9`](https://github.com/udecode/plate/commit/29cae86e9540aa152e3bb7d704138da5ed73fff9) – Keep emoji and combining marks intact when comparing documents and proposing text changes. Copy block hunks so later edits to the source documents leave them unchanged.

- [`9ca43f63f5aafc65a1361fb5b9b171dbc0437c5b`](https://github.com/udecode/plate/commit/9ca43f63f5aafc65a1361fb5b9b171dbc0437c5b) – Diff decimal percentages and currency amounts as whole numeric tokens in document comparisons.

- [`c0ab39d8a07db8dbab3e0cd0b140c208a09ecfb9`](https://github.com/udecode/plate/commit/c0ab39d8a07db8dbab3e0cd0b140c208a09ecfb9) –

  - Upgrade object-selected blocks to block selection mode when `selectBlocks` is called in `DndPlugin`
  - Deliver `EditorContent` `dragleave`, `dragover`, and `drop` events over React-portaled blocks via native DOM fallback while preserving React drag-event propagation for editable targets

- [`3413012f2fd4ab344ce30a51895e2814e1dbce44`](https://github.com/udecode/plate/commit/3413012f2fd4ab344ce30a51895e2814e1dbce44) – Allow copying a block onto its own edge via `transfer.copy` and copy-modifier drag.

- [`9385cfd21b564481e2c9493a7d5f5d2f94d187e7`](https://github.com/udecode/plate/commit/9385cfd21b564481e2c9493a7d5f5d2f94d187e7) –

  - Collapse cross-editor non-void block drop selection inside the single transfer commit (`onDropResult` now observes the landed caret while `outcome.at` stays the landed `NodeSelection`), consolidate `drag-session` document state into one record, and unify Editable `onDragEnter`/`onDragLeave` under `useRuntimeDragEvents`.
  - Fix `checkTransfer` hover parity for schema-`readOnly` and void targets (preserving authored Suggesting-mode struck-content redirects) and include root scroll and border offsets in `Editable` drop-cursor positioning.
  - Remove dead/internal and redundant context exports from `platejs/dnd` (`readBlockSnippet`, `countBlocksText`) and `platejs/dnd/react` (`useDndGutterPosition`, `useDndBlockHover`, `writeDndGutterTop`, `DndTableSelectionProvider`, `useDndTableCellSelection`, `attachDragImage`, `readVisibleEditorRect`, `clearExternalDrop`).

- [`1c392439cf838d57b5f8a313b1f0caeea350a985`](https://github.com/udecode/plate/commit/1c392439cf838d57b5f8a313b1f0caeea350a985) – Ignore unsupported custom widget drags over void blocks in `handleDragOverTextRich` and clear void drop cursors in capture-phase `drop` and `dragend` listeners so child `stopPropagation()` cannot leave a stuck drop line.

- [`5f5f2ff72d7aa033f9acf00b86f7b6719e5c66a8`](https://github.com/udecode/plate/commit/5f5f2ff72d7aa033f9acf00b86f7b6719e5c66a8) –

  - Forward `schema.roots` in `definePlugin` (`PluginSchemaDeclaration`) so plugins can declare closed-schema named secondary document roots alongside element-owned `contentRoots`.
  - Add optional `enabled` and `matchRoot` props to `PaginationContentProps` in `platejs/pagination/react` so multi-root documents can paginate matched named roots (such as document tabs) with zero-remount Pageless/Paged toggling while keeping unmatched sub-roots unpaginated.

- [`f845b19c80122ec8c59a8f6e0425950f62c5933d`](https://github.com/udecode/plate/commit/f845b19c80122ec8c59a8f6e0425950f62c5933d) –

  - Cut `platejs/docx/import` and `platejs/docx/export` bundle sizes by over 50% by removing barrel leaks and unifying `WordPastePlugin` onto `HtmlPlugin` and a shared ZIP/CRC-32 layer
  - Harden `WordPastePlugin` against cross-origin and control-character `blob:` URLs, CSS `url()` table injections, unsafe `V:IMAGEDATA` sources, and unbounded RTF/DOM inputs while honoring custom plugin HTML codecs, `<pre>` code blocks, and CSS color/background resets
  - Fix DOCX import/export XML NCName and declaration validation, case-insensitive OPC part lookups, `blob:sha256` URIs, `customXml` review-record verification, header/footer error propagation, comment/footnote table shading, `table.colSizes`, mention/footnote mappings, deterministic media filenames, and ID seeding

- [`c1ec9d2ed233c205ea61e4d7fe3d97a9e3fbb045`](https://github.com/udecode/plate/commit/c1ec9d2ed233c205ea61e4d7fe3d97a9e3fbb045) –

  - Fix retained-source `exportDocx` dropping tracked-change review metadata when merging into alternate-prefix `fontTable.xml`, `numbering.xml`, or `styles.xml` parts
  - Fix retained-source `exportDocx` returning unchanged source bytes when `getAuthor` swaps display names between tracked-change authors
  - Fix paragraph spacing and indent tracked-change revisions losing previous values during DOCX export

- [`18a767638c7a1423a2ed5370378ff85eb98a3ed8`](https://github.com/udecode/plate/commit/18a767638c7a1423a2ed5370378ff85eb98a3ed8) –

  - Fix DOCX review round-trips dropping review bindings for custom-labeled or multi-level `listLevels` lists and fractional paragraph indents, spacing, or tab stops
  - Fix strict DOCX import rejecting header text watermarks (`PowerPlusWaterMarkObject`) as unsupported drawings
  - Preserve continuous list numbering for id-less reviewed lists across unedited siblings on DOCX import
  - Report a `property-dropped` (`tab-stops`) diagnostic when importing Word tab stops without `BaseIndentPlugin`

- [`0e9bd172b2101466d65bd1556ae4d5939d99ec75`](https://github.com/udecode/plate/commit/0e9bd172b2101466d65bd1556ae4d5939d99ec75) –

  - Admit real Microsoft Word for Mac `0xa220` zero-padded ZIP growth hints, Central-Directory-verified bit-3 data descriptors, canonical Transitional and Strict passive OOXML namespaces, allowlisted Word fields, and XML-only charts and SmartArt under `importDocx(..., { retainSource: true })` while keeping `word/embeddings/*` and active payloads refused.
  - Preserve untouched Word body units, custom paragraph styles and legal numbering on in-place edited clauses, `styles.xml`, `theme1.xml`, `numbering.xml`, `settings.xml`, `fontTable.xml`, multi-section headers and footers, and surviving `endnotes.xml` entries when exporting edits with a retained Transitional `DocxSource`, while enforcing non-review disclosure checks on `accepted` and `proposed` exports.
  - Add optional symmetric `getAuthor` (sharing `DocxCommentAuthor`) to `exportDocx` and `importDocx` so tracked changes display human author names in Word and verify back to canonical user IDs on re-import without trusting `word/people.xml`.
  - Round-trip multiple Word table row revisions (`w:trPr/w:ins`, `w:trPr/w:del`), contiguous whole-column revisions (`w:cellIns`, `w:cellDel`, `w:tblGridChange`), non-crossing row revisions in merged tables, cell vertical alignment (`w:vAlign`), and table, row, and cell property revisions (`w:tblPrChange`, `w:trPrChange`, `w:tcPrChange`, and standalone `w:tblGridChange`) across `exportDocx` and `importDocx`.
  - Round-trip editable Word dynamic fields (`PAGE`, `NUMPAGES`, `REF`, `MERGEFIELD`, `DATE`, `SEQ`) through `BaseFieldPlugin` (`wordInstruction`), body and comment `@mentions` through `BaseMentionPlugin` (using native `mailto:` hyperlinks in `word/comments.xml` for Word 365 Modern Comments compatibility), and `w16cex` comment reactions (`DocxComment.reactions` in `word/commentsExtensible.xml`).
  - Export headless `BasePaginationPlugin` from `platejs/pagination` and unify `BasePaginationPlugin`/`PaginationPlugin` `layout.page` multi-section page settings (`orientation`, `customSize`, `columns`, `sections`, `differentFirstPage`, `differentOddEven`) and editable `header:*`/`footer:*` named roots with `exportDocx` and `importDocx`, supporting tracked changes, comments, and dynamic fields inside headers and footers.

- [`09cfd32585e60b5c1f99f40b867483cdee702b1b`](https://github.com/udecode/plate/commit/09cfd32585e60b5c1f99f40b867483cdee702b1b) –

  - Check only the changed elements in `MediaGuardPlugin`, so a document that came with a refused URL can be edited
  - Write Markdown once for all the edits before the next queued microtask in an uncontrolled `useMarkdownSpanSession`. Its `onChange` runs in that microtask, or sooner when the hook renders, unmounts or gets `setMarkdown`. With `value`, `onChange` still runs inside each edit

- [`d89a2e206a29e27b27b7cc0190560f9ea9367d75`](https://github.com/udecode/plate/commit/d89a2e206a29e27b27b7cc0190560f9ea9367d75) –

  - Prevent `OverridePlugin` from deleting empty read-only blocks beside selectable block voids on Backspace/Delete
  - Fall through instead of swallowing Enter/Backspace when a `rules` `lift` action produces no change

- [`ed4c1087486c5ad9cd32e1ebde49ee7f30fdf570`](https://github.com/udecode/plate/commit/ed4c1087486c5ad9cd32e1ebde49ee7f30fdf570) –

  - Unify `CreateEditorOptions` across `platejs/core`, `platejs`, and `platejs/react` to one non-generic 10-key closed interface (`id`, `initialSelection`, `initialValue`, `lifecycleErrorSink`, `maxLength`, `plugins`, `readOnly`, `schema`, `unknownRecords`, `userId`) and refuse unknown own or inherited keys with a `TypeError` without invoking getters.
  - Remove unlisted `value`, `selection`, `history`, `session`, internal preset options, `EditorWithPlugins`, React `[key: string]: unknown`, and legacy React navigation-feedback switches from `createEditor` and `useCreateEditor`.
  - Preserve non-enumerable options and class `#private` getters, enforce single-read option extraction, resolve fallback default plugins after plugin `build()`, and apply document validation and persisted-envelope selection to callback `initialValue`.

- [`2cfdf795633ed69c19c42317f313035915ada4ff`](https://github.com/udecode/plate/commit/2cfdf795633ed69c19c42317f313035915ada4ff) –

  - Add `useEditorOverlay` and `useEditorOverlayOpen` in `platejs/react`, syncing `data-editor-overlay-open="true"` on the active mounted editor root so block hover chrome and tooltips suppress automatically while editor overlays are open.

- [`71ea10665cca8ab3cd5c3d78fc855019dc9a15bf`](https://github.com/udecode/plate/commit/71ea10665cca8ab3cd5c3d78fc855019dc9a15bf) – Align EmailPress Bento cards to equal height, fix email masthead divider spacing, complete dark-mode email borders and badges, and match Web Page CTA alignment and accent card styling

- [`1d84696e74caf9992f918f49d90e2b85b02b1bed`](https://github.com/udecode/plate/commit/1d84696e74caf9992f918f49d90e2b85b02b1bed) –

  - Add a detached `exportDocx(document, { plugins, projection, ... })` overload for server and worker DOCX export without creating an editor, and type `DocxEncodeContext['readPlugin']` as nullable with `key(node?)` support
  - Add `plainText` format mappings for `BaseMediaEmbedPlugin`, `BaseDatePlugin`, `BaseFootnotePlugin`, and `BaseFootnoteDefinitionPlugin`

- [`f3bafb7ffb8407c537002e5bde0740bad6e07837`](https://github.com/udecode/plate/commit/f3bafb7ffb8407c537002e5bde0740bad6e07837) –

  - Add standalone tree-shakeable external JSON importers (`importTiptap`, `importProseMirror`, `importLexical`, `importBlockNote`, `importQuillDelta`, `importEditorJs`, `importSlate`) and `detectDocumentFormat` to `platejs/migrations` with located loss diagnostics, custom node/mark mappers, and URL/prototype/depth/node safety bounds.
  - Mark `platejs/migrations` as edge-safe with zero external runtime dependencies.

- [`9672a7c8969776bba80802179be4f6ddfaa9e31c`](https://github.com/udecode/plate/commit/9672a7c8969776bba80802179be4f6ddfaa9e31c) – Add the `initials` field kind and structural field-preservation helpers (`extractFieldManifest`, `assertPreservedFieldIds`, `FieldManifestEntry`, and `FieldPreservationViolation`) to `platejs/field`.

- [`9a06fab0704e567ec5010517230fcc8facd499b6`](https://github.com/udecode/plate/commit/9a06fab0704e567ec5010517230fcc8facd499b6) – Fix `BaseFindPlugin` match visibility checks to resolve top-level block hosts in each match's own root instead of the calling view's root, preventing Find from skipping nested-root and culled or virtualized board matches.

- [`606e148dbfa0ffb93b94a8dd227e6672b96bc1d7`](https://github.com/udecode/plate/commit/606e148dbfa0ffb93b94a8dd227e6672b96bc1d7) – Fall back to plain text when Workspace AI block Markdown serialization throws on a malformed node.

- [`e999a65efee68370225fd59ae0397f6973dcb927`](https://github.com/udecode/plate/commit/e999a65efee68370225fd59ae0397f6973dcb927) – Fix AI suggestion overlay caching to record live proposal revisions instead of assuming revision `1`, avoiding redundant full-document replays on subsequent reads.

- [`0802a646dea4ed391bad63828890c32498452205`](https://github.com/udecode/plate/commit/0802a646dea4ed391bad63828890c32498452205) – Fix `useAnchorGeometryFrame` to resolve node, path, and named anchor targets, project relative to `containerRef`, and deliver zero-re-render geometry callbacks

- [`3e8add4ac055541d83893fe76a75311febc0a1ee`](https://github.com/udecode/plate/commit/3e8add4ac055541d83893fe76a75311febc0a1ee) – Fix APA 7th, Chicago, IEEE, and Bluebook citation formatting: emit structured italic spans (`parts`), sentence-case APA titles, alphabetical APA grouped citations, proper multi-author rules (`et al.` / `and` / `&`), Bluebook `§` section locators, and legal case bibliography formatting across all four styles.

- [`7fa57ca61d44d9fcb7009e824d84b0557aebd779`](https://github.com/udecode/plate/commit/7fa57ca61d44d9fcb7009e824d84b0557aebd779) –

  - Keep native browser typing and combobox triggers active through DOM commit ticks so slash menus and input rules fire reliably
  - Hydrate `AuthoredPlugin.configure({ saved })` before `mount()` when `authoredEditor(editor)` reads during React render
  - Preserve marks and visible link text when `LinkRules.autolink` wraps typed URLs
  - Resolve nested draggable blocks in keyboard move commands instead of assuming top-level depth
  - Accept an optional `viewEditor` prop on `WorkspaceEditorShell` so hosted workspaces can pass `authoredEditor(editor)` to `EditorRoot` while keeping sync and save hooks on the base editor

- [`7dffa35c823dec62763f17c94b5d52b9c81560d6`](https://github.com/udecode/plate/commit/7dffa35c823dec62763f17c94b5d52b9c81560d6) – Fix astral Unicode symbol flanking in Markdown serialization on Node 26, accept lazy `children` getters in `migrateDocument`, and decouple `openEditor` from `platejs/sync`.

- [`f5d6de8e6a23ab99f13749d35de693d9a86049ee`](https://github.com/udecode/plate/commit/f5d6de8e6a23ab99f13749d35de693d9a86049ee) – Use a `^3.2.3` range for `csstype` and allow `diff-match-patch-ts` v1 and v2 as optional peers to prevent duplicate type installs and npm `ERESOLVE` conflicts.

- [`5f558f81e9e5850e547b377ec4cb1e855dbaa2c3`](https://github.com/udecode/plate/commit/5f558f81e9e5850e547b377ec4cb1e855dbaa2c3) – Fix `CodeBlockPlugin` `Shift+Tab` losing focus on unindented lines and `Enter` converting leading tab indentation to spaces.

- [`2a1f92da1253c92d221af6834f750750085b27c6`](https://github.com/udecode/plate/commit/2a1f92da1253c92d221af6834f750750085b27c6) –

  - Fix typing after inline code (`Mod+E`) before trailing text so the caret stays inside editable text instead of landing in a non-editable boundary spacer.
  - Fix Backspace at the start of a paragraph below an empty heading to remove the empty heading instead of merging the paragraph into it.
  - Preserve required schema prefix blocks (such as forced-layout titles) when deleting backward or forward across an empty prefix slot so following content merges into the prefix block instead of recreating an empty one.

- [`4b4a0b5a178aaf56fb93bf0d46898f241e56c745`](https://github.com/udecode/plate/commit/4b4a0b5a178aaf56fb93bf0d46898f241e56c745) – Upgrade default linear history when `BaseCommentsPlugin` is installed so comment creation and resolution undo and redo without an explicit `HistoryPlugin`, and skip redundant view-state `Editable` re-renders on scoped views when read-only and preview state are unchanged.

- [`5f7e96fa0621f0637d5771e9d980cc3e247bbd07`](https://github.com/udecode/plate/commit/5f7e96fa0621f0637d5771e9d980cc3e247bbd07) – Fix multi-block comment anchors detaching when text edits modify an interior block

- [`d751dff7101e6cebf2f893a4b06f2213bd5b8829`](https://github.com/udecode/plate/commit/d751dff7101e6cebf2f893a4b06f2213bd5b8829) –

  - Fix nested-root comments losing presentation activation, colliding on pending comment IDs across views, and keeping a child root on derived main views.
  - Fix comment anchors on positional `fill.*` blocks becoming unavailable after cut-paste undo and redo.

- [`4a8527bf8eba33f998cc2400d8a7e02af6be3c8f`](https://github.com/udecode/plate/commit/4a8527bf8eba33f998cc2400d8a7e02af6be3c8f) – Fix Copilot ghost text, Tab acceptance, and keyboard triggers when the editor is wrapped with `authoredEditor`.

- [`6b9caf2db58bceb0370ccf304dd43b8eabaa80c3`](https://github.com/udecode/plate/commit/6b9caf2db58bceb0370ccf304dd43b8eabaa80c3) –

  - Fix `CopilotPlugin` view-scoped transaction state so `Escape` and `Tab` keep working after accepting or dismissing an earlier completion
  - Fix `useFocusedLast` inside nested content-root caret slots so popovers like `AIMenu` mount when a nested root holds focus
  - Allow horizontal arrow, `Home`, and `End` keys without `Shift` to collapse an expanded selection inside a set content root

- [`cc449ca4f02ff8476063f224203bd8661097eb15`](https://github.com/udecode/plate/commit/cc449ca4f02ff8476063f224203bd8661097eb15) –

  - Fix `CopilotPlugin` inline acceptance leaking preceding marks across accepted inline elements and onto plain words so subsequent plain type-ahead advances ghost text cleanly

- [`9c35eae123105fc2e012dc0d8c44180be6ceea46`](https://github.com/udecode/plate/commit/9c35eae123105fc2e012dc0d8c44180be6ceea46) – Fix `CopilotPlugin` type-ahead dismissing active suggestions when `AuthoredPlugin` or another read-projection capability wraps transactions.

- [`24f9ff801c0cd5c4fbb61977a8078b72e7b74f3f`](https://github.com/udecode/plate/commit/24f9ff801c0cd5c4fbb61977a8078b72e7b74f3f) – Fix border schema root rules, property validation kind hints, `nodesSplit` location typing, and teardown surface reads during `editor.destroy()`.

- [`030dd8d9fc041ebf2ba1faf05d8ef050bc6c9225`](https://github.com/udecode/plate/commit/030dd8d9fc041ebf2ba1faf05d8ef050bc6c9225) – Fix transaction key persistence for live nodes, first-tx view caret actor tracking, unkeyed `injectFacet` rendering across prototype-cloned blocks, and `BlindRelayRoomHost` payload validation and delete error wording

- [`38e69f1ff23848d19536de38a4afe01c2cdc9d48`](https://github.com/udecode/plate/commit/38e69f1ff23848d19536de38a4afe01c2cdc9d48) – Fix persistent `CountOrderTree` index/id-map invalidation across dry-runs and rollbacks, plain-text leaf inject classification, `initialSelection: null` handling, single-write runtime style patching on virtual slots, and live `scrollContainer` resolution in `mountEditor`.

- [`a8922098dfa1f1391f9dbe026ff74b9b178c5e90`](https://github.com/udecode/plate/commit/a8922098dfa1f1391f9dbe026ff74b9b178c5e90) –

  - Hide viewport-culled widget hosts in `PlateView` and skip them in portal readiness checks so off-screen board shapes never leak unpositioned text at the board origin.
  - Subscribe `useEditorHistory` to editor view-state changes so `canUndo` and `canRedo` stay accurate after toggling `readOnly` on and off.

- [`b56e662f616acce1def5dc247cc2ea99f948bcb5`](https://github.com/udecode/plate/commit/b56e662f616acce1def5dc247cc2ea99f948bcb5) – Preserve append order for rapid inserts on an empty database when hosts renumber rows with `rankKey`.

- [`d1891650cc90c4ee8030a3aefdca3cfcf1ac0afa`](https://github.com/udecode/plate/commit/d1891650cc90c4ee8030a3aefdca3cfcf1ac0afa) – Prevent decorator block refreshes from stealing focus from nested inputs and non-editable controls inside the editor

- [`0c153ae80e270141b087a82720930b0563a4a180`](https://github.com/udecode/plate/commit/0c153ae80e270141b087a82720930b0563a4a180) – Fix cross-block sibling deletes to emit `joinNodes` so concurrent collaborative edits and merge undo preserve peer text

- [`3d092fcfe2ad80e8676be6e59161cb4b42e7a3c6`](https://github.com/udecode/plate/commit/3d092fcfe2ad80e8676be6e59161cb4b42e7a3c6) –

  - Keep backward `Delete` on an expanded full-block selection after a collapsed `details` block outside the collapsed body when `at` matches the active selection.
  - Pass `adjusted: true` to `nodesMove` in the DnD runtime so pre-shifted drops into nested containers (tables, columns, details) are not double-shifted.

- [`27f3fb017e26469c18c3e25dd604a2c46439647d`](https://github.com/udecode/plate/commit/27f3fb017e26469c18c3e25dd604a2c46439647d) – Collapse fragmented sentence rewrites into one whole-sentence deletion and insertion in `diffWords` and shift leading boundary whitespace off edited spans to prevent wrapped line slivers.

- [`ebb3b20354a0af2e63341188cb993bf9e0067a67`](https://github.com/udecode/plate/commit/ebb3b20354a0af2e63341188cb993bf9e0067a67) –

  - Default `editor.api.dom.focus()` to `preventScroll: true` so returning focus to a scrolled editor preserves scroll position unless `{ preventScroll: false }` is passed
  - Forward direct `EditorContainer` focus from outside into its editable content so Firefox `Tab` navigation does not stop on scrollable editor containers

- [`c16a8edd9b848584a20325bb0069c4b5adf00c18`](https://github.com/udecode/plate/commit/c16a8edd9b848584a20325bb0069c4b5adf00c18) – Skip untracked non-editor siblings when resolving root block elements during in-place DOM updates so prepending external elements inside `Editable` does not shift block indices or drop inline annotations.

- [`a1cb2eace5167295df027c8c9d3b98d4cd71d835`](https://github.com/udecode/plate/commit/a1cb2eace5167295df027c8c9d3b98d4cd71d835) –

  - Cascade `scrollTargetIntoView` across outer scrollable ancestors and `window` instead of stopping at the nearest container
  - Reject disallowed child schemas and `nodeWriteVeto`-protected blocks such as boards when wrapping in a blockquote

- [`059f6bbd130b6ab736156aad8e2cb846eac2d9de`](https://github.com/udecode/plate/commit/059f6bbd130b6ab736156aad8e2cb846eac2d9de) –

  - Fix cross-bucket shortcut priority ordering across `Mod`/`Ctrl`/`Meta` and space aliases, and align `pluginShortcuts` with `compileKeymap`
  - Gate `domEventFacet` handlers in `PlateView` and nested roots across `readOnly`, `AuthoredPlugin` preview views, and block-read-only lenses, and type `editOnlyFacet` policy keys
  - Fix `BaseCopilotPlugin` read-only event policy and `mouseDownCapture` dismissal, and fix nested-root `Mod+Shift+ArrowUp`/`ArrowDown` shortcut lookup casing
  - Short-circuit `BlockPlaceholderPlugin` selection and empty-block checks before querying the DOM for an editor placeholder
  - Default `formatShortcutLabel` platform via `usesAppleDOMHotkeys()` and render Apple keycap glyphs for arrows, Backspace, Delete, Escape, and Tab

- [`8ea4b8aa51cad3435d43b571ec10ec37d8ea6272`](https://github.com/udecode/plate/commit/8ea4b8aa51cad3435d43b571ec10ec37d8ea6272) –

  - Fix `interpolateExplainerLatex` adding a space after thousands commas in formatted numeric parameters.
  - Improve inactive node and edge opacity in rendered Mermaid walkthrough diagrams so upcoming steps stay legible.

- [`0fa16f086bbbd49f552bf0200b9e8ae68ec16d30`](https://github.com/udecode/plate/commit/0fa16f086bbbd49f552bf0200b9e8ae68ec16d30) – Mint fresh `fieldId` values when pasting fields via `ReplaceSlice`, including after cut

- [`7dc9c3e38fda5a63f4852a9a6e850b252ea9e959`](https://github.com/udecode/plate/commit/7dc9c3e38fda5a63f4852a9a6e850b252ea9e959) – Fix Firefox and WebKit editing, selection, drag, table, and clipboard compatibility across nested editables, inline voids, decorated code blocks, multi-cell table deletion, virtualized drags, and read-only keys

- [`6f222367dc3ad58d768234d5a13853739b876b69`](https://github.com/udecode/plate/commit/6f222367dc3ad58d768234d5a13853739b876b69) – Fix `BaseIndentPlugin` skipping CSS `textIndent` on paragraphs containing inline elements

- [`0868af577028e3c23a974dc02ce58aee3c5a379b`](https://github.com/udecode/plate/commit/0868af577028e3c23a974dc02ce58aee3c5a379b) – Cancel pending projected footnote focus guards when exiting a footnote band or starting a new pointer press

- [`b073cfcaa4e4197572ed26c64b967f6b2a0e8227`](https://github.com/udecode/plate/commit/b073cfcaa4e4197572ed26c64b967f6b2a0e8227) – Fix `serializeHtml` default `lossPolicy: 'reject'`, single-pass server `parseHtml`, detached and server HTML table decoding (`firstElementChild`/`lastElementChild` and `tableRow`/`tableCell` schema detection), trimmed HTML attribute URLs, `htmlSerialize` authored projection fallback and list metadata diagnostics, and rich HTML clipboard paste `onPasteResult` reporting.

- [`76116be6b4291f1e08fda10a0b70ff1d69fcac53`](https://github.com/udecode/plate/commit/76116be6b4291f1e08fda10a0b70ff1d69fcac53) – Isolate optional peer `parse5` strictly inside `platejs/html/server` so Next.js and SSR builds importing `platejs/html` succeed without installing `parse5`, and mint deterministic Markdown list IDs without `crypto.getRandomValues()` during SSR prerendering.

- [`b41e33681b1d5fd6712031604738988562955c9b`](https://github.com/udecode/plate/commit/b41e33681b1d5fd6712031604738988562955c9b) – Preserve `createdAt` timestamps when hydrating imported `review-proposals` records into authored changes.

- [`0d86f41d733a4666a68b0e938181834cc7a4977b`](https://github.com/udecode/plate/commit/0d86f41d733a4666a68b0e938181834cc7a4977b) – Preserve runtime node decoration attributes across IME composition block repairs and pin board shape slot wrappers to the board origin so relative `wrapNode` wrappers do not offset shapes.

- [`623b3159a0f3147552746fc133ead1fec991c2c2`](https://github.com/udecode/plate/commit/623b3159a0f3147552746fc133ead1fec991c2c2) – Repair missing IndexedDB object stores on version upgrade in `indexedDbStorageAdapter` and close cached connections on `versionchange`

- [`08ca791960c0679ddafb28c0cd65e5d612145c1b`](https://github.com/udecode/plate/commit/08ca791960c0679ddafb28c0cd65e5d612145c1b) – Fix ink hold-to-snap so snapped closed shapes and arrows stay intact across trailing pointer moves and curved arcs do not collapse into straight lines mid-stroke

- [`219a748932eaf0720139d2ed55566d9fb7b07a87`](https://github.com/udecode/plate/commit/219a748932eaf0720139d2ed55566d9fb7b07a87) – Match rendered `inkImages` passage previews to the live DOM styles for inline void chips and authored suggestions, and order suggest-mode range replacements as deletion before insertion in `editor_edit`.

- [`deee829e3c6a0474b5ec1c97700f184c2c9325e5`](https://github.com/udecode/plate/commit/deee829e3c6a0474b5ec1c97700f184c2c9325e5) – Keep anchored ink marks attached when typing flush before a marked word

- [`9347087a52d6c2c915a5fb60161528515a70fce4`](https://github.com/udecode/plate/commit/9347087a52d6c2c915a5fb60161528515a70fce4) – Fix `InkPlugin.api.replayMarks()` stopping early when the ink settle audit produces unchanged mark placement

- [`8d6118b34acfd773af5c16524a0022b795e42b45`](https://github.com/udecode/plate/commit/8d6118b34acfd773af5c16524a0022b795e42b45) – Fix ink strokes drawn around `[data-ink-box]` and void blocks being clipped by the block's own `overflow: hidden` box

- [`a0b207e8ea08c6bbc60c854acdf635e7c0a866fa`](https://github.com/udecode/plate/commit/a0b207e8ea08c6bbc60c854acdf635e7c0a866fa) – Fix inline void insertion (`date`, `inlineEquation`, `field`, `footnote`) over cross-block selections and mid-leaf carets in editing and suggesting modes.

- [`1822fdf4f2d0733cca7d59093ca60a8c616c9714`](https://github.com/udecode/plate/commit/1822fdf4f2d0733cca7d59093ca60a8c616c9714) – Fix iOS WebKit wiping editor content on Backspace in empty widget-wrapped blocks

- [`958375cc43ff3013cdee3192171385acee61b609`](https://github.com/udecode/plate/commit/958375cc43ff3013cdee3192171385acee61b609) – Fix `LintPlugin` and `DiagnosticsPlugin` lookups and highlight decorations when mounted through `authoredEditor`

- [`80ade14433c487cf6b14f795e20c2c05845ebfd0`](https://github.com/udecode/plate/commit/80ade14433c487cf6b14f795e20c2c05845ebfd0) – Remove top-level `await` from `platejs/markdown` optional peer loading so browser bundles stay synchronous ESM modules on iOS Safari while preserving lazy optional-peer error reporting in Node.js.

- [`3e4f8ff6f19ee1b6c359cba983a5ed9d2e19f4be`](https://github.com/udecode/plate/commit/3e4f8ff6f19ee1b6c359cba983a5ed9d2e19f4be) – Fix `serializeMarkdownPreservingSpans` returning stale span fidelity and offsets when an adjacent edit changes how an untouched neighbor block parses.

- [`30cbff70c1aa1a1cc9a73313c811b3ac493773b5`](https://github.com/udecode/plate/commit/30cbff70c1aa1a1cc9a73313c811b3ac493773b5) –

  - Fix invisible caret when clicking inside a merged table cell

- [`09183e21703882fd531b0671c1e4f09412837440`](https://github.com/udecode/plate/commit/09183e21703882fd531b0671c1e4f09412837440) – Fix schema validation rejecting `blockContent: false` elements allowed by named, owned, or custom root rules.

- [`ca3aa4a2224296888fa603ec74b6e76e4e8be738`](https://github.com/udecode/plate/commit/ca3aa4a2224296888fa603ec74b6e76e4e8be738) – Fix native Enter skipping `target: 'insertBreak'` input rules such as `$$` block equation and fenced code block autoformat

- [`77c76669714df8390dad3f84cb9889900f4ed518`](https://github.com/udecode/plate/commit/77c76669714df8390dad3f84cb9889900f4ed518) – Preserve the text caret placed by clicking an editable gutter or margin when `ResizeObserver`, DOM mutations, or sub-threshold pointer jitter fire before pointer release in `NodeSelectionDrag`

- [`697b0abd6e10697b0814eac1d1cf009b7f20d694`](https://github.com/udecode/plate/commit/697b0abd6e10697b0814eac1d1cf009b7f20d694) – Fix `NodeSelectionHighlight` keeping `position: relative` pinned on highlighted blocks across DOM and style updates.

- [`79a27f2219843d579278d0cbcb19aa74b9066762`](https://github.com/udecode/plate/commit/79a27f2219843d579278d0cbcb19aa74b9066762) – Repair stray DOM text and keep active IME composition intact before cleanup when composing over a node selection.

- [`1bca3cb2413baff74089549b2e9bb2ebd604ebaa`](https://github.com/udecode/plate/commit/1bca3cb2413baff74089549b2e9bb2ebd604ebaa) – Preserve block `position` and `min-height` styles when reconciling an empty block that hosts a placeholder anchor so placeholders do not shift on the first keystroke

- [`4ca9c0729ee1913791e72046e3ac9b05248c915f`](https://github.com/udecode/plate/commit/4ca9c0729ee1913791e72046e3ac9b05248c915f) – Fix `useEditorReadOnly()` hydration mismatches under `EditorRoot` when server-rendered HTML hydrates in the browser

- [`a7f342ae7b089a0280a0750a44dabe1d89ecab8d`](https://github.com/udecode/plate/commit/a7f342ae7b089a0280a0750a44dabe1d89ecab8d) –

  - Fix partial `editOnly` object defaults (`editOnly: { on: false }`) in native BlockFlow rendering so omitted `render`, `inject`, and `slots` flags stay edit-only in read-only views.
  - Fix `inject.nodeProps` text injection matching for plain `nodeKey` and `styleKey` or `query`-only text plugins.
  - Harden `render.domSpec`, `Component.domSpec`, `wrapNodeChildren.domSpec`, and `render.useViewElementAttributes` by rejecting unsafe tags, event handlers, refs, and all reserved `data-editor-*` host attributes.
  - Align empty-`tags` `DOMLeafSpec` rendering across BlockFlow, React fallback, and `EditorStatic` without extra inner `<span>` wrappers or duplicate `domSpec` evaluations.

- [`06847f37936476abe81a8be11e64956acde09b44`](https://github.com/udecode/plate/commit/06847f37936476abe81a8be11e64956acde09b44) –

  - Fix `CaretSlot` hook calls under React Compiler so floating toolbars and AI menus follow nested editor roots in production builds.
  - Recognize production `Minified React error #321` in `isReactHookContextError` so `renderStaticHtml` falls back cleanly for React-Compiled components.
  - Route printable `keydown` events when a block `NodeSelection` is active with an empty DOM selection.
  - Pass `toDOMPoint` and `getSelectionForEditable` into `DndKit` pointer handlers so code-block pointer-down caret snapping stays active alongside drag-and-drop.

- [`7190a1e221da9921f08378b0e561d7dba800ef6d`](https://github.com/udecode/plate/commit/7190a1e221da9921f08378b0e561d7dba800ef6d) – Preserve `.configure()` overrides (`component`, `initialState`, `initialViewState`, `renderStatic`, and plugin options) across `definePlugin` and `withReactExtensions` when an unconfigured handle appears later in the same editor's `plugins` list.

- [`394fa1db63783809a156bd05b5fd3b21379f792d`](https://github.com/udecode/plate/commit/394fa1db63783809a156bd05b5fd3b21379f792d) – Fix `toReactPlugin().configure()` slot precedence so newly added `wrapContent` slots preserve plugin registration order before later plugins with default slots.

- [`0e5cb4844a6a1cb536304c09fdb043e84f6a83cc`](https://github.com/udecode/plate/commit/0e5cb4844a6a1cb536304c09fdb043e84f6a83cc) – Fix Safari selection highlight gaps when in-place decorator refreshes reveal new syntax spans inside an expanded selection

- [`5c9ee713166e46bd7be025bc8f27203259811975`](https://github.com/udecode/plate/commit/5c9ee713166e46bd7be025bc8f27203259811975) – Keep macOS Safari IME input active over node-selected blocks so Pinyin composition replaces the selected block cleanly without committing the first keystroke as raw ASCII.

- [`cfae88d07ec8d929491f6c71379322d85774dac5`](https://github.com/udecode/plate/commit/cfae88d07ec8d929491f6c71379322d85774dac5) – Default named editor schemas (`id` and `version`) to `unknown: 'preserve'`, synthesize declared fallback blocks for `unknown: 'reject'` schemas without `paragraph`, expose `isolating` in `schema.getElementBehavior`, and pass `editor` to `unknownWidget` renderers.

- [`b3a21ef4c170d9fddbafc313997cab9f87985fde`](https://github.com/udecode/plate/commit/b3a21ef4c170d9fddbafc313997cab9f87985fde) – Snap `scrollTargetIntoView` away from the clipped edge so subpixel layout coordinates do not stay clipped after integer `scrollTop` quantization

- [`89a9941ead7340eafcd75afc5f53c60f6e1a5044`](https://github.com/udecode/plate/commit/89a9941ead7340eafcd75afc5f53c60f6e1a5044) – Fix `SingleBlockPlugin` to insert `\n` on Enter and keep the first line break when collapsing pasted multi-block content, fix `SingleLinePlugin` to block Enter and Shift+Enter and join pasted blocks with spaces, preserve caret placement and single-step undo across root collapses, and prevent `TrailingBlockPlugin` from appending a second block when either constraint is active.

- [`1abe4a05b714d0c6928f152828eaa68e449e36ac`](https://github.com/udecode/plate/commit/1abe4a05b714d0c6928f152828eaa68e449e36ac) – Avoid scrolling the editor back to the caret after composition starts when no software keyboard is open

- [`f80c64ec5ebe5d6f2fa6678baf047f2afc9fb313`](https://github.com/udecode/plate/commit/f80c64ec5ebe5d6f2fa6678baf047f2afc9fb313) –

  - Fix `renderStaticHtml` and `createBranch` failing with `SyncPlugin needs a room` when `SyncReactPlugin` or another sync-dependent plugin is installed.
  - Fix `dndMenuBlocks` returning an empty list when the caret is inside a nested container block (such as a callout or blockquote).

- [`857077d850fb2f32ce1f0dd8f8c4a48c4292f575`](https://github.com/udecode/plate/commit/857077d850fb2f32ce1f0dd8f8c4a48c4292f575) – Fix suggesting-mode joins across block containers so accepting a forward or backward delete beside a blockquote, callout, columnGroup, or details block merges the adjacent edge text block instead of nesting container children inside a paragraph.

- [`a3182b40b26a0814966d5fad94c6323847a394df`](https://github.com/udecode/plate/commit/a3182b40b26a0814966d5fad94c6323847a394df) – Fix suggesting-mode forward and backward deletes on emptied paragraphs before code blocks, headings, and tables so accepting or previewing preserves block types and removes the emptied paragraph instead of demoting code blocks or leaving an empty paragraph before a table.

- [`b40e1a02396a0a1e81e5bc7ae1eec2b5289bb758`](https://github.com/udecode/plate/commit/b40e1a02396a0a1e81e5bc7ae1eec2b5289bb758) – Fix initial WebSocket sync hydration to send snapshots before `connected` on seeded rooms, rewrite non-delegated actor IDs when rooms grant delegated actors, and return refused receipts if `SyncRoomHost` admit throws.

- [`b15a4b22438d7abe2d6d83aba3bdc1112956b183`](https://github.com/udecode/plate/commit/b15a4b22438d7abe2d6d83aba3bdc1112956b183) – Fix sync reopening over stale local storage, server reset recovery, cross-actor local storage isolation, and persisted pending edit deduplication across reloads and tabs.

- [`522fbf6e6ac8f7d98c3dee1e3b9e66846e69373c`](https://github.com/udecode/plate/commit/522fbf6e6ac8f7d98c3dee1e3b9e66846e69373c) – Fix `BaseListPlugin` Tab/Shift+Tab scoping to list selections and fix `TabbablePlugin` void-selection Tab entry and editor-exit focus deferral

- [`6ca218b80147eb6ef6441f84a67f038308b06b79`](https://github.com/udecode/plate/commit/6ca218b80147eb6ef6441f84a67f038308b06b79) – Resolve `GridSelection` endpoints from `anchorCellPath` and `focusCellPath` in table transactions so merges and axis edits under `rowSpan` cells use the logical grid rectangle.

- [`81a09402c364be093e4d22e9a1be41124a3f00a3`](https://github.com/udecode/plate/commit/81a09402c364be093e4d22e9a1be41124a3f00a3) – Fix table rendering when `TableRowPlugin` or `TableCellPlugin` uses a lazy or custom React component without `domSpec`

- [`dacb798fcb39cdc066f13fdd2fc0bbbe04edaeb5`](https://github.com/udecode/plate/commit/dacb798fcb39cdc066f13fdd2fc0bbbe04edaeb5) – Fix accepting suggestions that empty a table row or table and repair orphan table row or cell nodes

- [`466935659cd2dd1f7ff134851031fc20f4a1423a`](https://github.com/udecode/plate/commit/466935659cd2dd1f7ff134851031fc20f4a1423a) –

  - Keep valid in-table selection after `tableRemoveRow`, `tableRemoveColumn`, and `tableInsertColumn` across handle menus, grid selections, and merged spans.
  - Preserve every table row and cell and return a valid landing point when deleting a selection that crosses between outside text and a table cell.

- [`3a6f9ffe52c6e0ebe0aee64f2da26e7b8f07966f`](https://github.com/udecode/plate/commit/3a6f9ffe52c6e0ebe0aee64f2da26e7b8f07966f) –

  - Fix table row reconciliation and text-host stamping for custom `renderElement` tables
  - Honor `renderElement.domSpec` for native block rendering alongside React `renderElement` fallbacks
  - Fix `commit.changed.anchors()` reporting moved anchors on commits wrapped by `platejs/react`

- [`4eade7f64398806d353a94d35054afad3f760b2f`](https://github.com/udecode/plate/commit/4eade7f64398806d353a94d35054afad3f760b2f) – Fix drags starting inside editor content and releasing on empty container space below the editor from appending a trailing paragraph and clearing the dragged selection (such as when painting with an armed Format Painter brush).

- [`eb18e35c5d0634c0d6b797137a37fe3e343b4a32`](https://github.com/udecode/plate/commit/eb18e35c5d0634c0d6b797137a37fe3e343b4a32) – Fix triple-click paragraph selection collapsing to offset 0 when a block has trailing non-editable chrome such as discussion badges

- [`ef201fe8a83193abd96be62f693a5fe0a1702197`](https://github.com/udecode/plate/commit/ef201fe8a83193abd96be62f693a5fe0a1702197) – Fix Turkish dotted I (`i\u0307` / `İ`) hotkey matching and declare HTML rule fields on `CodecEntry`

- [`8fa2c96046c367612d6a3ec8860caeeb74fd9ec1`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) – Fix features that missed v54 names or properties in a document:

  - Render a table cell with `header: true` as a header cell, and text with `script` as `<sub>` or `<sup>`, in email and RSS from `platejs/labs/emailpress`
  - Read a list item as a list item, and skip a `horizontalRule`, in speech from `platejs/labs/doc-audio`
  - Scan the `latex` of an equation in `platejs/labs/guardrails`
  - Read `<sub>` and `<sup>` as `script` when HTML is parsed without a DOM
  - Migrate v53 lists with `migrateV54` when its plugins include `ListPlugin`, and drop an old property that holds the same value as its v54 name
  - Number lists in email, RSS and plain text from `platejs/labs/emailpress` by `listId`, `listStart` and `listRestart`, as the editor does
  - Keep the table, list, spacing and code properties of a block in `sanitizeBuildingBlockNodes` from `platejs/labs/format-blocks`, and use `textAlign` for its style blueprints
  - Report table content that DOCX export leaves out as `unsupported-content`
  - Leave footnote definitions without a `ref` out of `createPageFootnotesLens`

- [`a47232e99d3c5bb239cb51f03f8bed51a4d14838`](https://github.com/udecode/plate/commit/a47232e99d3c5bb239cb51f03f8bed51a4d14838) –

  - Enforce recursive `elements.where` projection and write checks for nested elements in `defineLens`
  - Dispatch plugin `on.copy`, `on.cut`, `on.paste`, `on.compositionStart`, `on.compositionUpdate`, and `on.compositionEnd` handlers in `EditorContent`
  - Propagate non-hook component errors during `renderStaticHtml` instead of falling back silently
  - Resolve installed custom plugin APIs on `editor.api.<name>`, pass view-scoped editors into plugin `update` factories, skip block-level `insert` synthesis for inline elements, and map projected text leaves by origin in `createEditorView`

- [`1e56ccc8852ad09476f593b2ad8b651f9a6158c6`](https://github.com/udecode/plate/commit/1e56ccc8852ad09476f593b2ad8b651f9a6158c6) –

  - Fix post-vNext regressions across pagination, indent tab stops, diff comparison, authored review, sync conflict recovery, comments, slash, details, horizontal rule, media URLs, and field validation
  - Enforce lens confinement and view-scoped read-only/suggesting guards in sync React helpers, anchor default `mailto:` URL checks, and fix partial diff/OT/HTML-parse/schema/markdown/React-subpath edge cases

- [`35386946fb567ea162e2229f46993d4380b82f82`](https://github.com/udecode/plate/commit/35386946fb567ea162e2229f46993d4380b82f82) – Fix `openWorkspaceFilesystemBridge` 3-way conflict sidecar creation, open-editor refresh on `pulled-from-disk`, and `directoryHandleFileSystemAdapter` directory handle IO.

- [`c3b1d9eb9877d728b880020aee060429796d012c`](https://github.com/udecode/plate/commit/c3b1d9eb9877d728b880020aee060429796d012c) –

  - Allow `defineFormats({ html, plainText })` without requiring `markdown`, and tighten `DocxNodeMapping`, `MarkdownNodeMapping`, and `PlainTextNodeMapping` types and runtime guards to match schema roles
  - Report `property-dropped` diagnostics on DOCX export only for rendered roots and anchored comment bodies, and admit multi-property element-property plugins
  - Preserve `data-locked` and empty `codeBlock.meta` in HTML round trips, report unclaimed `data-locked`, `data-meta`, and board arrow/frame/stroke attributes, and remove no-op `plainText` encoders on callout, code block, and column plugins so foreign overrides and contributed content roots apply
  - Skip absent foreign `markdown`, `plainText`, and `docx` targets and reject mismatched schema-family targets at runtime

- [`e819982b8c15d0a54391e4e1a355faa5b117d97a`](https://github.com/udecode/plate/commit/e819982b8c15d0a54391e4e1a355faa5b117d97a) – Order removed lines before added lines in `computeUnifiedDiff` replacement hunks.

- [`869731746239f6bf7bf16e47454efb292c222b56`](https://github.com/udecode/plate/commit/869731746239f6bf7bf16e47454efb292c222b56) – Editors start with linear undo. Add `HtmlPlugin` for HTML conversion, rich clipboard and custom transfer formats and `HistoryPlugin` for rebasing or replaying effects such as completed uploads.

  ```ts
  import { createEditor, HistoryPlugin, HtmlPlugin } from 'platejs';

  const editor = createEditor({ plugins: [HtmlPlugin, HistoryPlugin] });
  ```

  Pass `features` to `EditorContent` or `PlateView` for nested roots, decorations, external text hosts and hidden boundaries. Import the features you use (`nestedRoots`, `decorations`, `externalText`, `hiddenBoundaries`) from `platejs/react`. Rename `renderUnknownElement` to `unknownWidget`. Use `nodeView({ spec, type })` and `markView({ mark, spec })` for pure-DOM elements and marks, or `nodeView({ component, hydrate, type })` / `markView({ component, mark })` for React components (or pass `nodeViews({ components: { card: Card } })` in `features`). The `renderElement`, `renderLeaf`, `renderText` and `renderVoid` callbacks have been removed.

  Use `createEditor` from `platejs/react` for scoped views with `lens`, `authored` or `nested`, and for the shared toolbar and trailing block pointer behavior. `EditorRoot` with a headless editor can mount a named root, observe changes and disable editing without locking programmatic writes.

  Use `ElementNode` for element and ancestor types, `Descendant` for document nodes and `TextNode` for text. Import DOCX readers and writers from `platejs/docx`, browser paste handling from `platejs/docx/paste`, and sync server adapters from `platejs/sync/server`.

- [`70399fe39e237849b60f988aea4912ecf3eb2fae`](https://github.com/udecode/plate/commit/70399fe39e237849b60f988aea4912ecf3eb2fae) – Guard keyboard handlers across board, database, and preview shortcuts when `keydown` events omit `event.key`.

- [`501e0c84e36f2fa5748cb92705b4404d12aa5830`](https://github.com/udecode/plate/commit/501e0c84e36f2fa5748cb92705b4404d12aa5830) – Guard `TablePlugin`, board, IME, and DOM keyboard handlers when `event.key` or `event.code` is missing (such as iPadOS Safari Apple Pencil Scribble events).

- [`ece7ea4c956b8d596e3197b467e87e1bc775ff1f`](https://github.com/udecode/plate/commit/ece7ea4c956b8d596e3197b467e87e1bc775ff1f) – Deduplicate overlapping same-rule guardrail phrase matches so longest match wins cleanly

- [`1619e9bc0922fb0c99de1a60b93e7c9ef6415446`](https://github.com/udecode/plate/commit/1619e9bc0922fb0c99de1a60b93e7c9ef6415446) – Restrict DOCX export `allowRemoteImages` fetches to public HTTP(S) destinations on standard ports with redirect-hop validation, DNS IP pinning in Node runtimes, and a 5 MiB per-image limit.

- [`12d6e78d7c0be266cb03c025218f1394b81b3d20`](https://github.com/udecode/plate/commit/12d6e78d7c0be266cb03c025218f1394b81b3d20) –

  - Fix `.rels`-only VBA macro and ActiveX quarantine detection and preserve single-row and single-column DOCX tables in `platejs/workspace/migrator`
  - Remove unused internal helper and constant exports from `platejs/workspace/migrator` (`readMigrationArchiveSafe`, `parseStrictFrontmatterLocal`, `classifyFrontmatterCloudSafeStrict`, `emitStrictFrontmatter`, `sanitizeMigratedSegment`, `sanitizeMigratedVaultPath`, `resolveMigrationLimits`, `decodeHtmlXmlEntities`, `normalizeUrlForCheck`, `scanMigrationXmlSafe`, `isDangerousCsvFormulaCell`, `sanitizeCsvExportCell`, `parseCsvTable`, `redactDlpText`, `DEFAULT_MIGRATION_LIMITS`, `HARD_MAX_ZIP_NESTING_DEPTH`, `DEFAULT_MIGRATION_DLP_DETECTORS`, and `DEFAULT_MIGRATION_CLOUD_SAFE_POLICY`)

- [`1621244a408833dae66e379cf11f86a4794a7db7`](https://github.com/udecode/plate/commit/1621244a408833dae66e379cf11f86a4794a7db7) – Harden HTML CSS serialization and server style parsing, fix `<template><math>` namespace handling, and compile detached `renderStaticHtml` plugins once with upfront `document`, `props`, and `presentation` validation.

- [`294718f2e442cf89a9137ab81e293e69ea896ed4`](https://github.com/udecode/plate/commit/294718f2e442cf89a9137ab81e293e69ea896ed4) – Fix HTML element decoding when another plugin declares an element property with the same name as a node type

- [`88d0e6f5af57b4841622e55b6643529eeb26159d`](https://github.com/udecode/plate/commit/88d0e6f5af57b4841622e55b6643529eeb26159d) –

  - Mount, edit, undo and scroll without forced layout while a view has no highlight or overlay to draw, also with `FindPlugin` and `LintPlugin` installed
  - Add optional `isActive(editor)` to `DecorationSource` with `isPaint: true`, so that a source with nothing to highlight costs a view nothing
  - Speed up inserting and deleting columns in long tables, and undo and redo of both
  - Reduce the download size of `platejs`, `platejs/html`, and `platejs/table`
  - Fix marks chosen for the next letter in one root that stayed on when the caret went to the same position in another root

- [`267b908a203baa180207c4675367890eccc68f14`](https://github.com/udecode/plate/commit/267b908a203baa180207c4675367890eccc68f14) – Add optional `wrap` (`'left' | 'right'`), `wrapMargin`, and non-destructive `crop` inset properties (`ImageWrap`, `ImageCrop`) to `BaseImagePlugin` with HTML and Markdown codec round-trip support.

- [`19c8eaedfa0e75644873e92b7c9a0e8dc9f46391`](https://github.com/udecode/plate/commit/19c8eaedfa0e75644873e92b7c9a0e8dc9f46391) –

  - Select all on the first `Cmd+A` during macOS IME composition in the DOM view
  - Support React `nativeEvent` and editor composing state in `isComposingKeyEvent`
  - Export `createShiftEnterReplayGuard` from `platejs/dom` to preserve `Shift+Enter` newlines across synthetic iPadOS Safari `Enter` replays
  - Export `isLiveMarkdownInlineCode` from `platejs/markdown` to detect collapsed and ranged selections inside inline code spans

- [`79c2f031b16d4ed3bebcee470ab035368fa4382e`](https://github.com/udecode/plate/commit/79c2f031b16d4ed3bebcee470ab035368fa4382e) – Report invalid HTML DOM attribute names as lossy unsupported-content warnings, enforce `<style>` stylesheet budgets in UTF-8 bytes, preserve schema validation details on DOCX `decode-failed` errors, and remove module-global DOM caching from `WordPastePlugin`

- [`22d2df5d29d2f84e5a11e2e13eecd8c62be3b6d0`](https://github.com/udecode/plate/commit/22d2df5d29d2f84e5a11e2e13eecd8c62be3b6d0) – Harden DOCX `customXml` review-record verification against forged or orphaned `authored-*` records and causal clock jumps (also refusing `retainSource` when a review part fails verification), bound `<style>` inlining matched declarations and merged style bytes in HTML parsing, clamp `mso-tab-count` to `[0, 32]` and strip CSS comments in Word table style cleanup, and detect Excel `Generator` meta tags in `WordPastePlugin`.

- [`fafcb2bccc81a1a1b2cefc1ac66764a0b8d12704`](https://github.com/udecode/plate/commit/fafcb2bccc81a1a1b2cefc1ac66764a0b8d12704) –

  - Remove the optional `jszip` peer dependency from `platejs/docx/import` so import-only apps load without installing `jszip`
  - Validate `lossPolicy` and `limits` objects consistently across HTML, Markdown, and DOCX import and serialization APIs
  - Order failed Markdown stream snapshots with errors before warnings, report canonical schema property keys on invalid aliased Markdown attributes, route DOCX footnote definition diagnostics through `lossPolicy` and `property-dropped` aggregation, and fix Word HTML paste `fontStyle`, shaded-cell span wrapping, and RTF hex decoding

- [`effce3d16a9bab701a632e5dbec72be71cf25469`](https://github.com/udecode/plate/commit/effce3d16a9bab701a632e5dbec72be71cf25469) – Enforce upfront option, limit, `lossPolicy`, and pending-suggestion `projection` validation across `parseHtml`, `serializeHtml`, and `serializePlainText`, and restore `lossPolicy: 'reject'` as the default for standalone `parseHtml`.

- [`dc831b97ef1bdd647060fad5eff0e9b02212fdd6`](https://github.com/udecode/plate/commit/dc831b97ef1bdd647060fad5eff0e9b02212fdd6) – Infer `useWorkspaceAiSession` stream event, connector, and turn request types from arguments instead of requiring explicit type parameters.

- [`8d3e7fcbf182712795b5da37b319991a681429b6`](https://github.com/udecode/plate/commit/8d3e7fcbf182712795b5da37b319991a681429b6) – Route adjacent-line ink contour joins directly between overlapping or facing corners so wrapped loops stay off unmarked words

- [`ea49a53b237378e1a82d43dafbc44d71527d263e`](https://github.com/udecode/plate/commit/ea49a53b237378e1a82d43dafbc44d71527d263e) – Resync ink geometry on `visualViewport` zoom and orientation changes, and anchor single strokes that span both text paragraphs and adjacent media void blocks.

- [`5a63c2b95c2a73eaf6a17e11dea0037ebf8d9cd1`](https://github.com/udecode/plate/commit/5a63c2b95c2a73eaf6a17e11dea0037ebf8d9cd1) – Focus the editable after mouse and pen ink draw, erase, and lasso gestures when unfocused so `Cmd+Z` undo and typing keep working in Draw mode.

- [`6f5622e79a9967237eb9d8d8bcb26a9de5c408f4`](https://github.com/udecode/plate/commit/6f5622e79a9967237eb9d8d8bcb26a9de5c408f4) –

  - Block ink tool activation and pen, eraser, or lasso edits while a view is in Authored Preview
  - Store optional inline-void display labels on `InkCopy` so `InkCopyView` renders mention text instead of raw `U+FFFC`
  - Translate text marks horizontally when their block shifts, prune unreferenced `ink-gone` records in `dropDigitized`, and restore viewport-scoped ink placement on `afterprint`
  - Remove experimental `54.0.0-beta.2` ink record compatibility; saved ink uses the packed format only

- [`2628a150d8c2d1366597f990d0143c37cf659f42`](https://github.com/udecode/plate/commit/2628a150d8c2d1366597f990d0143c37cf659f42) – Fix `InkContent` unmount cleanup so `readOnly` transitions keep `contenteditable` in sync instead of overwriting it with stale state.

- [`8de97587cc9183826a564f34e149e8f239e4253a`](https://github.com/udecode/plate/commit/8de97587cc9183826a564f34e149e8f239e4253a) – Add Shift-drag and hold-to-straighten snapping plus Escape-to-exit in `platejs/ink/react`

- [`41e1f5d0259bb51a2deecc4f6a29a4e4dba74ccd`](https://github.com/udecode/plate/commit/41e1f5d0259bb51a2deecc4f6a29a4e4dba74ccd) – Enforce strict 1D reflow for Plate Ink so broken 2D annotations pin rigidly at dimmed opacity instead of slicing or stretching across wrapped lines

- [`1fc82cfe1d0bdb00e1c32d7b8151d47b328074a8`](https://github.com/udecode/plate/commit/1fc82cfe1d0bdb00e1c32d7b8151d47b328074a8) – Capture unedited Plate Ink passage images offscreen at draw-time block width with real typography, letter/word spacing, and zero-drift active width buckets

- [`f2c2634fd4371e5d6187a90f97943adb31be25af`](https://github.com/udecode/plate/commit/f2c2634fd4371e5d6187a90f97943adb31be25af) –

  - Fix iOS Safari hardware-keyboard paste, copy, and cut when a board shape is selected
  - Fix iOS Safari hardware-keyboard copy and cut for multi-cell table selections

- [`89e8e7dd8c124f08eb1fa3d62b2c1781e720f431`](https://github.com/udecode/plate/commit/89e8e7dd8c124f08eb1fa3d62b2c1781e720f431) – Isolate `defineEffect`, `bindHistoryCoordinator`, `SyncedRootCache`, and local sync storage adapters (`memoryStorageAdapter`, `indexedDbStorageAdapter`, `coordinatedStorageAdapter`) into zero-dependency leaf modules so shell and session imports do not pull core editor modules into startup bundles.

- [`a3d5a6612bf34ccb9b4a1eef5ff28d06b6d45403`](https://github.com/udecode/plate/commit/a3d5a6612bf34ccb9b4a1eef5ff28d06b6d45403) – Reject trailing-dot hostnames in `evaluateUntrustedEgressUrl`, enforce tenant-scoped policies when tenant inputs are omitted in `doc-share`, and parse quoted, numeric, and standard privacy frontmatter keys in `inspectDocAudioMetaCloudSafe`.

- [`08c878db7f00045e4062e252cd6eee580fc46f53`](https://github.com/udecode/plate/commit/08c878db7f00045e4062e252cd6eee580fc46f53) –

  - Default `HistoryPlugin` to linear undo/redo without collaborative rebasing; register `CollabHistoryPlugin` (or `SyncPlugin`) when OT rebasing or custom effect replay is needed.
  - Export `AuthoredCollabPlugin` from `platejs/authored/collab`.

- [`7ebb416687543ec41a2468d930c65cfb401d735b`](https://github.com/udecode/plate/commit/7ebb416687543ec41a2468d930c65cfb401d735b) –

  - Import diagnostics from `platejs/labs/lint` alongside lint rules and fixes.
  - Import schema compilation tools from `@platejs/cli/compiler`. Generated editor types work without a CLI import.

- [`9d34312fb11d17fec35f0bdf199db769ed46b3c0`](https://github.com/udecode/plate/commit/9d34312fb11d17fec35f0bdf199db769ed46b3c0) –

  - Enforce locked-block checks, list-family continuation protection, `indentMax * offset` clamping, `match` predicates, and target schema guards across `BaseIndentPlugin.update` (`setParagraphIndent`, `setTabStops`, `increase`, `decrease`, `set`)
  - Fix `BaseListPlugin.read.isActive` to enforce `style` matching and return `false` when selection is unset, return actual change status from `update.clear`, respect existing list kind and assign `listId` in `update.upsert`, and skip locked items without partial-write false returns in `update.restart`
  - Restore `ListType`, `ListStyle`, `ListLevel`, `ListStyleScheme`, `ListMarker`, `IndentChangeOptions`, and `ParagraphIndentInput` public exports and remove unused `BaseListPlugin.commands` (`toggleList`, `toggleTodo`) and `BaseIndentPlugin` `indent`/`outdent` aliases

- [`74c506ef7ff6f418d26b655435984893feb754d5`](https://github.com/udecode/plate/commit/74c506ef7ff6f418d26b655435984893feb754d5) – Fix `ListNumberWriter` host ownership, `display: list-item` bulleted updates, `defaultLevelStyles` reactivity, and dynamic compound overflow padding; restore `BaseListPlugin.update.set` level validation, mixed-kind and id-less list splitting, kind-change `listLevels` clearing, and explicit default-style override preservation; cache `BaseIndentPlugin` list-family lookups per sibling array

- [`0d86b26e19a64e98b0a24824f863bd3d6f7730c7`](https://github.com/udecode/plate/commit/0d86b26e19a64e98b0a24824f863bd3d6f7730c7) –

  - Add optional library-agnostic structured-block payloads (`blocks`, `EditorBlockToolSchema`, `EditorBlockToolAdapter`, `EditorReadBlock.data`) to `getEditorTools`, `createEditorAgent`, `createSyncServerAgent`, `registerEditorTools`, and `useEditorAgent` while preserving WebMCP `'suggest'` confinement and default-deny `allowRemoteMediaUrl` checks
  - Allow Plate `definePlugin` schemas to declare typed `schema.records` sets and enforce `BaseLockPlugin` admission checks on locked document-scoped record mutations

- [`8410f3c6441219f4e351c87dff0282703b318f4e`](https://github.com/udecode/plate/commit/8410f3c6441219f4e351c87dff0282703b318f4e) – Fix `ArrowDown` and `ArrowUp` in `LiveMarkdownPlugin` tables to move vertically by column and skip the hidden delimiter row

- [`209dac4dfa5ecff9f91a3d404dd9c54a6d3a74f8`](https://github.com/udecode/plate/commit/209dac4dfa5ecff9f91a3d404dd9c54a6d3a74f8) –

  - Add `BaseLiveMarkdownPlugin` (`platejs/markdown`) and `LiveMarkdownPlugin`, `liveMarkdownGetMode`, and `liveMarkdownSetMode` (`platejs/markdown/react`) for Bear 2 and Obsidian-style plain-text Markdown live preview with cursor-revealed syntax delimiters, list/task/quote `Enter` continuation and exit, `Tab`/`Shift+Tab` indentation and GFM table navigation, unit prefix `Backspace` in `live` mode, GFM column alignment, auto-closing code fences, and view-local `Live`, `Source`, and `Read` modes with scroll preservation.
  - Unify `Decoration<TWidget>` and `ReactDecoration` with `ReplaceDecoration.atomic?: boolean`, move inline `mark`, `replace`, and `widget` composition into slot-loaded DOM decoration rendering with keyed opaque portal hosts, fix O(1) keyed decorator refresh and caret restoration, and unify coverage-filtered clipboard `copy` and `cut`.

- [`62d2f25e9c3096bb55b6a37fbc5524b3b9a7837e`](https://github.com/udecode/plate/commit/62d2f25e9c3096bb55b6a37fbc5524b3b9a7837e) – Auto-flush online `LocalSyncPlugin` commits to storage and E2EE blind relays, skip redundant frame minting on clean flushes, and retain recent flushed ancestors to avoid false conflicts across multi-round offline merges.

- [`923614d7e45f5757812e1e1a8e10798bef5fe1d8`](https://github.com/udecode/plate/commit/923614d7e45f5757812e1e1a8e10798bef5fe1d8) – Preserve document `records`, `meta`, and `roots` (including ink marks) across concurrent `LocalSyncPlugin` and `createLocalOplog` imports, and apply chosen values when resolving non-block local-sync conflicts.

- [`e76b633dca235988ef7d5532783666be4ef1db9f`](https://github.com/udecode/plate/commit/e76b633dca235988ef7d5532783666be4ef1db9f) – Add `BaseLockPlugin.api.subscribeRefusals` for normalized lock-refusal subscriptions and a configurable `Mod+Shift+L` toggle shortcut on `LockPlugin`

- [`498cfd02344dffdac5e1cd8e0649413da28d54d5`](https://github.com/udecode/plate/commit/498cfd02344dffdac5e1cd8e0649413da28d54d5) – Target enclosing `tableCell` elements with `LockPlugin`'s `Mod+Shift+L` shortcut across single-cell and multi-cell table selections

- [`d6345d86cef04cef706f238eec6640a8131a8aa1`](https://github.com/udecode/plate/commit/d6345d86cef04cef706f238eec6640a8131a8aa1) – Remove unused `deserializeMarkdown`, standalone `createMarkdownStream`, and 1-argument `serializeMarkdown(nodes)` overload from `platejs/markdown`; pass `{ plugins }` or an `Editor` instance to `parseMarkdown` and `serializeMarkdown`.

- [`797fded65503bdf6848bd6bd31f8f6f5923c0f43`](https://github.com/udecode/plate/commit/797fded65503bdf6848bd6bd31f8f6f5923c0f43) – Fix live Markdown reference-label rescanning on inline edits and keep U+FEFF BOM content from suppressing unclosed tag repair diagnostics during streaming previews.

- [`375866171e3d9067f9311bec89aa8f96d1d1c3a8`](https://github.com/udecode/plate/commit/375866171e3d9067f9311bec89aa8f96d1d1c3a8) – Add `encodeMdast` and `decodeMdast` on `platejs/markdown` and `editor.api.markdown` to convert directly between Plate documents and standard `mdast` `Root` (`MdRoot`) trees without requiring `unified`, `remark-parse`, or `remark-stringify` at runtime.

- [`2de5d39208a8263398a2055152ee04f29e622a05`](https://github.com/udecode/plate/commit/2de5d39208a8263398a2055152ee04f29e622a05) –

  - Fix plain-text paste dropping leading and trailing spaces when `MarkdownPlugin` is installed, preserving active marks and inline containment for single-line plain text and keeping edge spaces on Markdown-parsed paragraphs.

- [`0c5faf5542827508cca236c95f2655ab49053824`](https://github.com/udecode/plate/commit/0c5faf5542827508cca236c95f2655ab49053824) – Add `MarkdownRemarkPluginDescriptor` (`{ local?, phase?, plugin, unsafe? }`) to `MarkdownSyncPluggable` to replace runtime `Function.prototype.toString` sniffing for parse-only and local remark plugins, and eliminate redundant full-document fallback serialization and per-block runtime recompilation in `serializeMarkdownPreservingSpans`.

  **Migration:** If your custom `MarkdownPlugin` config passes bare `remarkEmoji` directly instead of `MarkdownKit`, wrap it in a descriptor so it stays parse-only, preserves streaming fast paths, and escapes literal shortcodes on serialize:

  ```ts
  MarkdownPlugin.configure({
    initialState: {
      remarkPlugins: [
        {
          local: true,
          phase: 'parse',
          plugin: remarkEmoji,
          unsafe: [
            {
              after: '(?:\\+1|-1|[\\w-]+):',
              character: ':',
              inConstruct: 'phrasing',
            },
          ],
        },
      ],
    },
  });
  ```

- [`8fa2c96046c367612d6a3ec8860caeeb74fd9ec1`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) – Fix `parseMarkdown` with `mode: 'slice'` and `markdownStream().finish()` to repair a block that the schema refuses, such as a column group with one column, instead of failing

- [`863fc24c7329e22c3c2e4222414a72811422dfee`](https://github.com/udecode/plate/commit/863fc24c7329e22c3c2e4222414a72811422dfee) –

  - Add `createMarkdownSpanSession` to `platejs/markdown` for deterministic block/list ID rebinding and span-preserving Markdown round-trips
  - Add `exportPagedDocx` to `platejs/docx/export` to refresh caption bookmarks, cross-reference labels, and `layout.page` settings before exporting a `.docx` Blob

- [`ee6c3a97e7d554f3fe1399641946572ca53c5620`](https://github.com/udecode/plate/commit/ee6c3a97e7d554f3fe1399641946572ca53c5620) – Fix markdown streaming and document fitting for empty or partial block containers such as `columnGroup` so static previews pass schema validation

- [`564d7cebc707f516f3152ea1a91653ac39071721`](https://github.com/udecode/plate/commit/564d7cebc707f516f3152ea1a91653ac39071721) – Support CJK/IME currency variants (`¥`, `￥`, `＄`) in `MathRules.markdown` inline (`$`) and default block (`$$`) input rules while keeping currency price text literal

- [`e0c75b652e2bbed6a2f9fa55fb25bcf43631ca4a`](https://github.com/udecode/plate/commit/e0c75b652e2bbed6a2f9fa55fb25bcf43631ca4a) –

  - Place the caret after the inserted inline equation when completing `$...$` via `MathRules.markdown({ variant: '$' })` so typing continues in the surrounding paragraph
  - Contribute `inputRuleVeto` from `BaseEquationPlugin` and `BaseInlineEquationPlugin` so input rules do not fire inside equation voids

- [`d424cbcd2c71b468edbe8d831d2783b9ed1413e3`](https://github.com/udecode/plate/commit/d424cbcd2c71b468edbe8d831d2783b9ed1413e3) – Mount the inner guest iframe in `buildNestedSrcdocShellHtml` with `srcdoc` assigned before DOM insertion to avoid an initial `about:blank` load race.

- [`95dacda9b2244a7a8ec824c28c59be963ba1a5d8`](https://github.com/udecode/plate/commit/95dacda9b2244a7a8ec824c28c59be963ba1a5d8) – Make `BaseMentionPlugin` stateless and preserve marks on markable-inline voids across HTML, Markdown, and DOCX

  - Remove unused `TMentionItemBase` and `MentionPluginState` (`initialState.insertSpaceAfterMention`); pass `{ trailingSpace: true }` in `MentionInsertOptions` on `insert()` instead
  - Reject blank `label` values in `BaseMentionPlugin` schema (`validationVersion: 1`, updating compiled schema fingerprints) and omit blank labels on insert and decode
  - Preserve marks on `markable-inline` void elements across HTML serialization, Markdown mention links, and DOCX export (reporting unmapped schema marks under `lossPolicy: 'reject'`)

- [`962617e68d60a1f737a0482f448d7a6ead314932`](https://github.com/udecode/plate/commit/962617e68d60a1f737a0482f448d7a6ead314932) – Preserve exact comment anchor ranges across text-node merges during `migrateDocument` and `migrateV54`, and implement `SyncStorage` on `postgresStorage()` so it plugs directly into `createSyncServer({ storage })`.

- [`cbf9d74d96de226004a1f16694c39748092d2e76`](https://github.com/udecode/plate/commit/cbf9d74d96de226004a1f16694c39748092d2e76) –

  - Enforce fail-closed consecutive migration chains in `defineDocumentMigrations` and `migrateDocument` with and without `plugins`, and remove the legacy array overload (`DocumentMigrationStep`), 3-arg positional overload, implicit shorthand version envelopes, and raw anchor range bypasses.
  - Remove deprecated `migrateV54ToVNext`, `isSafeMigrationUrl`, `MigrateV54Input.pendingChanges`, `MigrateV54Input.pendingSteps` (throwing a `TypeError` when callers pass removed pending fields), and all 31 `v4-*` lowering exports from `platejs/migrations`.
  - Remove legacy v4 op-based SQLite entry replay from `platejs/sync/cloudflare` `sqliteStorage`, failing closed with a `TypeError` on non-vNext or corrupt `entries` rows above the latest checkpoint (covered legacy rows at or below the checkpoint are skipped; rooms with un-checkpointed legacy rows can recover via `loadCheckpoint` + `reset`).

- [`da000953a19008f450eae37df7b82b42fe6c5c6d`](https://github.com/udecode/plate/commit/da000953a19008f450eae37df7b82b42fe6c5c6d) –

  - Fix focus detection in closed Shadow DOM hosts, nested controls, and custom caret overlays
  - Fix owned block-void widget content classification inside foreign widget surfaces
  - Preserve pagination page gaps and virtualized block positioning across DOM redraws and selection highlight changes
  - Fix cross-realm pointer drag checks and multi-root decorator refresh targeting

- [`6576ac5dff53e93ab378ceb29829ce82a95d216b`](https://github.com/udecode/plate/commit/6576ac5dff53e93ab378ceb29829ce82a95d216b) – Keep mounted blocks bounded as you scroll and edit variable-height documents with `virtualized().mountOptions` or `<PlateView features={[virtualized()]} />`.

  Export `platejs/virtualized` for block and grid rendering (`virtualized`, `useGridWindow`, `createGridWindowMap`, `useSparseHeightMapViewport`, and `createSparseHeightMapViewport`).

- [`1121ede59eeeb6d7074f86db66641ac44a2ddd61`](https://github.com/udecode/plate/commit/1121ede59eeeb6d7074f86db66641ac44a2ddd61) – Support non-collapsed inline `range` targets in `NavigationFeedbackPlugin.api.flashTarget` with live anchor tracking and view-scoped arrival highlight decorations.

- [`3cffc2717e485ac595a5a591603cb191f386ba8e`](https://github.com/udecode/plate/commit/3cffc2717e485ac595a5a591603cb191f386ba8e) – Scope DOM foreign-surface checks to the active editable root so pointer selection sync and shortcuts work inside nested content roots such as boards

- [`211b755794502d9ed7a90d331c69d34fb6157d1c`](https://github.com/udecode/plate/commit/211b755794502d9ed7a90d331c69d34fb6157d1c) – Prevent `NodeSelectionDrag` marquee edge auto-scroll from scrolling opposite to the active vertical drag direction

- [`e2b2a370b059ff0d3f491876aa373c14e218a483`](https://github.com/udecode/plate/commit/e2b2a370b059ff0d3f491876aa373c14e218a483) – Show each page and section break label once when formatting marks are visible.

- [`fafe85004de7f668d9abe4268e6cd78abdc5be80`](https://github.com/udecode/plate/commit/fafe85004de7f668d9abe4268e6cd78abdc5be80) – Add `platejs/non-printing` and `platejs/non-printing/react` (`BaseNonPrintingPlugin`, `NonPrintingPlugin`, `useNonPrinting`) for a view-only non-printing characters toggle (`Mod+Shift+P`).

- [`042d2f56ce9d8b4816ce77c836470a87b02680fd`](https://github.com/udecode/plate/commit/042d2f56ce9d8b4816ce77c836470a87b02680fd) –

  - Allow `NonPrintingPlugin` `Mod+Shift+P` shortcut to toggle non-printing characters in read-only views

- [`e89601ae21c471263244198988c97f10e014a53d`](https://github.com/udecode/plate/commit/e89601ae21c471263244198988c97f10e014a53d) – Open and draw documents faster, and share page listeners between editors

  - Draw top-level blocks as direct children of the editable element, and remove the `data-editor-chunk` wrappers around them. Nested blocks stay inside their parents.
  - Remove `data-editor-node-key` from the elements that a view draws. Elements of React components keep it, and static HTML keeps it when editor attributes are enabled and a key resolves.
  - In an editor with schema plugins, refuse a document whose element has a string or a number as its `children` with a clear error instead of a `TypeError`.
  - Fix undo after blocks are replaced by blocks with the same ids. `doc.byId` finds each restored block again, and finds nothing once no block has the id.
  - Keep pasted text that is part of a line inside its line in an editor that has only paragraphs and marks, where it became a paragraph of its own.
  - Fix a virtual editor that leaves its spacers on the page after it unmounts.
  - Fix line breaks that disappear when a second editor mounts in the same element.

  **Migration:** Ask the view that shows an element instead of reading the attribute. An editor can have nested views, so match the nearest editor host:

  ```ts
  import { mountsOf } from 'platejs/dom';

  const host = element.closest('[data-editor]');
  const mounted = [...mountsOf(editor)].find((view) => view.host === host);
  // The innermost node around the element, with the element that shows it.
  const [key, block] = mounted?.closest(element) ?? [];
  // The element that shows a node in this view.
  const shown = key && mounted?.view.elementOf(key);
  ```

- [`a681ef70886a31f0129efaf03595b13d0fa90b6f`](https://github.com/udecode/plate/commit/a681ef70886a31f0129efaf03595b13d0fa90b6f) –

  - Import `externalText` from `platejs/react/external-text` and pass `features={[externalText()]}` only to views that embed a text editor.
  - Pass `renderMathML: katex.renderToString` to `exportDocx` for native Word equations. Without a converter, Word equations contain the original TeX.
  - Add `AuthoredPlugin` alongside `WorkspacePlugin` for branch review.
  - Keep the drag and HTML plugins out of standalone uploads, the table plugin out of drag handles, and the React server renderer out of board exports.

- [`c13647734eb3cfeb9e5b8225c441a4bd51cea806`](https://github.com/udecode/plate/commit/c13647734eb3cfeb9e5b8225c441a4bd51cea806) –

  - Open Markdown links containing images, such as linked badges, by lifting images out of links and headings with a warning instead of failing the parse.
  - Preserve saved carets, comment ranges, and node selections across `migrateV54` profile and AST restructures including legacy media captions, subscript/superscript text, toggles, and degraded dates or mentions.

- [`84c6b2080e1752f2449fb96c825e4693ab9c6717`](https://github.com/udecode/plate/commit/84c6b2080e1752f2449fb96c825e4693ab9c6717) – Expose rendered viewport `margins` (`PageBoxMargins`) and `pageIndex: 'visible'` scroll tracking on `usePageBox` and `PageOverlay` in `platejs/pagination/react`.

- [`de9a6dc2f2e36ba3ab34035f246ba3718da9b74f`](https://github.com/udecode/plate/commit/de9a6dc2f2e36ba3ab34035f246ba3718da9b74f) – Fix pagination layout passes to clear optimistic synthetic splits and re-solve when DOM line probing finds fewer than two lines.

- [`1f1297eb14759c47966bdecb2ca4b9b72e4ee785`](https://github.com/udecode/plate/commit/1f1297eb14759c47966bdecb2ca4b9b72e4ee785) – Fix `PaginationSurface` introspector equality so `startAt`, `showOnFirstPage`, and section page-number updates propagate to headers, footers, TOC, and cross-references

- [`d25091c784ecfa840eeea09903d55af8ed32891c`](https://github.com/udecode/plate/commit/d25091c784ecfa840eeea09903d55af8ed32891c) –

  - Keep paragraphs, list items, and table rows whole in the DOM when a page ends inside them, so typing, input methods, selection, find, and copy work across page ends
  - Add `pagedPrint` to `platejs/pagination/react`, which prints the pages of the screen with the same breaks, headers, footers, footnotes, and ink. Give your own elements over the pages `data-page-print` to print them too

    **Migration:** Add it next to `PaginationPlugin`. Without it the browser prints the text without page furniture, on paper of the same size.

    ```tsx
    import { pagedPrint, PaginationPlugin } from 'platejs/pagination/react';

    const plugins = [PaginationPlugin, pagedPrint()];
    ```

  - Clip Copilot suggestions to the page that the caret is on
  - Add `pagedRows` for the `virtual` prop, `usePageOfPoint`, the `spread` prop of `PaginationContent` (`'cover'` puts the first page alone on the right), and `spreadKeys` for Up and Down between pages side by side to `platejs/pagination/react`, and `pageOfPoint` and `rectOf` to the page layout
  - Add `host`, the element of the view, to what `decorate` gets in `decorationFacet`
  - Add `meta()` to the document of an editor state, which reads the `meta` of the document without building its JSON
  - Move page chrome to `platejs/page-chrome`

    **Migration:** Import watermarks, line numbers, captions, cross-references, section breaks, and `compilePageChromeBrowserPrintCss` from there:

    ```tsx
    import { indexPageChromeDocument } from 'platejs/page-chrome';
    import { pageSettingsCodec } from 'platejs/pagination';
    ```

  - Mark a table row that starts a page with `data-page-top` and `--page-space`, in place of the spacer rows with `data-editor-page-gap-row` and `data-editor-page-break-start`

    **Migration:** Start the borders and fills of your own cells below the space:

    ```tsx
    <td className="relative group-data-page-top/row:[--page-space:inherit] before:absolute before:top-(--page-space)" />
    ```

  - Remove `PaginationSurface`, `useRunningMarker`, `paginationEnsureSettled`, `paginationGetPageGap`, and `useResolvedEditableRef`, the `flow`, `budget`, and `renderFootnotes` props of `PaginationContent`, and the `editableRef` argument of the page hooks

    **Migration:** Use `PaginationContent`. Read running markers with `useLayoutIntrospector()?.getRunningMarker(pageIndex, kind)`. The page hooks follow the pages around them, or the editor in the nearest `EditorRoot`.

  - Remove `compilePageChromePrintHtml`, `compilePageChromeToTypst`, `computeStructuralLineNumberSeal`, `resolveEffectivePageSections`, and the `includeSuppressed` option of `extractVisiblePlainText`

    **Migration:** Print the pages of the editor with the browser.

  - Fix page margins above 400px printing as 400px
  - Remove the page solver, the block height estimates, and the footnote host registry from `platejs/pagination` and `platejs/footnote`; pages measure the text, and `FootnotePlugin` places its notes by itself
  - Replace the flow index of `paginationFlowSource` with rules that read one node: `cites`, `holds`, `keepWithNext`, and `markers`

- [`4d4154ce856834c94fba1788c66f634bde5286e8`](https://github.com/udecode/plate/commit/4d4154ce856834c94fba1788c66f634bde5286e8) – Replace `<PagedEditorContent />`, Pretext pagination exports (`measurePages`, `createPretextPageLayoutEngine`, `createEstimatedPageLayoutEngine`, `usePageLayoutFragments`), and the `@chenglou/pretext` peer dependency with `PaginationPlugin`, `PaginationContent`, `usePageLayout(editableRef?)`, and `useTableRowPageBreak(element)` for zero-remount Pageless and Paged editing on standard `<EditorContent />`.

- [`ff6dc4441700db20984e32dd74cdac07b566146d`](https://github.com/udecode/plate/commit/ff6dc4441700db20984e32dd74cdac07b566146d) – Expose ResizeObserver-measured `effectiveScale` (`pageRect.width / pageWidthPx`) on `PageBox` from `usePageBox` in `platejs/pagination/react` and track ancestor zoom mutations and surface resizes cleanly.

- [`4975acb8b9a225563bdf508f53f302d79b2f10c2`](https://github.com/udecode/plate/commit/4975acb8b9a225563bdf508f53f302d79b2f10c2) – Add reactive `usePageBox` hook and zoom-invariant `PageOverlay` slot to `platejs/pagination/react` so page-anchored overlays track the active page's rendered content box and automatically portal out of ancestor CSS zoom or fixed-containing-block transforms.

- [`0d3d25aa717da8443d2a63d1da16cc0ca68bdb3a`](https://github.com/udecode/plate/commit/0d3d25aa717da8443d2a63d1da16cc0ca68bdb3a) –

  - Add `PageBreakPlugin` and `pageBreakInsert` to `platejs/pagination` (and `platejs/pagination/react`) with `Mod+Enter`, single-press Backspace/Delete removal, HTML `break-after: page` round-trip, DOCX `<w:br w:type="page"/>` export/import round-trip, and zero-height paged solver placement without phantom blank pages
  - Add `columnGroupBreak` to `ColumnGroupPlugin` (`platejs`) and `columnBreakBefore` helpers (`pageFlowSetColumnBreakBefore`, `pageFlowColumnBreakBefore`) to `PageFlowPlugin`
  - Emit live `@media print` `@page` rules from standalone `PaginationPlugin` (`formatCssPageSize`, `formatPaginationPrintCss`, `printPageRule` prop on `PaginationContent`/`PaginationSurface`) across all 11 presets, orientation, and custom page dimensions
  - Fix `LockPlugin` edge-Enter escape inside locked table rows to hydrate a valid editable cell before setting selection

- [`ef4c7e58008c8b0c792aa01d88f8be87ccabeca8`](https://github.com/udecode/plate/commit/ef4c7e58008c8b0c792aa01d88f8be87ccabeca8) – Collapse `RenderTextProps` back to a single host type by removing `RenderTextHostProps`, `RenderTextPieceProps`, and `piece` from `platejs/react`, and drop obsolete `data-editor-inset` and `data-editor-text-piece` projection markers.

- [`7c4a09c5ef2b3e1fecc5ca389b200ff13faa48f2`](https://github.com/udecode/plate/commit/7c4a09c5ef2b3e1fecc5ca389b200ff13faa48f2) – Unify `platejs/page-chrome` on edge-safe `plitejs/pagination` settings, section projection, metrics, and Word/OOXML page numbering, and align `platejs/pagination` exports with the simplified pagination surface.

  **Migration:** Import `DEFAULT_PAGE_SETTINGS`, `pageSettingsCodec`, `PageSettings`, `PageSectionSettings`, `PageMargins`, `PageNumbering`, `PageNumberPosition`, `PageOrientation`, `PagePreset`, `PageSizePx`, `PageStoryRoots`, and `PageColumns` from `platejs/pagination` instead of the removed `DEFAULT_PAGE_CHROME_SETTINGS`, `decodePageChromeSettings`, and `PageChrome*` duplicates on `platejs/page-chrome`. Replace `PaginationRenderFloatProps` and `createPaginationLineBreakDecorations` usages (uncalled surfaces removed).

- [`3eeaf3fa4da5814c8d11e2c2825c2739e21a7177`](https://github.com/udecode/plate/commit/3eeaf3fa4da5814c8d11e2c2825c2739e21a7177) – Suppress browser default print headers and footers in `compilePageChromeBrowserPrintCss` via empty `@page` margin-box rules, break split table rows before print page footnotes, and keep headings with following content in `@media print`.

- [`84edcc848e1cd3cf32770dfc1fa2dba40c299239`](https://github.com/udecode/plate/commit/84edcc848e1cd3cf32770dfc1fa2dba40c299239) –

  - Sanitize page `orientation` in print HTML/CSS compilation, guard Typst preset lookups with `Object.hasOwn`, and honor `continuous` section breaks and `[data-editor-page-section]` page-number resets in print CSS
  - Fix `linkHeaderToPrevious` / `linkFooterToPrevious` inheritance and unlinked suppression across `projectPageSections`, `resolvePageHeaderFooterRoots`, and DOCX export, export all 11 paper presets and header/footer margins to OOXML twips, and preserve leading, mid-paragraph, and trailing `<w:br w:type="page"/>` breaks on DOCX import
  - Default `pageFlowWidowControl` to `true`, preserve `originTextOffset` and `b.flow` hints in `resolveFlowSource`, default omitted commit `step.root` to `'main'`, compare full page/section/column fields in pagination snapshot equality, and keep `paginationSetPage` undoable and `readOnly`-safe
  - Fix pinned-header oversized `cantSplit` table row overflow, continuation-page table footnote leakage, `Δp != 0` checkpoint `cellSplits` and `sectionPageIndex` shifts, `keepWithNext` before explicit breaks, and multi-column footnote definition suppression; switch footnote checkpoints to O(1) prefix counts, add scalar `syntheticLineHeight` uniform line grids, unbiased height calibration, bounded `stopAfterBlockIndex`, lazy O(1) introspector, and zero-copy dense `BlockPlacer`

- [`35f4b0861f3088d6ffbd9096ffdbcd9ade07a6b1`](https://github.com/udecode/plate/commit/35f4b0861f3088d6ffbd9096ffdbcd9ade07a6b1) – Fix pagination split-block residual oscillation, cumulative multi-page drift, and one-frame line-wrap reflow shifts.

- [`abfc74435cd0bc4541db4ae3a16770e852ffcdec`](https://github.com/udecode/plate/commit/abfc74435cd0bc4541db4ae3a16770e852ffcdec) –

  - Replace full-document pagination break stylesheet rebuilds with a single CSS custom property rule and bound residual break verification to the visible page window on long documents
  - Converge windowed lazy line probing across cascading page breaks on scrolled or resized long documents

- [`c32c004524234e2882daf47e26135672a120bbda`](https://github.com/udecode/plate/commit/c32c004524234e2882daf47e26135672a120bbda) –

  - Add `BaseParagraphBorderPlugin` / `ParagraphBorderPlugin` and `BaseParagraphShadingPlugin` / `ParagraphShadingPlugin` with typed block-level paragraph borders (`top`, `bottom`, `left`, `right`, `between`, width, dash style, color, padding), full-width block shading distinct from inline highlight, adjacent-paragraph border and margin collapsing, and HTML/Markdown/static rendering parity

- [`1642e0d3ef3016c1ed4071e7f423a28ef2851e34`](https://github.com/udecode/plate/commit/1642e0d3ef3016c1ed4071e7f423a28ef2851e34) – Batch multi-line plain-text pastes into one paragraph-insert transaction step instead of splitting per line

- [`e24217f53630898b84398b7c25a056a8923c01b7`](https://github.com/udecode/plate/commit/e24217f53630898b84398b7c25a056a8923c01b7) –

  - Default `Rule.scope` to `'dirty'` so correction rules skip clean updates; pass `scope: 'document'` on rules that scan the whole document
  - Add `firstBlock`, `lastBlock`, `visitBlocks`, and `doc.records(collection)`, freeze plugin options and refuse getters in them, and drop `Session.subscribe(_, since)`
  - Paint non-active `FindPlugin` matches via `CSS.highlights` (`::highlight(editor-search)`), keep `data-find-match` / `data-find-active` on the active match and `<mark>` fallbacks, and bound local undo/keystroke memory growth

- [`0bc9c9e48bee9911c18c3e6a43b71ad040fa9496`](https://github.com/udecode/plate/commit/0bc9c9e48bee9911c18c3e6a43b71ad040fa9496) –

  - Speed up mounting of large documents and tables, and of pages with many editors
  - Add `doc.blocks(range)` to read top-level blocks with their key, position, size and nested nodes
  - Add the `drawn` option to `mountEditor`: the element types that `portal` is called for (all of them by default)
  - Fix inserting text that has a mark named `open` or `close`

- [`8e65a20b24d544f8701570e8733d629de1a41f92`](https://github.com/udecode/plate/commit/8e65a20b24d544f8701570e8733d629de1a41f92) – Add unified 6-action comment lifecycle (`create`, `reply`, `edit`, `delete`, `resolve`, `reopen`), filtered `editor_list_comments`, `EditorReadBlock.openComments`, neutral `meta.tool: 'read_ink'` presence metadata, and confinement/hook fixes in `platejs/ai` and `platejs/ai/react`

- [`341f726e7c39f61178394b7f51b712fdebf1d22c`](https://github.com/udecode/plate/commit/341f726e7c39f61178394b7f51b712fdebf1d22c) – Add headless artifact turn protocol helpers (`listTargets`, `targetAtPath`, `describeTarget`, `selectArtifactTarget`, `spansToHunks`), word diff helpers, and workspace checkpoint helpers to `platejs/agent/artifacts`.

- [`8cc5d9b4bb49838eeafcdfef35b9a8439e71742d`](https://github.com/udecode/plate/commit/8cc5d9b4bb49838eeafcdfef35b9a8439e71742d) –

  - Remove zero-caller `createArtifactTurnController` (and its 8 types) plus `extractAIPlainText` from `platejs/ai`, dropping `platejs/workspace` and `platejs/workspace/history` from `platejs/ai`'s entrypoint dependencies.
  - Re-export `useRangeGeometry` from `platejs/react` and back `useEditorAgentCaretGeometry` on it.
  - Enforce session-bound `AIPlugin.api.start`, read-only view guards across `AIPlugin` and `decideChange`, and guard-refusal preservation on `discard`/`hide`/`reset`.
  - Fix Copilot inline footnote plain-text extraction to resolve the configured footnote reference type and read `ref`.

- [`467e933798a8700975c03a76df5fb3469212b11a`](https://github.com/udecode/plate/commit/467e933798a8700975c03a76df5fb3469212b11a) –

  - Forward the `anchored` query option in `useAuthoredGroups`.

- [`c21e62ca30cbcca47f46ef4606c1ed21a3ce54ff`](https://github.com/udecode/plate/commit/c21e62ca30cbcca47f46ef4606c1ed21a3ce54ff) –

  - Add `platejs/calc` subpath for range-compressed incremental calculation graphs with exact-decimal reducer hooks, cycle recovery, and editor/workspace/query bridges.
  - Export `PN-Counter` and `OR-Set` CRDT aggregate helpers, `property.counter()`, and commutative `increment` deltas on record-set fields from `platejs`.

- [`9e54a8dd16647ffd9e151970a8576bce6d7ac7ac`](https://github.com/udecode/plate/commit/9e54a8dd16647ffd9e151970a8576bce6d7ac7ac) – Re-export causal BeeKEM group E2EE (`verifyKeyEpochGraph`, `mergeEpochs`, `laggingWriters`) from `platejs/sync/local` and Cloudflare blind-relay Durable Object hosting (`blindRelayRoom`, `BlindRelayRoomHost`, `appendOnlySqliteStorage`, `BLIND_RELAY_PROTOCOL`) from `platejs/sync/cloudflare`.

  **Migration:**

  - Replace `verifyKeyEpochChain` with `verifyKeyEpochGraph`, pass `previousEpochs` to `rotateKeyEpoch`, and pass `epochs` or `verifiedGraph` to `unwrapEpochKey` and `decryptEnvelope`.
  - Replace `status.epochForked` with `status.needsEpochMerge`, `status.headEpochIds`, and `status.laggingWriterCount`.
  - Replace `rejectStaleEpochWrites` with `maxStaleEpochLag` on `createBlindRelay` and update relay subprotocols to `'blind-relay.2'`.

- [`1d0f65a502adbc2a601f0f015247e429f98c95ca`](https://github.com/udecode/plate/commit/1d0f65a502adbc2a601f0f015247e429f98c95ca) –

  - Re-export `canonicalJsonString` and `canonicalDocumentDigest` from `platejs`
  - Re-export `LocalOplog` causal replay types (`checkout`, `diff`, `blame`, `revert`, `entries`) from `platejs/sync/local`
  - Re-export `createWorkspaceUndoManager` and workspace undo types from `platejs/workspace`

- [`843b37b7ba2e0f6fd6a274a3b591cfd9903de2ee`](https://github.com/udecode/plate/commit/843b37b7ba2e0f6fd6a274a3b591cfd9903de2ee) – Re-export `plitejs/authored` conflict resolution and `plitejs/diff` `ConflictHunk` projections from `platejs/authored` and `platejs/diff`, and add `#30` `did:key` Ed25519 approval signing/verification (`signSectionApproval`, `verifySectionApproval`, `requireSignatures`) and exact bipartite owner matching to `platejs/approvals`.

- [`5c8641d90a90b220d14d3efc63651ec93a515b10`](https://github.com/udecode/plate/commit/5c8641d90a90b220d14d3efc63651ec93a515b10) – Set a fallback `aria-label="Autocomplete"` on the editor root while an autocomplete occurrence is active and the editor has no `aria-label` or `aria-labelledby`, restoring the root when the popup closes

- [`cd7a514c371a4ee6b347e389ef89a44402159e31`](https://github.com/udecode/plate/commit/cd7a514c371a4ee6b347e389ef89a44402159e31) –

  - Skip elements and marks declaring `inputRuleVeto` (such as code blocks and inline code) in `useCombobox` across trigger opening, active query refreshes, straddling marks, and completion.
  - Fix `useCombobox` trigger offset resolution at formatted leaf boundaries and multi-trigger typed chunks.
  - Skip idle DOM reads in `useCombobox` ARIA sync when no popup is active.

- [`8dcb3f451b254f7720901b4562272babcaf5ca04`](https://github.com/udecode/plate/commit/8dcb3f451b254f7720901b4562272babcaf5ca04) – Close an active combobox when its range becomes non-writable.

- [`7fe1a53602b1f2bbd6eb735b53016e4aa56a82a2`](https://github.com/udecode/plate/commit/7fe1a53602b1f2bbd6eb735b53016e4aa56a82a2) – Keep active inline combobox queries open and completing cleanly when toggling marks such as bold splits the query across adjacent text leaves.

- [`63d41c633232106f497fd7238d31706e2540cb97`](https://github.com/udecode/plate/commit/63d41c633232106f497fd7238d31706e2540cb97) – Close an active combobox when focus moves to another editor inside a ShadowRoot.

- [`d85b12274ebc185bc86bc50841e4b8de4069d16a`](https://github.com/udecode/plate/commit/d85b12274ebc185bc86bc50841e4b8de4069d16a) – Move combobox trigger policy (`trigger`, `triggerPreviousCharPattern`, `triggerQuery`, `maxQueryLength`, `queryPattern`, `label`) and `syncPopup` onto `useCombobox` in `platejs/combobox/react`, export `ComboboxCompletion` and `ComboboxPopupState`, and remove the headless `platejs/combobox` entrypoint (`ComboboxState`, `ComboboxEditor`, `filterWords`, `FilterWordsOptions`, `FootnotePluginState`).

- [`4fda58b2e42fc6c9ae4d1bf524250938839c5017`](https://github.com/udecode/plate/commit/4fda58b2e42fc6c9ae4d1bf524250938839c5017) – Support `setData` comment commands (`setMessageData` and `setThreadData`) in `parseCommentCommand` and `decideCommentCommand`, allowing reaction toggles and metadata updates with authorship and stale-state checks

- [`127b535b2600a58d81fa3dbc7ef22b4db00196c2`](https://github.com/udecode/plate/commit/127b535b2600a58d81fa3dbc7ef22b4db00196c2) – Anchor multi-block range comments in `useCommentThreadIndex().blockThreads` to only their first shown top-level block so collapsed right-margin discussion badges render once per comment and re-anchor when the first block is emptied or removed.

- [`9edcc07fb613035583b71d32f46ce214f429668a`](https://github.com/udecode/plate/commit/9edcc07fb613035583b71d32f46ce214f429668a) –

  - Fix comment undo/redo so diverged threads skip cleanly instead of blocking `Cmd+Z`, allow anchorless range threads on `api.createThread`, and re-verify comment anchors after whole-document replacements

- [`2d67216ad31ea27e8ba73bb3e7632aec3161ee36`](https://github.com/udecode/plate/commit/2d67216ad31ea27e8ba73bb3e7632aec3161ee36) –

  - Remove `CreateCommentThreadInput.withHistory`, `resolveCommentChangeTarget`, `ResolvedCommentChangeTarget`, and `BaseCommentsPlugin.api.encodeAnchor` from `platejs/comments`.
  - Replace `BaseCommentsPlugin.api.encodeAnchor(range)` with stateless `encodeCommentAnchor(editor, range)` from `platejs/comments`, returning `null` when destroyed, cross-root, invalid, or empty.
  - Resolve `{ type: 'change' }` targets directly in `api.attachment(id)` with `status` (`'pending' | 'accepted' | 'rejected' | 'contested' | 'deleted' | 'unavailable'`), `activeChangeId`, `groupId`, `ranges`, and `locations` (clearing stored coordinates under authored preview).
  - Enforce `document` and `propose-only` view write and composer confinement on comment mutations, `applyRemote`, and `discardOrphan`.
  - Fix collapsed live anchor preservation with Tier-1/2 remote recovery, Redo local-undo tombstone and anchor persistence, `settledMutationIds` version upgrades, collaboration snapshot block-deletion handling, and `activeStores` presentation cleanup.
  - Eliminate per-thread metadata serialization and cloning in `useCommentThreadIndex`.
  - Fix DOCX comment import empty-root author and date promotion without phantom users and guard `getStoredDocxCommentEditor` on `document` views.

- [`55025b2156d4c99270f3aa00841b9c1fd033502d`](https://github.com/udecode/plate/commit/55025b2156d4c99270f3aa00841b9c1fd033502d) – Fix `EditorRoot` `onValueChange` to emit commit-scoped `EditorDocumentValue` without replaying commits across React `Activity` reconnects or forcing lazy state codecs on ephemeral writes, export `UseStateFieldValueOptions` from `platejs/react`, and default selector option generics to `unknown`

- [`79e7e3f95f2287e7ffacf3383169a1e501e6bfe8`](https://github.com/udecode/plate/commit/79e7e3f95f2287e7ffacf3383169a1e501e6bfe8) – Add `platejs/context` re-exporting `plitejs/context`, expose workspace context packing, multi-document structural patching, and causal-frontier named checkpoints through `platejs/workspace`, and share `hashBlock` in `platejs/ai`.

- [`ebf1ecb562f7740f24e6fa97df3f04479a048208`](https://github.com/udecode/plate/commit/ebf1ecb562f7740f24e6fa97df3f04479a048208) –

  - Add optional `continuation` callback (`({ ...context, block, properties })`) on `HtmlElementPropertyCreateRule` (`createsElement: true`) to merge schema-admitted properties onto non-nested trailing blocks inside multi-block HTML items
  - Preserve GitHub code wrappers, custom element and mark wrappers, standalone `<br>` blank lines, embedded images inside `<p>` and `<span>`, and `white-space: pre` spacing when parsing or pasting multi-block HTML lists, and keep display equations as block elements in continuation blocks of list items
  - Report `html-unsupported-content` (`action: 'replaced'` or `'unwrapped'`, `kind: 'element'`, `impact: 'lossy'`) when a `createsElement` HTML mapping replaces or unwraps an unsupported leading block, matching Markdown list loss reporting; parse board clipboard HTML with `lossPolicy: 'allow'`
  - Reuse compiled plain-text mappings across repeated `serializePlainText(editor)` calls and align `projection` JSDoc with runtime behavior
  - Narrow `DocxExportResult` to warnings-only on success and an error-first tuple on failure, export `DocxErrorDiagnostic` and `DocxWarningDiagnostic` from `platejs/docx/export`, add `impact` to `lossy-content` and `resource-omitted` DOCX diagnostics, and classify unwrapped script-capable links and alt- or caption-preserving script-URL images as `impact: 'lossless'` on DOCX export

  **Migration:**

  - Strict `editor.api.html.parse(...)` and `importDocx(...)` callers (`lossPolicy: 'reject'`, the default) that parse HTML or Word lists containing unsupported leading headings, code blocks, blockquotes, or un-listable blocks now receive `ok: false` with `html-unsupported-content`; pass `{ lossPolicy: 'allow' }` when lossy fallback is desired.
  - `DocxExportResult` now narrows `ok: true` to `readonly DocxWarningDiagnostic[]` and `ok: false` to `readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]]`, and `lossy-content` and `resource-omitted` DOCX diagnostics now require `impact`.

- [`65137eb6cc9c4070a915cb0457b44bce5fb46270`](https://github.com/udecode/plate/commit/65137eb6cc9c4070a915cb0457b44bce5fb46270) – Fix `CopilotCompleteOptions['fetch']` to accept standard `(input, init) => Promise<Response>` functions without requiring Bun's `fetch.preconnect`

- [`05f91eaab68fe1e9cc3e311623dfcfa30ef1f2a9`](https://github.com/udecode/plate/commit/05f91eaab68fe1e9cc3e311623dfcfa30ef1f2a9) – Remove `lodash` runtime imports from core `platejs`, `platejs/react`, `platejs/static`, comments, and media modules to shrink browser consumer bundles.

- [`d256b7252f8736c91ce272c5abdf52b8efbcbdb8`](https://github.com/udecode/plate/commit/d256b7252f8736c91ce272c5abdf52b8efbcbdb8) – Fix deterministic code-unit sorting in `evaluateBasesQuery`, stack-safe `calculateColumn` min/max/range and iterative Tarjan cycle checks, and back `projectTimelineView` CPM with `platejs/calc`'s `computeCriticalPath`

- [`23f360c62b577cd177dfe903539f76e8364aefba`](https://github.com/udecode/plate/commit/23f360c62b577cd177dfe903539f76e8364aefba) –

  - Unify read-only `groupBy` and `setGroupBy` state inside `useDatabaseView` and add `afterRowId` support to `addNewRow`.
  - Prune unused internal helper exports from `platejs/database` and remove unused `createMemoryDatabaseListHook` from `platejs/database/react`.

- [`c1556835051b8ef9ce4a146f7013612fd6c137cd`](https://github.com/udecode/plate/commit/c1556835051b8ef9ce4a146f7013612fd6c137cd) – Add database schema/view inversion helpers and unified tainted undo action creation (`createAction`) to `platejs/database`

- [`e3b52e91ff9be0a2bd593eb71a3f682e43ffbbec`](https://github.com/udecode/plate/commit/e3b52e91ff9be0a2bd593eb71a3f682e43ffbbec) –

  - Land Duplicate of a closed Details title after the Details
  - Select an adjacent block void at container edges before deleting it on forward Delete or backward Backspace

- [`29cfaa9e2217f1ba7537271f16310807562d270d`](https://github.com/udecode/plate/commit/29cfaa9e2217f1ba7537271f16310807562d270d) – Re-export `directoryHandleFileSystemAdapter` and its structural directory handle types from `platejs/workspace`

- [`940462d37f9f22bbeaef19171a33cd12924d901b`](https://github.com/udecode/plate/commit/940462d37f9f22bbeaef19171a33cd12924d901b) – Export `createDocShareClient`, `DocShareClient`, and `DocShareClientOptions` (with `listShareLinks`) from `platejs/doc-share`

- [`b37a7d5d410b8c5110b6d0dad2ab743b03d13758`](https://github.com/udecode/plate/commit/b37a7d5d410b8c5110b6d0dad2ab743b03d13758) – Wire Plate `editor.branch()` runtime cloning (preserving `userId`, plugin stores, dynamic runtime installs, and structural sharing), re-export `isEditorBranch()` and `EditorBranch*` types from `platejs`, and allow direct `createEditorAgent` edits on isolated document branches without pending-suggestion aborts.

- [`36e5a2715e33df015b76e4c43214028858e3b744`](https://github.com/udecode/plate/commit/36e5a2715e33df015b76e4c43214028858e3b744) – Improve Word `.docx` tracked changes and comments fidelity:

  - Export full 5-part modern Word comment packages (`comments.xml`, `commentsExtended.xml`, `commentsIds.xml`, `commentsExtensible.xml`, and `people.xml`) with valid MS-DOCX relationships, UTC timestamps, valid 3-entry `theme1.xml` style lists, and Word `compatibilityMode="15"` so exported `.docx` files open cleanly in Microsoft Word Desktop without recovery prompts or Compatibility Mode.
  - Import Word `commentsExtensible.xml` UTC dates (`w16cex:dateUtc`), native run/paragraph format revisions (`w:rPrChange`, `w:pPrChange`), paired move revisions (`w:moveFrom`/`w:moveTo`), point-anchored comments, and lossless table row revisions (`w:trPr/w:ins|w:del`).
  - Retain the `.docx` source on round-trip when multiple authors share one editor instance.

- [`0d5e594361412b8acb346cc97e37428ca23132d0`](https://github.com/udecode/plate/commit/0d5e594361412b8acb346cc97e37428ca23132d0) – Add edge-safe `platejs/deck`, `platejs/emailpress`, `platejs/template`, `platejs/citations`, and `platejs/e2ee-vault` headless subpaths for slide deck projection, EmailPress web/email/RSS compilation, freeze-time template compilation and batch mail-merge, BibTeX/CSL citations, and sovereign E2EE vault recovery/pairing/escrow/archives.

- [`604882fab7dddd58bed4da65e90defee132247ac`](https://github.com/udecode/plate/commit/604882fab7dddd58bed4da65e90defee132247ac) –

  - Add edge-safe `platejs/database/records`, `platejs/database/automations`, and `platejs/explainer` subpaths for formula evaluation, relational workspaces, table I/O, portals, AI autofill/linked views, row automations, and live explainer diagrams

- [`56c7bec90d95c5138651ce6dcf1657e829a68d75`](https://github.com/udecode/plate/commit/56c7bec90d95c5138651ce6dcf1657e829a68d75) – Add 9 edge-safe headless subpaths (`platejs/approvals`, `platejs/doc-audio`, `platejs/doc-share`, `platejs/format-blocks`, `platejs/guardrails`, `platejs/meeting-docs`, `platejs/page-chrome`, `platejs/playbook`, `platejs/smart-chip`) for pure ES2023+DOM governance, audio, sharing, format-transfer, guardrails, meeting notes, page chrome, legal playbook, and smart-chip engines.

- [`be849c435680677752f8d528e7c8b9098787b16d`](https://github.com/udecode/plate/commit/be849c435680677752f8d528e7c8b9098787b16d) – Promote the final 11 edge-safe headless AI and MCP Apps engines (`platejs/ai/{artifacts,automations,blocks,canvas,memory,policy,prompt,research,starter,workspace}` and `platejs/mcp-apps`) into single-source `platejs` subpaths with shared internal `edge-crypto` SHA-256/HMAC-SHA-256 primitives, zero Node/React dependencies, and strict ES2023+DOM isolation.

- [`cd7717784f2312a26da7c7f460df12116ead6e5a`](https://github.com/udecode/plate/commit/cd7717784f2312a26da7c7f460df12116ead6e5a) –

  - Add edge-safe `platejs/workspace/migrator`, `platejs/workspace/gitsync`, `platejs/workspace/supertags`, `platejs/workspace/synced-block`, `platejs/workspace/branch-inbox`, and `platejs/workspace/document-tabs` subpaths for workspace migration, GitSync, supertags, synced blocks, branch review inbox, and document tabs

- [`2647b18b388e93da39b4f994b7e48ec2fd4962cb`](https://github.com/udecode/plate/commit/2647b18b388e93da39b4f994b7e48ec2fd4962cb) –

  - Remove `skipInitialization`, `shouldNormalizeEditor`, `useCreateEditor({ enabled })`, and unused `PLUGINS.navigationFeedback`. Omit `initialValue` for default or `min: 0` empty-root initialization, call `editor.update.value.repair()` after creation when repair is needed, and conditionally mount the component that calls `useCreateEditor`.
  - Unify `CreateEditorOptions` defaults and maker overloads across `platejs` and `platejs/react`, fixing headless `initialValue` callback typing and `lifecycleErrorSink` typing. Conditional plugin tuples (such as `flag ? [Plugin] : []` or `[flag ? A : B]`) and statically disabled plugins (`Plugin.configure({ enabled: false })`) no longer expose absent plugin entries on typed `editor.api`, `editor.read`, or `editor.update`.

- [`c06c7de445579d1141c7d35c3293b66538861d7f`](https://github.com/udecode/plate/commit/c06c7de445579d1141c7d35c3293b66538861d7f) – Re-export `useEditorRootAreas` and `EditorRootAreas` from `platejs/react`.

- [`97653d0bef873080904833bc96910adfced90296`](https://github.com/udecode/plate/commit/97653d0bef873080904833bc96910adfced90296) – Export pure live block path, URL, SpecStream, CRDT state merge, Markdown/plain-text, and workbook What-If helpers from `platejs/explainer`

- [`42fd34fed4e5c29490ec6d65e50278979c75e28f`](https://github.com/udecode/plate/commit/42fd34fed4e5c29490ec6d65e50278979c75e28f) – Keep the `schemaVersion` of a live block card spec when `platejs/labs/explainer` sanitizes the spec

- [`e1514645977ba95f1daaf06542c6f22b03d96379`](https://github.com/udecode/plate/commit/e1514645977ba95f1daaf06542c6f22b03d96379) –

  - Refuse mirrored field fills atomically across default, mixed, post-patch, same-transaction, and exclusive child-root `editor.update` commits when a field or same-name sibling holds a pending authored deletion, while keeping `collaboration`-tagged peer commits and standalone or batch authored review decisions unblocked.

- [`710ea6d463e4b2e6fc28b8409a6b03d468dc921a`](https://github.com/udecode/plate/commit/710ea6d463e4b2e6fc28b8409a6b03d468dc921a) –

  - Add pure `readFields(document, options?)` to `platejs/field` for inspecting template and document fields without creating an editor.
  - Return structured refusals instead of throwing when untrusted JSON inputs are passed to `applyFieldValues`, `startFieldValues`, `fieldSubmission`, `readFieldAnswers`, or `readFields`.
  - Export `FieldAccess` from `platejs/field/react` and return `locked` and `waitsForReview` from `useFieldRead(fieldId)`.
  - Refuse mirrored field fills atomically when any same-name sibling or its enclosing block holds a pending authored deletion.
  - Fall back to option `value` in plain-text field formatting when an option `label` is blank or whitespace.

- [`e20d5ff5e9b69944f75aabf6e913c48a4122e5e7`](https://github.com/udecode/plate/commit/e20d5ff5e9b69944f75aabf6e913c48a4122e5e7) – Add `FindReplaceOptions` (`preserveCase` and opt-in `expandCaptures`) to `BaseFindPlugin`'s `update.replace` and `update.replaceAll`, resolving regex captures against each match's pre-mutation text run and skipping identical multi-leaf replacements without mutating marks or history

- [`c06e164ccb84d164fb9703a554b46cbc5976b4d2`](https://github.com/udecode/plate/commit/c06e164ccb84d164fb9703a554b46cbc5976b4d2) –

  - Isolate `BaseFindPlugin` in-transaction updates so rolled-back composed transactions never leak draft matches, skip advances, or clear live highlights
  - Advance `BaseFindPlugin` `update.replace()` past locked, void, and struck-suggestion active matches without mutating the document or pushing undo steps
  - Paint `BaseFindPlugin` highlights in `AuthoredPlugin` preview views and invalidate cached searches after schema swaps

- [`27232f29632815b58fd26141736e492396acbe2e`](https://github.com/udecode/plate/commit/27232f29632815b58fd26141736e492396acbe2e) –

  - Fix typing over a DOM selection spanning multiple table cells throwing `RangeError` in Editing and Suggesting modes, and prevent multi-cell text inserts from clearing read-only cells or clobbering unrelated explicit targets.

- [`34e38307fa331e276066914e8cc83c26045c51db`](https://github.com/udecode/plate/commit/34e38307fa331e276066914e8cc83c26045c51db) – Clamp table column-resize, row-resize, and row-insert handles at pagination page-break boundaries so split-table controls do not overhang into page headers or footers.

- [`eefa58fff6b7b265dd4aba3b02844293d846c325`](https://github.com/udecode/plate/commit/eefa58fff6b7b265dd4aba3b02844293d846c325) – Re-export 2D `GridWindowMap` and `useGridWindow` virtualization helpers from `platejs/react/virtualized`, plus balanced `PageColumns` (`PageColumnFill`, `PageLayoutColumn`, `PageLayoutColumnSeparator`) from `platejs/pagination` and `platejs/pagination/react`.

- [`05656ee5c6ba409dc7f52adc028dd509573ff615`](https://github.com/udecode/plate/commit/05656ee5c6ba409dc7f52adc028dd509573ff615) –

  - Harden HTML clipboard parsing against `iframe[name]` and DOM property clobbering, align browser paste `maxDepth` limits on text and `<template>` nodes with server parsing, and compare static element props by own properties.

- [`df209a130ab84fec4abc7c94d3677e8d5a52da33`](https://github.com/udecode/plate/commit/df209a130ab84fec4abc7c94d3677e8d5a52da33) – Drop the `@tanstack/react-virtual` peer dependency from `platejs/react/virtualized`, export `requestMeasure` from `platejs/react`, expose `AnchorGeometry.estimated` and `PageLayoutSnapshot.settled`, and support windowed pagination composition with `VirtualizedEditorContent`

- [`ecf342b425ea1db77ae251af01f9fd4d7f52e682`](https://github.com/udecode/plate/commit/ecf342b425ea1db77ae251af01f9fd4d7f52e682) – Re-export `HistoryBatchEntry` from `platejs/history` and fix Shadow DOM overlay detection in `useGlobalHistoryShortcuts` and `hasOpenBlockingOverlay`

- [`401e960b9fa1ed1df74dd89a0527cb21becaba03`](https://github.com/udecode/plate/commit/401e960b9fa1ed1df74dd89a0527cb21becaba03) –

  - Preserve table column alignment (`:---`, `:---:`, `---:`) from HTML `align` and `text-align` alongside `colSpan`/`rowSpan` grids and `<tfoot>` visual order in Markdown serialization
  - Separate compact `<dl>`/`<dt>`/`<dd>` terms and definitions inside block containers and table cells, and suppress empty inline `<code>` backticks
  - Skip zero-height hidden diagram source nodes when jumping to matches in `BaseFindPlugin`

- [`6891e1cfffb8d03fad8365d884c751b2b070aa3a`](https://github.com/udecode/plate/commit/6891e1cfffb8d03fad8365d884c751b2b070aa3a) – Harden DOCX `reviewPart` admission against non-authored records, DOCX-dropped properties (`locked`), disallowed link schemes, and hidden deletions, and enforce schema admission in `WordPastePlugin` equation materialization.

- [`7d216628a5d31588f92c1e8ab2304585601f6d4f`](https://github.com/udecode/plate/commit/7d216628a5d31588f92c1e8ab2304585601f6d4f) –

  - Validate `parseHtml` options before browser DOM or `linkedom` setup and validate `importDocx` options before `AbortSignal` checks so invalid `lossPolicy` and `limits` always throw `TypeError`.
  - Report `schema-repair` and `decode-failed` diagnostics when fitting imported DOCX `word/comments.xml` bodies instead of repairing silently or throwing uncaught schema errors, and clarify the DOCX omitted-image diagnostic message.
  - Skip `DOMParser` in `WordPastePlugin` for non-Office HTML clipboard payloads and classify `platejs/docx/import` and `platejs/docx/export` as headless Node entrypoints.

- [`fd660cec430540196c3775af5f47001983cdef1b`](https://github.com/udecode/plate/commit/fd660cec430540196c3775af5f47001983cdef1b) –

  - Unify handwritten ink with `platejs/ai` and `platejs/ai/react`: add opt-in `ink?: boolean` on `getEditorTools`, `createEditorAgent`, `useEditorAgent`, and `registerEditorTools` exposing `<prefix>_read_ink` and `<prefix>_set_ink_digitized` with visibility, hidden-descendant, lock, preview, draft, revision (`expectedRevisions`), and idempotency replay checks, plus optional `question?: string` metadata on `<prefix>_comment` (exposed on `<prefix>_list_comments` and rejected on `threadId` replies).
  - Simplify `platejs/ink` and `platejs/ink/react`: inline `InkBlockInput` into `InkMarkInput`, remove the uncalled `read.range` and `InkRangeInput` APIs, require live `block: string` on `InkPassage` (omitting non-live blocks and gating `api.images` saved-geometry fast path on matching live copies), split sibling highlight (`data-ink-highlights`, `--ink-highlight-blend`) and stroke (`data-ink-strokes`) SVG layers without an isolating `zIndex` on `[data-ink-layer]`, and add stylus eraser-end dragging (`button === 5` / `buttons & 32`) across active draw tools.

- [`42e913d97de2bbae252c54a1ba648e89de8a34a9`](https://github.com/udecode/plate/commit/42e913d97de2bbae252c54a1ba648e89de8a34a9) – Add experimental `tx.plugin(BaseInkPlugin).dropDigitized(ids?)` to permanently drop digitized ink marks, their digitized records, and any saved block copies no remaining mark references.

- [`0c110ba9eac87de2097eb7173705950c5058ebe0`](https://github.com/udecode/plate/commit/0c110ba9eac87de2097eb7173705950c5058ebe0) – Add `InkPlugin.api.measureAnchor` and `InkPlugin.api.addAnchoredMark` on top of Plite's `AnchorGeometry` so ink marks and stroke-backed text stay locked to measured block, `[data-ink-box]` void, and text geometry across container widths, font sizes, CSS transform scale, and scroll offsets.

- [`4188dc15ad51ff792cf6f57f1caa37e34125aff0`](https://github.com/udecode/plate/commit/4188dc15ad51ff792cf6f57f1caa37e34125aff0) –

  - Move `ink-stroke-text` document records, `read.strokeText`/`read.strokeTexts`, `bindStrokeText`/`setStrokeTextMode`/`unbindStrokeText`, `encodeInkStrokePayload`, and stroke-text data types (`InkPlaybackStroke`, `InkStrokePlaybackPayload`, `InkStrokeTextBinding`, `InkStrokeTextBindingInput`, `InkStrokeTextMode`) onto `platejs/ink` (`BaseInkPlugin`) so headless and synced editors accept stroke-text documents without React
  - Remove 20 non-React `InkStrokeText` runtime exports from `platejs/ink/react` (keep `InkPlugin`, `InkContent`, and React anchor/playback types); call stroke-text playback and binding operations through `editor.plugin(InkPlugin)` or `editor.plugin(BaseInkPlugin)`, and import `encodeInkStrokePayload` and stroke-text data types from `platejs/ink`
  - Fix multi-view `InkPlugin` anchor host fallback across secondary unmounts and read-only previews, uniform coordinate projection in `renderInkPassageSvg`, and stroke-text widget rendering and click placement on inline-void, link, multi-leaf, and wrapped blocks

- [`b61bb907bedd0654dd66b06b0495d13544177002`](https://github.com/udecode/plate/commit/b61bb907bedd0654dd66b06b0495d13544177002) – Support line-box geometry, `TextQuoteSelector` fuzzy relocation, and `RelativeAnchorOffset` targets in `InkPlugin` (`measureAnchor`, `addAnchoredMark`, and `renderInkPassageSvg`), and batch `InkContent` layout frames with `requestMeasure`

- [`75ad381ebc941c8f352c882b698c22d001bb9727`](https://github.com/udecode/plate/commit/75ad381ebc941c8f352c882b698c22d001bb9727) – Add stroke-backed editable text bindings to `platejs/ink/react` so `InkPlugin` can render content-addressed, timeline-driven stroke playback directly over editable text blocks while keeping them selectable, editable, undoable, and exportable.

- [`7b9ed79a445d69e265be0bbcb0b44bdc4c8e95aa`](https://github.com/udecode/plate/commit/7b9ed79a445d69e265be0bbcb0b44bdc4c8e95aa) – Include optional `contentEditable?: false` on `RenderElementProps['attributes']` to reflect Plite's non-editable default for inline-void elements.

- [`5c64aac773df370b0b1ac7fbed64ef04897121b0`](https://github.com/udecode/plate/commit/5c64aac773df370b0b1ac7fbed64ef04897121b0) – Add `platejs/interchange` mirror, delegate Plate URL and CSS safety to `platejs/interchange`, and preserve numbered list continuity when importing DOCX review bindings.

- [`74f7d77469eb6aafbb4d9e2b87e002646e8196b2`](https://github.com/udecode/plate/commit/74f7d77469eb6aafbb4d9e2b87e002646e8196b2) – Compile editor commands and queries with each kit. Editors created through `platejs` keep their existing command surfaces. The standalone history plugin now provides linear undo and redo, and sync adds collaborative replay.

  Linear history clears undo and redo when a structural edit skips history. This prevents an older command from changing the wrong node. Use `CollabHistoryPlugin` to rebase history across structural edits.

  Use the browser inspector from `platejs/testing` with the mount's `inspect` option. Pass a React renderer explicitly when rendering static content with React components.

- [`4f47b9f40c652f0509e02e12af7203d2a9a72bcf`](https://github.com/udecode/plate/commit/4f47b9f40c652f0509e02e12af7203d2a9a72bcf) –

  - Round-trip paragraph `lineHeight` and non-list `indent` through DOCX import and export.
  - Decode pasted HTML margin indentation across `px`, `pt`, `em`, `rem`, `in`, `cm`, and `mm` units.
  - Reject direct nested `columnGroup` nodes inside `column` elements in the schema.

- [`96a1e8fe0993c4a6ddbe7378f003a4aba9eb07bd`](https://github.com/udecode/plate/commit/96a1e8fe0993c4a6ddbe7378f003a4aba9eb07bd) –

  - Add `BaseLinkPlugin.api.parseDraft(input)` to normalize and validate link form drafts against `allowedSchemes` with safe percent-encoding and structured `empty`, `invalid`, and `disallowed` failure reasons.
  - Emit persisted HTML `id` anchors on `BaseBookmarkPlugin` and durable non-fill `BaseHeadingPlugin` elements without conflicting `id` writes, and resolve persisted `#heading-<id>` links (including percent-encoded IDs) in DOCX export.
  - Resolve owner-window `requestAnimationFrame` and `matchMedia` safely in `BookmarkPlugin.api.jump` and `navigateToTocHeading`, and preserve root scope in `BookmarkPlugin.api.jump`.

- [`f8484dc9cf18a6659ddcaf1bc8ef38efeec25159`](https://github.com/udecode/plate/commit/f8484dc9cf18a6659ddcaf1bc8ef38efeec25159) –

  - Collapse `BaseLinkPlugin` updates to `upsert` and `unwrap`, removing `insert`, `wrap`, `upsertText`, and `exitEnd`, plus `rangeBeforeOptions`, `defaultLinkAttributes.href`, and unused link option/definition type aliases (`LinkAttributes`, `BaseLinkPluginState`, `CreateLinkNodeOptions`, `UnwrapLinkOptions`, `WrapLinkOptions`, `UpsertLinkOptions`, `BaseLinkDefinition`, `LinkDefinition`)
  - Preserve existing link nodes when expanded-selection link wraps are refused by schema rules, preserve `target` on `link.upsert` unless explicitly passed, and preserve live selection when `at` is passed
  - Strip leading wrappers and trailing sentence punctuation in typed autolinks, recognize `www.` domains in `defaultParseUrl`, and fix balanced parentheses, UTF-16 emoji offsets, formatted labels, and inline-void safety in `LinkRules.markdown`
  - Fix multi-block URL paste when `keepSelectedTextOnPaste` is `false` and align Markdown bare-URL detection across link and table serialization

  **Migration:** Replace `editor.update.link.insert(...)`, `editor.update.link.wrap(...)`, and `editor.update.link.upsertText(...)` with `editor.update.link.upsert(...)` (pass `at` directly instead of `insertNodesOptions.at`, and pass `target: null` or `target: undefined` to unset `target`). Remove `rangeBeforeOptions` from `LinkPlugin.configure({ initialState })`, and use inferred types or `LinkElement` instead of the removed type aliases.

- [`e7c50c9f3b8585f0ffe5dc0568434ee17a9609c3`](https://github.com/udecode/plate/commit/e7c50c9f3b8585f0ffe5dc0568434ee17a9609c3) – Export `linkUrlValidation` for stored navigation URL schema properties and strip floor-refused optional `url` values during v53-to-v54 migrations.

- [`a049409362d3910ce249ab6ab678bf51c9ba4bf7`](https://github.com/udecode/plate/commit/a049409362d3910ce249ab6ab678bf51c9ba4bf7) – Keep list items intact when Backspace deletes a leading inline void or atom such as a mention directly after it.

- [`42d6b49431610fd6dd16335829751ec246fe58d0`](https://github.com/udecode/plate/commit/42d6b49431610fd6dd16335829751ec246fe58d0) –

  - Refuse `BaseListPlugin.update.restart()` on non-writable (locked) blocks and initialize `checked: false` when inserting or upserting a task list item.

- [`a430d97bee00a0a52bf5af097d674ad795cc0f7d`](https://github.com/udecode/plate/commit/a430d97bee00a0a52bf5af097d674ad795cc0f7d) – Throw an actionable install error in `platejs/markdown` when optional peer dependencies (`remark-parse`, `remark-stringify`, or `unified`) are missing instead of a raw module resolution error.

- [`6d52a70331b17c5c22e2b561f1d1a627af6122c4`](https://github.com/udecode/plate/commit/6d52a70331b17c5c22e2b561f1d1a627af6122c4) – Add native `[[wikilink]]`/`![[embed]]` Markdown support to `BaseReferencePlugin`, span-preserving Markdown parse/serialize APIs (`parseMarkdownWithSpans`, `serializeMarkdownPreservingSpans`, `createMarkdownBridgeCodec`) to `platejs/markdown`, and filesystem bridge re-exports with frontmatter/embed projection to `platejs/workspace`

- [`93af01d1961d61d84b5e404cc5130d5f48d271f3`](https://github.com/udecode/plate/commit/93af01d1961d61d84b5e404cc5130d5f48d271f3) – Merge derived-read React hooks (`useEditorState`, `useEditorRuntimeState`, `useRuntimeState`, `useRootState`, and `useEditorViewState`) into `useEditorSelector` with both context and explicit-editor overloads plus view-state `dependsOn` tokens (`'authored'`, `'composing'`, `'focused'`, `'readOnly'`, and `'view'`).

- [`6c5224f8d2f143cc17883556a83040da95978ea4`](https://github.com/udecode/plate/commit/6c5224f8d2f143cc17883556a83040da95978ea4) –

  - Emit `moveFrom` and `moveTo` tokens alongside `delete` and `insert` in `data-editor-authored-kind` for paired move suggestions
  - Enable Suggesting-mode table row moves, column moves, and stored-rectangular cell merge and unmerge in `BaseTablePlugin`
  - Export and import paired move suggestions as native Word `w:moveFrom` and `w:moveTo` ranges with bookmarks in `platejs/docx`
  - Support `move` and cell-unit `grid` authored change parts in `createEditorAgent`

- [`6058697db5b6980a9a902061dafd5975607fba19`](https://github.com/udecode/plate/commit/6058697db5b6980a9a902061dafd5975607fba19) – Re-export multi-tab sync coordination APIs across `platejs/sync`, `platejs/sync/local`, `platejs/sync/server`, `platejs/workspace`, `platejs/workspace/server`, and `platejs/workspace/query`.

- [`ff9f40abf33d01a178a26864d39348d4cbaa8148`](https://github.com/udecode/plate/commit/ff9f40abf33d01a178a26864d39348d4cbaa8148) –

  - Re-export `defineRecordSet`, fractional-index helpers, and record CRDT primitives from `platejs`.
  - Declare `BaseInkPlugin` `ink-digitized` as a typed `mutable: true` record set and update digitized metadata atomically without dropping and recreating records.

- [`a4811c95a5e6a1dc1c61bc0c01fa9875185ad069`](https://github.com/udecode/plate/commit/a4811c95a5e6a1dc1c61bc0c01fa9875185ad069) –

  - Resolve Shadow DOM targets via `event.composedPath()` in `NodeSelection` keydown and pointer-end listeners so arrow navigation and `lostpointercapture` work inside a `ShadowRoot`.
  - Route `NodeSelection` arrow selection updates through `setShownSelectionAsView` so authored preview views lift projected paths to stored targets.

- [`6f90bfe1106c1f13a09c9b6114060e650bd759ce`](https://github.com/udecode/plate/commit/6f90bfe1106c1f13a09c9b6114060e650bd759ce) – Mirror `plitejs` outbox retry backoff, dead-letter quarantine (`OUTBOX_DEFAULT_MAX_ATTEMPTS`, `OUTBOX_MAX_ATTEMPTS`, `computeOutboxBackoffMs`, `outboxIntentStatus`, `nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, `nextOutboxDeadline`), named-root structural identity preservation, and two-way federated sync mount primitives (`defineFieldOwnershipLedger`, `createExternalMountTrigger`, `applyExternalMountInbound`, `deliverExternalMountOutbox`) across `platejs`, `platejs/sync/server`, and `platejs/workspace`.

  **Migration:**

  - Rename `OutboxIntent.attempts` to `OutboxIntent.attemptCount`.
  - Replace `SyncOutboxListOptions.includeAcked` with explicit `statuses?: readonly OutboxIntentStatus[]`.
  - Custom `SyncStorage` implementations must implement `nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, and `nextOutboxDeadline`.

- [`8a724d70f69c3f9025bd7900d3c932134c846b0b`](https://github.com/udecode/plate/commit/8a724d70f69c3f9025bd7900d3c932134c846b0b) –

  - Add opt-in `fitToContainer` support to `PaginationContent` in `platejs/pagination/react` to scale paged sheets on narrow viewports (including RTL layouts) without remounting `<EditorContent />`.
  - Derive DOCX export `<w:sectPr>` boundaries and story roots directly from top-level `sectionBreak` blocks (emitting a lossy `section-properties-change` diagnostic for tracked section-break changes in `review` mode), and preserve per-section `columns` and `size` in `platejs/page-chrome`.
  - Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, `DefinePageSettingsIndexOptions`, `PageSectionBreakEntry`, and `PageSectionOverride` from `platejs/pagination/react`.
  - Remove unused internal helper exports (`escapePageChromeHtml`, `escapePageChromeTypstMarkup`, `escapePageChromeTypstString`, `isPagelessWidthPreset`, `isValidTypstLabelSlug`, `normalizePagelessWidthPreset`, `isRepeatingHeaderRow`, and `splitTableHeaderRows`) from `platejs/page-chrome`.

- [`b0e35bbc83fe708a2385d2dde47911436c89d281`](https://github.com/udecode/plate/commit/b0e35bbc83fe708a2385d2dde47911436c89d281) –

  - Auto-attribute Plate editor and view commits from `createEditor({ userId })` and `createEditorView(editor, { authorId })` so `editor.api.history.undo({ authors })`, `redo({ authors })`, and `revert` work across text, suggestions, and ink marks without manual `author` options.
  - Add `ignoredOrigins` and `trackedOrigins` to `HistoryPlugin` state, forward `filter` and `onMissingParent` in `useEditorHistory`, and re-export causal history types from `platejs/history` and `AuthoredRewindTarget` from `platejs/authored`.

- [`c39072c1c5e99cd73286a48ba1b40c5a7e3dbda9`](https://github.com/udecode/plate/commit/c39072c1c5e99cd73286a48ba1b40c5a7e3dbda9) – Add optional `withHistory` callback to `CreateCommentThreadInput` on `BaseCommentsPlugin` for atomic record-only history writes after comment creation commits, and include margin notes in `BaseInkPlugin.read.passages` with `margin` side metadata on `InkPassageMark`.

- [`49137823e614c0ef02165eea0f61391e026d6820`](https://github.com/udecode/plate/commit/49137823e614c0ef02165eea0f61391e026d6820) –

  - Forward `schema.records` declarations from `definePlugin` into the compiled editor schema so plugins can register typed CRDT record sets with `defineRecordSet`.

- [`ab72505b5b43fb15cba359ef685bbf94f9e74d6f`](https://github.com/udecode/plate/commit/ab72505b5b43fb15cba359ef685bbf94f9e74d6f) – Preserve attached document records across `createEditor` initialization, static view projection, HTML serialization, DOCX import, field filling, agent projection, and document migrations

- [`31c2691aa8ec47e41db888c148a627a220b1968d`](https://github.com/udecode/plate/commit/31c2691aa8ec47e41db888c148a627a220b1968d) – Keep `Alt`, `Ctrl`, and `Meta` arrow shortcuts browser-owned on `ResizeHandle` and skip already-prevented file drags and drops in `UploadPlugin`

- [`3bc1dd7d101fe61723d43b35d6ada609be56c7c6`](https://github.com/udecode/plate/commit/3bc1dd7d101fe61723d43b35d6ada609be56c7c6) –

  - Remove the legacy `scope` string option from `useElementSelector` and throw when called outside a matching `ElementProvider` (pass a plugin descriptor as the first argument to scope to an ancestor element).
  - Add explicit `editor`, field-key, and `{ equalityFn }` support to `useViewStore`, matching `usePluginStore`, and stop explicit-editor `usePluginStore` and `useViewStore` calls from subscribing to editor context changes.
  - Remove `zustand` from `platejs` runtime dependencies.

- [`382339fb20a33370b30bccd906c0754eb84a4d6e`](https://github.com/udecode/plate/commit/382339fb20a33370b30bccd906c0754eb84a4d6e) –

  - Fix `usePlateModelRevision` to subscribe only to `$configuration` publication commits instead of every editor commit, preventing unnecessary re-renders during typing, selection, focus, and blur.
  - Fix `useRootEditor` to resolve under `EditorController` and `EditorProvider` while preserving editing-area lock isolation inside `EditorContent`.
  - Fix `EditorProvider` `useEditorContainerRef` and `useEditableRef` to read live mounted refs, stabilize `EditorContainer` container ref attachment across active view switches, and fix `EditorContentView` nested lock detection and `scrollSelectionIntoView` handler freshness.

- [`8e5dcd322d552cba2d813f5b7f950931baeeecd1`](https://github.com/udecode/plate/commit/8e5dcd322d552cba2d813f5b7f950931baeeecd1) – Re-export `EditorRecordConstraintError`, `createRecordConstraintsAnalyzer`, `computeCriticalPath`, and the multi-key grouping, 2D `pivot`, Kanban `groupedTopK`, AVL `interval`, and Gantt `schedule` query types from `platejs`, `platejs/diagnostics`, `platejs/calc`, and `platejs/workspace/query`

- [`805131aedbf0bfcd0d966882d1bde4f45c33b432`](https://github.com/udecode/plate/commit/805131aedbf0bfcd0d966882d1bde4f45c33b432) – Remove remaining `lodash` runtime imports from table and AI modules

- [`132c1cee796c088490a851eeb96810f012bc3807`](https://github.com/udecode/plate/commit/132c1cee796c088490a851eeb96810f012bc3807) – Rename `platejs/react` plugin attributes type `NodeProps` to `NodeAttributes` so `platejs/react` re-exports core `NodeProps`

  **Migration:** Update plugin `render.attributes` type annotations from `NodeProps` to `NodeAttributes`:

  ```tsx
  import type { NodeAttributes } from 'platejs/react';
  ```

- [`0d0f1218721e07f9dc179a3bf4130db2e4ca8771`](https://github.com/udecode/plate/commit/0d0f1218721e07f9dc179a3bf4130db2e4ca8771) – Re-export resilient range and line-box anchor primitives (`captureTextQuoteAnchor`, `relocateTextQuoteAnchor`, `isTextQuoteAnchor`, `isRelativeAnchorOffset`, `editor.read.authored.viewBlocks`) and rebound React hooks (`useRangeAnchorGeometry`, `useRangeAnchorGeometryFrame`, `useLineBoxAnchors`, `useLineBoxAnchorsFrame`)

- [`b7b5f91fc01a263057a345dccc5da389dcbc4941`](https://github.com/udecode/plate/commit/b7b5f91fc01a263057a345dccc5da389dcbc4941) –

  - Fix table `Backspace` after a table with a node-selected empty paragraph and route table `NodeSelection` reads directly through `state.selection.value()`
  - Fix Shadow DOM and nested-editor pointer and right-click containment in `NodeSelection`
  - Remove internal `EditorTargetRuntime` and `TargetFreshnessRequest` re-exports from root barrels

- [`fc5b3e790f4f593ce5ea0b5a9337b9e3b2711285`](https://github.com/udecode/plate/commit/fc5b3e790f4f593ce5ea0b5a9337b9e3b2711285) – Record comment `resolve` and `reopen` in session undo (with per-call `history` option), remove `BaseDatabasePlugin` `replayWrite` store/API, and return native `skipped` results from `createDatabaseHistory`

  **Migration:** Register database history replay directly with `editor.api.history.register(databaseWriteEffect, { replay: history.replayWrite })` instead of setting `replayWrite` on `BaseDatabasePlugin` state.

- [`42466df87634936cb46d2dfc561fb3bbbb0baee6`](https://github.com/udecode/plate/commit/42466df87634936cb46d2dfc561fb3bbbb0baee6) – Export shared comment command helpers from `platejs/comments`, app shortcut guards and label formatting from `platejs/react`, and workspace search text helpers from `platejs/workspace/query`

- [`31db6a0b9fab55b976145ac2aa99e74a1bf61ad6`](https://github.com/udecode/plate/commit/31db6a0b9fab55b976145ac2aa99e74a1bf61ad6) –

  - Export `platejs/spatial` mirroring `plitejs/spatial` by identity, and re-export `useSyncRemoteRecordSelectionIds` / `useSyncRemoteRecordSelection` from `platejs/sync/react`.
  - Migrate `platejs/board/react` spatial indexing and move/resize snapping onto `platejs/spatial` and remove the `rbush` dependency.

- [`d29e8806518eb1f5d5e8b7c396c8290792f22029`](https://github.com/udecode/plate/commit/d29e8806518eb1f5d5e8b7c396c8290792f22029) – Re-export `SpeculativeLane` core APIs and React hooks (`useSpeculativeLanes`, `useSpeculativeLane`) and back `CopilotPlugin` inline ghost completions with `SpeculativeLane` for zero-history-pollution streaming

- [`396aa63a30ad026b0d7c473d8610eecbe404bdbb`](https://github.com/udecode/plate/commit/396aa63a30ad026b0d7c473d8610eecbe404bdbb) – Cache projected static editor views across structurally identical `{ children, roots, records, meta }` document wrappers in `platejs/static`.

- [`69408a3a3a0f13e47fcc529bbca8ad940bc125c6`](https://github.com/udecode/plate/commit/69408a3a3a0f13e47fcc529bbca8ad940bc125c6) – Strip Markdown table alignment separators and raw Markdown markers from `evaluateSearchOrAskQuery` hit snippets.

- [`e17e3451a658682d774230d3eacdbcf00cebeb6e`](https://github.com/udecode/plate/commit/e17e3451a658682d774230d3eacdbcf00cebeb6e) – Re-export structured selection and bookmark APIs and migrate `TablePlugin` cell selection to `GridCellSelection`

  - Re-export `MultiRangeSelection`, `GridCellSelection`, `SelectionBookmark`, `NodeDecoration`, and `createSelectionBookmark` / `mapSelectionBookmark` / `resolveSelectionBookmark` / `isSelectionBookmark` from `platejs`.
  - Migrate `BaseTablePlugin` and `TablePlugin` rectangular table cell selection onto `GridCellSelection` and zero-re-render `NodeDecoration` painting.
  - Remove `MultiBufferSelection` from `platejs/workspace` in favor of `MultiRangeSelection | TextSelection | null`.

  **Migration:** Code inspecting `editor.read.selection.value()` for table cell selections should handle `SelectionApi.isGrid(selection)` alongside `SelectionApi.isNode(selection)` (or read `editor.read.selection.nodes()` / `editor.read.selection.grid()`). Replace `MultiBufferSelection` imports from `platejs/workspace` with `MultiRangeSelection | TextSelection | null` from `platejs`.

- [`d8b49a85fb4dea453e3088358952ce7b8adf4910`](https://github.com/udecode/plate/commit/d8b49a85fb4dea453e3088358952ce7b8adf4910) –

  - Validate stored CSS values on `BaseFontColorPlugin`, `BaseFontBackgroundColorPlugin`, `BaseFontFamilyPlugin`, and `BaseFontSizePlugin` (`validationVersion: 1`, which updates compiled schema fingerprints for editors installing those plugins) and strip unsafe legacy v53 style values in `migrateV54`
  - Enforce CSS safety across Markdown `<span style="...">` parsing and serialization (`markdown-unsafe-content`) and `inject.nodeProps` inline styles while preserving quoted font names and escaped CJK font families
  - Confine `BaseFormattingPlugin` (`clear` and `apply`) to writable nodes so locked and `readOnly` elements stay untouched while unlocked siblings still update
  - Veto input rules inside `BaseKbdPlugin`, guard `BaseStylePlugins` Docs paste detection when `document.body` is null, and release `FormatPainterPlugin` anchors on presentation release while disarming `once` brushes only after commit

- [`caeaa41bd879e3700fdf87e5184e41ddb53c95cb`](https://github.com/udecode/plate/commit/caeaa41bd879e3700fdf87e5184e41ddb53c95cb) –

  - Re-export `SyncConnectedPeer` from `platejs/sync/server` and `SyncTokenResult` from `platejs/sync`.

- [`5374e4536435113fdfced95ebf1a7f98004cee5f`](https://github.com/udecode/plate/commit/5374e4536435113fdfced95ebf1a7f98004cee5f) – Leave `Ctrl+Tab`, `Alt+Tab`, and `Meta+Tab` to the browser instead of moving focus in `TabbablePlugin`

- [`fe390d590c1452356559c488b6f6a8c7bfd6b692`](https://github.com/udecode/plate/commit/fe390d590c1452356559c488b6f6a8c7bfd6b692) – Mirror `platejs/telemetry` (`createTelemetrySink`, `attachTelemetry`, `withTelemetry`, `exportTelemetryToOtel`, `createMemoryPressureGovernor`, `attachMemoryGovernor`) and `platejs/testing/sim` existence-oracle and work-count budget assertions

- [`411486a417b45bf696f25b38827b1e41d4024626`](https://github.com/udecode/plate/commit/411486a417b45bf696f25b38827b1e41d4024626) –

  - Add `platejs/timeline` deterministic scrubbable 60-fps timeline clock, keyframe track evaluator, and session/document record-set keyframe binding APIs.
  - Add `platejs/react` zero-re-render timeline hooks (`useTimeline`, `useTimelineFrame`, `useTimelineSelector`, `useTimelineTrack`) and layout-stable node/toolbar anchor geometry hooks (`useAnchorGeometry`, `useAnchorGeometryFrame`, `useRegisterAnchor`).

- [`b2270c8907bb6511f0e6ac32a89d86375cf16ace`](https://github.com/udecode/plate/commit/b2270c8907bb6511f0e6ac32a89d86375cf16ace) – Skip `TrailingBlockPlugin` corrections during remote collaboration and history replay updates so synced editors stay aligned with the confirmed room document and can apply kept offline edits without stale refusals.

- [`859a329fe50684926b3a632dffc7e6380f9ce032`](https://github.com/udecode/plate/commit/859a329fe50684926b3a632dffc7e6380f9ce032) – Mirror `defineTrigger`, `commitOrigin`, transactional sync outbox, durable projection cursors, durable TTL-leased actor presence, and fenced idempotent server turns from `plitejs` across `platejs`, `platejs/sync/server`, `platejs/sync/cloudflare`, and `platejs/ai`.

- [`b0e7e427a2323a586741aee4e1270395640081c7`](https://github.com/udecode/plate/commit/b0e7e427a2323a586741aee4e1270395640081c7) –

  - Add automatic table creation and single-cell fill or expansion when pasting uniform multi-row tab-separated text into `TablePlugin`
  - Decode RFC 4180 escaped internal quotes in tab-separated text and refuse structural table paste expansion on grid-locked tables

- [`c1aed33cb182a226d4ddecd31e09881bb207f78d`](https://github.com/udecode/plate/commit/c1aed33cb182a226d4ddecd31e09881bb207f78d) – Add `virtualized` prop (`boolean | EditorVirtualizationOptions`) to `EditorContent` and remove `VirtualizedEditorContent`.

  **Migration:** Replace `<VirtualizedEditorContent estimatedBlockSize={40} overscan={2} />` from `platejs/react/virtualized` with `<EditorContent virtualized={{ estimatedBlockSize: 40, overscan: 2 }} />` from `platejs/react`. 2D grid windowing (`useGridWindow`, `GridWindowMap`, `useSparseHeightMapViewport`) remains on `platejs/react/virtualized`.

- [`518dcba15f19380d401b074517a9aac3e5f9e16e`](https://github.com/udecode/plate/commit/518dcba15f19380d401b074517a9aac3e5f9e16e) – Unify list and block indentation under `BaseIndentPlugin.update.increase`/`decrease` with flat `IndentChangeOptions` (`at`, `match`, `mode`) and boolean return values, and remove `BaseListPlugin.update.outdent` and `OutdentListOptions`. Add `BaseListPlugin.update.set` for idempotent list kind, style (`null` resets), and task `checked` updates, narrow `toggle` to `{ type, at? }`, and return `boolean` from `clear`. Convert `ListType` and `ListStyle` to type-only unions, rename `BaseListDefinition` to `ListDefinition`, export `ListLevel`/`ListLevels`, and remove `isOrderedList` and `BULLETED_LIST_STYLES`. Add `Mod+Enter` task toggling and create unchecked tasks on `Enter` at the end of a checked task.

- [`628fbf4f4f92f91a1d6611e0eecfd75058d8fb95`](https://github.com/udecode/plate/commit/628fbf4f4f92f91a1d6611e0eecfd75058d8fb95) – Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, `GridContainerDOMProps`, `GridRowDOMProps`, `GridViewportJumpEvent`, `VirtualizedViewportJumpEvent`, and `announceViewportJump` across `platejs/pagination` and `platejs/react/virtualized`, and add O(K) `projectPageSettingsFromSectionBreaks`, `resolveEffectivePageSectionsFromBreaks`, and `collectPageChromePrintStoryRootKeys` helpers to `platejs/page-chrome`

- [`8ade6e19370cf363df0a635efe62cc28fd6b67d2`](https://github.com/udecode/plate/commit/8ade6e19370cf363df0a635efe62cc28fd6b67d2) – Speed up large-table row and column edits and large-document mounts by batching structural table mutations and trimming per-element React context and proxy overhead

- [`540b348e5c78456a7023b6ba46f11201e0ba911c`](https://github.com/udecode/plate/commit/540b348e5c78456a7023b6ba46f11201e0ba911c) – Support inline and block widget, replace, and atomic decorations in plugin `decorate` and `EditorStatic` (skipping non-mark and `static: false` decorations in DOCX export), and render `CopilotPlugin` ghost text through native inline widget decorations.

- [`2773cf9dfdadfeaa0e37b22356a9886c42b4f9f7`](https://github.com/udecode/plate/commit/2773cf9dfdadfeaa0e37b22356a9886c42b4f9f7) – Re-export workspace checkpoint bookmark, comparison, and branch lineage types from `platejs/workspace`

- [`148dc9f9e52b989bfbeb69726fa0df82002fbe03`](https://github.com/udecode/plate/commit/148dc9f9e52b989bfbeb69726fa0df82002fbe03) – Remove unused internal helper exports from `platejs/workspace/migrator`, `platejs/workspace/supertags`, `platejs/workspace/document-tabs`, and `platejs/workspace/synced-block` (`computeMigrationReportDigest`, `SUPERTAG_MAX_SHAPE_FILTER_DEPTH`, `applySupertagPropertyPatchToDocument`, `collectTabSubtreeRoots`, `DEFAULT_MAX_SYNCED_NODES`, `isSyncedRootKey`, `hasSyncedRoots`, `stripSyncedRoots`, `injectSyncedRoots`, `flattenSyncedDocument`, `isValidSyncedTransclusionRole`, `formatSyncedDocUrl`, and `renderSyncedDocumentMarkdown`), and deduplicate internal PKZIP STORE / CRC-32 encoding across workspace, database, and DOCX modules.

- [`76e463fc73aacbf69c717122b9a58ed9bd8cc813`](https://github.com/udecode/plate/commit/76e463fc73aacbf69c717122b9a58ed9bd8cc813) – Add `platejs/workspace`, `platejs/workspace/server`, and `platejs/workspace/react` re-exporting `plitejs/workspace*` along with `extractPlateDocProjection` and `createPlateDocProjection` for Plate documents.

- [`9c0cbe6af3929978d636d2839db0b99ec6272dd6`](https://github.com/udecode/plate/commit/9c0cbe6af3929978d636d2839db0b99ec6272dd6) – Harden `platejs/ai` and `platejs/ai/react` agent tools, pagination, and lifecycle

  - Remove `createAIDraftSession` and its draft-session types from `platejs/ai` and re-export `AIPlugin`'s draft types (`AIDraftActionResult`, `AIDraftCommentMatch`, `AIDraftMode`, `AIDraftSnapshot`, `AIDraftTableCellRecord`, `AIPluginStatus`) from `platejs/ai/react`.
  - Return `nextCursor: string | null` from `editor_list_suggestions` and `editor_list_comments`, return the created message ID as `commentId` in `editor_comment`, and map `block-locked` / `node-write-veto` update refusals to `'locked'` in `editor_suggest_edit` and `editor_set_ink_digitized`.
  - Reject invalid or mismatched `editorId` inputs on unnamed agents before calling `allow` in `registerEditorTools` and `createEditorAgent`.
  - Revive `useEditorAgent` in layout effect on React StrictMode remounts and apply runtime `debounceDelay` changes in `CopilotPlugin`.

- [`1545b786998225452c59ad06ebe5650baafc61aa`](https://github.com/udecode/plate/commit/1545b786998225452c59ad06ebe5650baafc61aa) –

  - Export `useInlineAIController` from `platejs/ai/react` to own inline Ask AI request context, streaming previews, read-only fencing, follow-up refinement, and transport abort settlement.
  - Export headless AI Block runtime utilities (`listAiBlockHeadingSections`, `collectAiBlockSections`, `computeAiBlockSourceHash`, `readAiBlockSourceRecord`, `setAiBlockSourceStorage`, `clearAiBlockSourceRecords`, `subscribeAiBlockSourceRecords`, `getAiBlockRefreshChanges`, `applyAiBlockRefresh`, `refreshAiBlock`) from `platejs/ai`, and remove `BaseAiBlockKit` from `platejs/ai`.
  - Make `executeApprovedTool` optional on `WorkspaceAiSessionClient` and `ExecuteWorkspaceAiToolProposalOptions`, and preserve edited `draftThread` messages across functional `setThreads` updates in `useWorkspaceAiSession`.
  - Enforce `SpeculativeLane` transaction session ownership, `onConflict` (`'abort'` / `'remap'`), aborted-tx lane retirement, displaced-lane retirement, and swapped/destroyed owner pruning in `platejs/core`.

- [`d349f6d94ef8b1b1902c64592abc0e0150ae70c5`](https://github.com/udecode/plate/commit/d349f6d94ef8b1b1902c64592abc0e0150ae70c5) –

  - Extend `platejs/ai` `createCitationSources` (`finalize` and `sanitizeEdits`) and export `stripCitationMarkers` to strip or remap inline `[n]` citation markers across structured `EditorEditItem` payloads and ungrounded assistant prose markers while preserving code blocks, escaped brackets, and Markdown links.

- [`46d35ccd392d2910f9ecbf0222201a1efdf4a497`](https://github.com/udecode/plate/commit/46d35ccd392d2910f9ecbf0222201a1efdf4a497) – Promote AI agents to first-class collaborative authors in `platejs/ai` and `platejs/ai/react`: unify `editor_suggest_edit` into `editor_edit` with decoupled `access: 'suggest' | 'edit'`, enforce an unconditional `'suggest'` ceiling across WebMCP contexts, publish anchor-mapped live agent presence (`presence`, `setPresence`, `subscribePresence`, `useEditorAgentPresence`, `useEditorAgentCaretGeometry`), and wire `createSyncServerAgent` to `server.setPresence` leases.

- [`aa86ce69c1de0e4e09822cd079529d9082afe537`](https://github.com/udecode/plate/commit/aa86ce69c1de0e4e09822cd079529d9082afe537) – Select newly inserted or replaced text after applying an inline AI draft (`AIPlugin.api.apply`) instead of collapsing the caret to the end.

- [`8c8beac1db4fc78775d24d1f8e817d559595cc80`](https://github.com/udecode/plate/commit/8c8beac1db4fc78775d24d1f8e817d559595cc80) – Replace `EditorVisibilityFilter`, `createAIEditPatchSession`, and `editor_debug_inspect` in `platejs/ai` with `EditorLens` confinement (`lens: 'allow-all' | EditorLens`), `commitAIEditBranch` over `editor.branch()`, and `MutationBudget` guards; speed up Plate `editor.branch()` forks.

  **Migration:**

  - Pass a `defineLens(...)` policy (or `'allow-all'`) to `lens`, or pass a lens-confined `EditorView` directly to `createEditorAgent`, `createSyncServerAgent`, `applyAIEditPatches`, `serializeAIWorkspaceContext`, `serializeAIEditContext`, `serializeAISelectionMarkdown`, `AIPlugin.api.start`, `CopilotPlugin`, and `useEditorAgent`.
  - Replace `createAIEditPatchSession` staging with `const branch = view.branch()`, `applyAIEditPatches(branch, edits, { access: 'edit', authorId, delivery: 'direct' })`, and `commitAIEditBranch(branch, view, { authorId, delivery, expectedRevisions, reason })`.
  - Remove `debug: true` from `getEditorTools` / `createEditorAgent` / `useEditorAgent` options.

- [`8ed01a665c9d1113a331d6262541df0996a0723b`](https://github.com/udecode/plate/commit/8ed01a665c9d1113a331d6262541df0996a0723b) –

  - Add `markdownToPlainText`, `citationSnippet`, `clipCitationSnippet`, `createCitationSources`, and citation matching helpers to `platejs/ai`, stripping Plate custom MDX tags (`<ai_block>`, `<database>`, `<synced_block>`, `<callout>`, `<column_group>`, `<toc>`, `<file>`, `<bookmark>`) and deduplicating repeated page citations.

- [`86110b8d3405262f7b831e42b3c824599cfeb5d2`](https://github.com/udecode/plate/commit/86110b8d3405262f7b831e42b3c824599cfeb5d2) – Replace `AIChatPlugin`, `useAIChat`, `AIChatRequestContext`, and `findQuotedSpan` with a zero-AI-SDK `platejs/ai` core (`getEditorTools`, `createEditorAgent`, `registerEditorTools`, `createAIDraftSession`, `AIPlugin`, `useEditorAgent`, `useWebMCP`) and remove `ai`, `@ai-sdk/react`, and `fastest-levenshtein` peer dependencies from `platejs`.

  - Add framework-agnostic document tools (`editor_read` with `outline` and visibility-filtered `includeSelection`, `editor_find`, `editor_suggest_edit` with `mode` and atomic multi-block/table-cell `edits`, `editor_list_suggestions`, `editor_withdraw_suggestion`, opt-in `editor_list_comments` with bounded plain-text `messages` and `changeId`, opt-in `editor_comment` targeting a `blockId`, `changeId`, or unresolved `threadId` reply, and opt-in `editor_debug_inspect`) backed by `writePolicy: 'propose-only'`, required recursive visibility filtering, default-deny remote media guards, and revision checks.
  - Add `registerEditorTools` and `useWebMCP` to expose multiplexed WebMCP tools (including optional `title`) per `(modelContext, prefix)` with `allow` gating, origin-grant matching, and abort teardown.
  - Add `createAIDraftSession` and `AIPlugin` (`PLUGINS.ai`) for detached streaming generation, provisional selection rewrites that land one minimal-diff suggestion on finish or stop, `<Locked>` placeholder rewrites via `editor.api.markdown.parsePlaceholders`, pinned table-cell rewrites, and cross-block comment range matching without `fastest-levenshtein`.
  - Require `filter` on `serializeAIEditContext` and `serializeAISelectionMarkdown`, and pass `projection: 'proposed'` conditionally when `AuthoredPlugin` is installed.
  - Retarget `CopilotPlugin` suppression to `AIPlugin` store state (`status === 'streaming'`, `status === 'reviewing'`, or `open`), and allow `CopilotCompleteOptions.body` to accept a `() => Record<string, unknown>` function resolved on each completion request.

  **Migration:** Replace `AIChatPlugin` and `useAIChat` with `AIPlugin`, `createEditorAgent`, and your own AI SDK `useChat` transport, remove `ai` / `@ai-sdk/react` / `fastest-levenshtein` peer expectations on `platejs`, and pass `filter` to `serializeAIEditContext` and `serializeAISelectionMarkdown`:

  ```tsx
  import { AIPlugin, useEditorAgent, useWebMCP } from 'platejs/ai/react';

  const plugins = [AIPlugin];
  ```

- [`8ae171652e3b9ec1010433cebf88b2fd8316bdc5`](https://github.com/udecode/plate/commit/8ae171652e3b9ec1010433cebf88b2fd8316bdc5) –

  - Remove `ElementStatePlugin`, `ElementStateApi`, `ElementStateDefinition`, `PLUGINS.elementState`, `AffinityPluginUpdate`, `AffinityEdgeNodes`, `editor.update.affinity.setSelection`, `DomPluginState['clipboardFormatKey']`, `DebugPluginState['isProduction']`, stale v1 `DebugErrorType` tags, `AnyObject`, `createHotkey`, and six unused root helper/type exports (`isPluginNodeClass`, `isPluginElementClass`, `WithRequiredName`, `PluginOwnUpdate`, `InferPluginReadGroups`, `InferPluginUpdateGroups`)
  - Move `isNominalPluginDescriptor` from `platejs` and `platejs/react` to `platejs/compiler`
  - Remove `process.env.NODE_ENV` checks from `DebugPlugin`, defaulting `logLevel` to `'error'` (dropping `api.debug.warn`, `info`, and `log` calls in development unless `logLevel` is raised) and `throwErrors` to `true` across all runtimes
  - Refuse disabling required core plugins (`debug`, `html`, `override`, `inputRules`) at `createEditor` time, and subtract statically disabled optional core plugins (`HistoryPlugin`, `AffinityPlugin`, `TransferPlugin`, `DOMPlugin`) from concrete editor types respecting last-wins plugin tuple order; erased `(editor: Editor)` helpers expecting `history` now reject history-disabled concrete editors, while `renderStaticHtml` accepts any `EditorReference`
  - Project default element updates method-by-method under application schema policies (`remove` and `set` stay available across policies, `insert` and `upsert` stay available under `root`-only schemas, and `toggle` stays omitted)
  - Tighten widened `tx.plugin(string)` to return `unknown`, restore `boolean` return types on `editor.update.nodes.unwrap` and `wrap`, specialize React plugin portal APIs, and narrow `.configure({ enabled: true })`
  - Reject unknown fields and array inputs with a `TypeError` in `definePlugin`, `.extend()`, `.configure()`, and `toReactPlugin()`, and refresh derived toggle eligibility across live Plite schema swaps

- [`670076fee4e1861f7c591ddc0ee97e6cc5f87042`](https://github.com/udecode/plate/commit/670076fee4e1861f7c591ddc0ee97e6cc5f87042) – Add optional `granularity: 'block'` mode to `AuthoredPlugin.api.proposeComparison` to emit one independently decidable change ID per changed top-level block in a single atomic commit while preserving locked blocks.

- [`d517524327726a9d13c26c41050dc047b770b15d`](https://github.com/udecode/plate/commit/d517524327726a9d13c26c41050dc047b770b15d) – Add opt-in `cascade: true` to `AuthoredDecision` (`at`, `changes`, and `groups`) on `AuthoredPlugin.update.decide` to decide requested cards or changes together with required same-author dependencies atomically in one commit and undo step while failing closed as `blocked` on foreign-author or opposite-verdict dependencies.

- [`4a10252ba8a75a3037cce0b21d37db4b8476a267`](https://github.com/udecode/plate/commit/4a10252ba8a75a3037cce0b21d37db4b8476a267) –

  - Re-export `kind: 'grid'` on `AuthoredChangePart` and `AuthoredGroupPart` from `platejs/authored` and handle `kind: 'grid'` in `editorAgent` stored-document visibility checks and suggestion summaries.
  - Guard `TablePlugin`'s iOS Safari clipboard bridge cleanup timer so it clears the DOM selection only if the selection still matches the bridged cell range.

- [`16c6afca8d2f1f16c083aa6a50b9975804206f76`](https://github.com/udecode/plate/commit/16c6afca8d2f1f16c083aa6a50b9975804206f76) – Re-export `AuthoredGroupQuery` and expose place-scoped `decide({ action, at, authorId? })`, optional `read.groups(query?)`, and `read.changes({ kind })` on `platejs/authored`.

- [`273b78e81c72c0e11cf420e6dc833c65a96bab31`](https://github.com/udecode/plate/commit/273b78e81c72c0e11cf420e6dc833c65a96bab31) – Replace `platejs/suggestion` and `platejs/suggestion/react` with `platejs/authored` (`AuthoredPlugin`, `suggestionColorOf`, `AUTHORED_COLOR_COUNT`) and `platejs/authored/react` (`AuthoredReactPlugin`, `useAuthoredGroups`, `useActiveAuthored`), remove `PLUGINS.suggestion` and `useSuggestionChanges`, add `useCommentThreadIndex` to `platejs/comments/react`, remove `users` and `CommentUser` from `BaseCommentsPlugin`, replace `subscribePending`, `subscribeVisibleThreadIds`, and `subscribeDraftThreadIds` with `subscribeSnapshot`, and scope comment `activeIds` per presentation via `api.activeIds()`, `api.setActive()`, and `api.subscribeActive()`.

  **Migration:** Import `AuthoredPlugin` from `platejs/authored` and `AuthoredReactPlugin`, `useAuthoredGroups`, and `useActiveAuthored` from `platejs/authored/react`. Move comment author profiles into a React context (such as copied `UserDirectoryProvider`), replace `subscribePending`/`subscribeVisibleThreadIds`/`subscribeDraftThreadIds` with `api.subscribeSnapshot`, and replace `store.get('activeIds')` with `api.activeIds()` and `api.subscribeActive()` (call `api.setActive()` on the mounted editor view rather than an unmounted model editor handle).

- [`8c3001be87cf7be433f0c3a29e0e87de1c11ecdd`](https://github.com/udecode/plate/commit/8c3001be87cf7be433f0c3a29e0e87de1c11ecdd) – Expose `data-editor-authored-url-before`, `data-editor-authored-url-after`, and `title` attributes on authored link URL edits.

- [`3a568a1a718270551a0585ee86b0c2d8e2145272`](https://github.com/udecode/plate/commit/3a568a1a718270551a0585ee86b0c2d8e2145272) –

  - Fix `BlockPlaceholderPlugin` drawing its placeholder on top of the editor `placeholder` when the editor holds only an empty list item. Only the editor placeholder shows there now, and an editor without a `placeholder` still shows the block placeholder on that item.

- [`00f2e7d33a48eaee4fdbdbef9bb1893af0d6cfee`](https://github.com/udecode/plate/commit/00f2e7d33a48eaee4fdbdbef9bb1893af0d6cfee) –

  - Show `BlockPlaceholderPlugin` placeholders on a focused single empty block when `EditorContent` does not set a `placeholder` prop.

- [`29eff88491bce2a6d420726aa87954a6a0727827`](https://github.com/udecode/plate/commit/29eff88491bce2a6d420726aa87954a6a0727827) –

  - Hide `BlockPlaceholderPlugin` placeholders during IME composition across React-adapted and native blocks and restore them if composition is cancelled.

- [`3c4e8bf4c3552ec476bb6ba8cee7811de5522560`](https://github.com/udecode/plate/commit/3c4e8bf4c3552ec476bb6ba8cee7811de5522560) – Replace `BlockPlaceholderPlugin` `placeholders` and `query` state with a single `placeholder` string or resolver callback, rename `BlockPlaceholderQueryContext` to `BlockPlaceholderContext`, export `BlockPlaceholderResolver`, and suppress double placeholders on single empty container blocks when `EditorContent` has a `placeholder` prop.

  **Migration:** Replace `placeholders` and `query` with `placeholder`:

  ```tsx
  BlockPlaceholderPlugin.configure({
    initialState: {
      placeholder: ({ path, type }) =>
        path.length === 1 && type === 'paragraph'
          ? 'Type something...'
          : undefined,
    },
  });
  ```

- [`2d4af6281056d4c6c3da4042de3f338dedd84589`](https://github.com/udecode/plate/commit/2d4af6281056d4c6c3da4042de3f338dedd84589) –

  - Fix `editor.plugin(BlockquotePlugin).update.untab()` and Shift+Tab lifting the wrong paragraphs when a blockquote selection spans ten or more children or crosses nested blockquotes.

- [`33eb62505f0512f99da91ed324bf3a92a018db5c`](https://github.com/udecode/plate/commit/33eb62505f0512f99da91ed324bf3a92a018db5c) –

  - Replace `useArrowPath` and its `BoardArrowPath` type in `platejs/board/react` with three components that draw an arrow inside its `BoardShape`. `BoardArrowPath` is an SVG `path` between the arrow's ends, `BoardArrowhead` is an SVG `g` that draws its children at the arrow's end, and `BoardArrowLabel` is a `div` centered on the arrow's middle. An arrow follows a moved, dragged or resized shape without a render. The components draw the straight arrow the board stores.

  **Migration:** Copy the `board` registry item again with all its files, because the static arrow draws the head that `board-styles` exports as `ARROW_HEAD`. In your own arrow renderer, remove the `useArrowPath(element)` call and its early return, then draw the path and head in an SVG and the label beside it. A press picks an arrow only when it lands on one of the arrow's elements, so keep a wide transparent path with `pointerEvents="stroke"`:

  ```tsx
  <BoardShape {...props}>
    <div className="absolute top-0 [left:0]" contentEditable={false}>
      <svg
        className="pointer-events-none overflow-visible"
        height={1}
        width={1}
      >
        <BoardArrowPath
          pointerEvents="stroke"
          stroke="transparent"
          strokeWidth={14}
        />
        <BoardArrowPath fill="none" stroke="currentColor" />
        <BoardArrowhead>
          <polygon fill="currentColor" points={ARROW_HEAD} />
        </BoardArrowhead>
      </svg>
    </div>
    <BoardArrowLabel>{props.children}</BoardArrowLabel>
  </BoardShape>
  ```

- [`df47a83b35087f809937f4f1e8a203160c618e1b`](https://github.com/udecode/plate/commit/df47a83b35087f809937f4f1e8a203160c618e1b) –

  - Add `exportPicture({ format, kit })` to `useBoardActions()` in `platejs/board/react`. It draws the board, or the selected shapes and frames, as a PNG or an SVG with the static plugins in `kit`, which may be a promise such as a dynamic import. It resolves `null` when there is nothing to draw, and rejects when the board is not on the page.
  - Add the `BoardPicture`, `BoardPictureOptions` and `BoardPictureWarning` types. A picture's warnings name each image it could not read and each shape it could not draw, and say when a font could not be embedded or a large PNG was scaled down.

- [`99a2bf131186289577856e7a235cf46a5da29c6f`](https://github.com/udecode/plate/commit/99a2bf131186289577856e7a235cf46a5da29c6f) –

  - Add free text to boards (`BaseBoardTextPlugin`, `BoardTextPlugin`, `setTool('text')` with the `T` shortcut, and double-clicking an empty spot on the board). Clicking places auto-sized text that grows in width and height as you type (`autoSize: true`); dragging or resizing locks a fixed wrapping width (`autoSize: false`). In Editing mode, leaving an unmodified newly clicked text box discards it without adding an undo step. Typing near a board edge pans the camera to keep the caret in view without changing the document, and `exportPicture` measures both width and height of auto-sized free text.

- [`e016be1f47a5eaf31b7ce817fc69c0d6f5dd1802`](https://github.com/udecode/plate/commit/e016be1f47a5eaf31b7ce817fc69c0d6f5dd1802) –

  - Remove unused `BoardDefinition` type export from `platejs/board`; use `typeof BaseBoardPlugin` or `DefinitionOf<typeof BaseBoardPlugin>`.
  - Make `BoardShape` resize handles (`[data-board-handle]`) render neutral geometry with no inline fill or border, and hide them when the board view or shape is read-only or locked. **Migration:** Custom `BoardShape` consumers should style `[data-board-handle]` in CSS (for example `[&_[data-board-handle]]:border [&_[data-board-handle]]:border-ring [&_[data-board-handle]]:bg-background`).
  - Respect `BaseLockPlugin` locks across board views, handles, drag/resize/eraser/edit gestures, style targets, and frame moves holding locked shapes while keeping locked shapes selectable, copyable, and Alt-drag-copyable.
  - Fix `schema.override` for `boardFrame` and `boardArrow` (including swapped element type names) and export custom `defineBoardShape` text on `text/markdown` clipboard copy without conflicting with explicit shape Markdown encoders.

- [`3c797e0b7d96faf75aa0483e024bba62eaa2d0db`](https://github.com/udecode/plate/commit/3c797e0b7d96faf75aa0483e024bba62eaa2d0db) –

  - Fix board clipboard shortcuts inside Shadow DOM and modal dialogs, skip arming the transient clipboard bridge on read-only or locked operations, and recover board keyboard input immediately when no clipboard event follows
  - Fix board Escape handling inside modal dialogs, multi-board clipboard fallback, and cross-realm iframe camera and toolbar guards

- [`6e1a89e2e56fc2197a7af9dec019563e2ef05019`](https://github.com/udecode/plate/commit/6e1a89e2e56fc2197a7af9dec019563e2ef05019) – Add `'image'` to `BoardShapeDescription['kind']` (reporting child caption or `alt` text), announce keyboard-placed free text, mark active keyboard-resize corners with `data-board-resize-corner`, coalesce held arrow-key nudges into one undo step, and keep sibling boards and portaled menus isolated on `Escape`.

  **Migration:** If your `BoardMessages` implementation maps `BoardShapeDescription['kind']` exhaustively, add an `image` label:

  ```ts
  const KINDS: Readonly<Record<BoardShapeDescription['kind'], string>> = {
    arrow: 'Arrow',
    frame: 'Frame',
    geo: 'Shape',
    image: 'Image',
    note: 'Note',
    shape: 'Shape',
    stroke: 'Line',
    text: 'Text',
  };
  ```

- [`4e9f2d3bcda0d476a59ebda9e04fefa8bb8f825a`](https://github.com/udecode/plate/commit/4e9f2d3bcda0d476a59ebda9e04fefa8bb8f825a) – Fix board live-region page height overflow, `isUrl`-approved browser `blob:` upload completion, and single-step URL autolinking when pasting onto an empty board

- [`92fa1008184872991b66957271c4bea0f891f2a9`](https://github.com/udecode/plate/commit/92fa1008184872991b66957271c4bea0f891f2a9) – Allow moving paragraphs inside board notes when no Yjs binding is installed while keeping shape moves refused

- [`e6f889312c29b350923f0532445c42d67b5375d8`](https://github.com/udecode/plate/commit/e6f889312c29b350923f0532445c42d67b5375d8) – Keep the caret inside an edited board note or shape when clicking empty paper or padding outside its text

- [`197d09b39005fad87d1a78f2b3e018d9f05c0159`](https://github.com/udecode/plate/commit/197d09b39005fad87d1a78f2b3e018d9f05c0159) –

  - Grow board notes with their text while keeping each note's stored size as its height floor, update bound arrows and hit tests to the grown height, preserve dragged heights on resize and drawn arrow ends when a note is removed, and measure static notes marked with `data-board-text` during `exportPicture` so exported notes and arrows draw whole.

- [`0fe05e37d756fc10b2a2465de1fb823b64e4a876`](https://github.com/udecode/plate/commit/0fe05e37d756fc10b2a2465de1fb823b64e4a876) –

  - Paste text or a link onto a focused board to add it as a selected note at the pointer, or at the view's center when the pointer is off the board. One undo removes it.
  - Paste or drop picture files onto a board to upload them as image shapes, in a row centered on the pointer or the drop point.
  - Upload the file of a picture copied from a web page when its link does not load, so the picture still lands on the board.
  - Add `upload(files)` to `useBoardActions()` to upload picture files, such as ones from a toolbar's file picker. Read `takesPictureFiles` through `useBoardView` to disable that button on a board that takes no picture files.
  - Add `fitsAfter(key)` to the upload plugin's API to ask whether another file's placeholder fits after an upload placeholder, such as before a file picker opens for several files.

- [`75b505a6a29c0e91cfdf08b2a65b126dd5a5cc2c`](https://github.com/udecode/plate/commit/75b505a6a29c0e91cfdf08b2a65b126dd5a5cc2c) –

  - Fix board pen lines, geo shapes and notes whose type an app renames through `schema.override`. They now draw, erase, take the toolbar's styles and get announced like shapes of the default type.

- [`78e5525b3ada54bc21e20c29d5933ecc2c84a4cc`](https://github.com/udecode/plate/commit/78e5525b3ada54bc21e20c29d5933ecc2c84a4cc) –

  - Place each board shape's root in a `div` that carries the shape's box, stacking rank and drag offset, and make the root fill it. Read a shape's inline `left`, `top`, `width`, `height`, `z-index` or `translate`, and its `offsetLeft` and `offsetTop`, on the root's `parentElement`. A private `@layer board-shapes` style rule prepended to the root makes the wrapper take no press and restores `pointer-events: auto` on `[data-board-shape]` (set `inert` on an ancestor to disable pointer input on a board). The root keeps its `className`, marks and non-placement `style`, uses `box-sizing: border-box`, and ignores `all`, offsets, margins, `width`, `height`, `position` and grid placement or self-alignment keys from `style`.

- [`83517ee62917c69f51a3c71da24629295e06862b`](https://github.com/udecode/plate/commit/83517ee62917c69f51a3c71da24629295e06862b) –

  - Add `read.board.strokePath(id)`, which returns the SVG path a board draws for a pen line, or `null` when `id` names no pen line. It needs no mounted board.
  - Move `BoardStrokePath` from `platejs/board/react` to `platejs/board`. Import it from `platejs/board`.

- [`b95a34e409e41f5b9e28f0fa6e2f9220a3af57f7`](https://github.com/udecode/plate/commit/b95a34e409e41f5b9e28f0fa6e2f9220a3af57f7) – Fix board keyboard shortcuts and clipboard inside open shadow roots, under Caps Lock and non-Latin keyboard layouts, on `Mod+A` from a focused board with no shapes selected, and on extreme coordinates in copy placement and `fit`

- [`5db3b7edccd21e65de8c170b5fd8a60dd43017a8`](https://github.com/udecode/plate/commit/5db3b7edccd21e65de8c170b5fd8a60dd43017a8) – Preserve `data-editor-length` when `browserHandle` wraps a plain text host in an inner `[data-editor-string]` span.

- [`e34babfa07ff2886496c8265a523e611e56d341f`](https://github.com/udecode/plate/commit/e34babfa07ff2886496c8265a523e611e56d341f) – Resolve `HtmlPlugin` and `platejs/html` to a native inert `DOMParser` / `<template>` backend under the `"browser"` export condition (keeping CSS style inlining, full-tree sanitization, `[data-editor="true"]` root rules, and byte/node/depth limits while dropping `parse5` and `entities` from browser bundles; `workerd`, `worker`, `node`, and `default` stay on `parse5`). In browser builds, `parseHtml` and `editor.api.html.parse` omit `html-parser-recovery` diagnostics and report tree-path locations for `html-unsafe-content`; import `platejs/html/parse5` when you need `parse5` recovery diagnostics and UTF-16 code-unit source locations in the browser.

- [`972c50f6006c6681013def2d1d5b43e807e019a2`](https://github.com/udecode/plate/commit/972c50f6006c6681013def2d1d5b43e807e019a2) –

  - Add a `caret` plugin slot, rendered after the Editable, for UI that follows the caret. Inside it, `useEditor()` and the `editableRef` prop answer for the view that holds the caret, such as a board note, so a floating toolbar in this slot follows the caret into the note.
  - Remove `EditorSelectionView` and the `useSelectionView` hook from `platejs/react`.

  **Migration:** Drop the `<EditorSelectionView>` wrapper. Move UI that used it inside an editing area, such as a floating toolbar, from `afterEditable` to the `caret` slot:

  ```tsx
  const FloatingToolbarPlugin = definePlugin('floatingToolbar', {
    slots: { caret: () => <FloatingToolbar /> },
  });
  ```

- [`1268f0f44ce34f1472ed87d1889103e00c9498ec`](https://github.com/udecode/plate/commit/1268f0f44ce34f1472ed87d1889103e00c9498ec) –

  - Re-export chunked document sync and skeleton hydration APIs (`extractDocumentSkeleton`, `workspace.openSkeleton`, `useDocumentSkeleton`, `createWorkspaceSocketCodec`, and `WorkspaceQueryStore` `storeBlocks`) from `platejs/sync*` and `platejs/workspace*`
  - Re-export chunked E2EE snapshot helpers (`sealChunkedEncryptedSnapshot`, `openChunkedEncryptedSnapshot`, `createChunkedSnapshotAssembler`, `maxSnapshotPlaintextChunkBytes`) from `platejs/sync/local` and sparse virtualized viewport APIs (`createSparseHeightMapViewport`, `useSparseHeightMapViewport`, `VirtualizedEditorContent` `heightHint`/`onViewportRangeChange`) from `platejs/react/virtualized`

- [`905a369edb9258f1a1808b006a1bc473ce1a84c0`](https://github.com/udecode/plate/commit/905a369edb9258f1a1808b006a1bc473ce1a84c0) – Clear orphaned hard-affinity marks such as inline `code` and `kbd` when deletion removes the entire marked span

- [`5a26ec7221a4fce01157d915b61217f8aead08e9`](https://github.com/udecode/plate/commit/5a26ec7221a4fce01157d915b61217f8aead08e9) – Clear cross-root select-all projected overlays on plain pointer clicks so clicking text after Select All updates the selection immediately.

- [`6bcdfc8d9ac6880779da77dcaf506772c90a98a3`](https://github.com/udecode/plate/commit/6bcdfc8d9ac6880779da77dcaf506772c90a98a3) –

  - Fix `BaseTablePlugin`, `InputRulesPlugin`, and plain-text paste target checks to handle `MultiRangeSelection` and empty single-cell `GridCellSelection` targets cleanly.

- [`3e9f5f0906fa343cd4492ef449b65b5395e97275`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) –

  - Check a pasted Plate slice against the schema, and read the HTML or text beside it when the slice does not fit
  - Drop script addresses, MDX source code, and review marks from a slice that another page wrote
  - Report what a slice loses as `ClipboardDiagnostic` in `readClipboardSlice` and `onPasteResult`

- [`049c4329a56e3713b8ce5f64119890cb53a75960`](https://github.com/udecode/plate/commit/049c4329a56e3713b8ce5f64119890cb53a75960) – Disallow formatting marks inside `codeBlock` elements via `contentMarks: false` while keeping review metadata (`authored`) allowed, extend `CodeBlockRules.markdown` with `on: 'space'` and language-capturing `'space'`/`'break'` fences plus `normalizeLanguage`, align cross-block HTML/slice paste on the landing start block, check `lowlight.registered(language)` on highlight errors, strip disallowed formatting marks from single-text code blocks in `migratePlateV54CodeBlocks`, and remove `BaseCodeBlockPlugin`'s `read.entry`, `read.indentDepth`, `read.isEmpty`, and `update.resetBlock`.

  **Migration:**

  - Replace `editor.plugin(CodeBlockPlugin).read.entry()` with `editor.read.nodes.above({ type: CodeBlockPlugin })`.
  - Replace `read.isEmpty()` with `!NodeApi.string(block)` on the containing code block.
  - Replace `update.resetBlock()` with `if (editor.read.nodes.block({ type: CodeBlockPlugin })) editor.plugin(CodeBlockPlugin).update.toggle()`.
  - Apps that persisted unreleased `v54` beta envelopes or Yjs rooms with the pre-cut code-block schema fingerprint must strip formatting marks from `codeBlock` leaves or migrate from the prior beta fingerprint before reopening.

- [`11b3a12459d4541c352eff58300af4324f581f69`](https://github.com/udecode/plate/commit/11b3a12459d4541c352eff58300af4324f581f69) – Allow code block text edits, indentation, language changes, and structural conversions to record as proposals in Suggesting mode. `BaseCodeBlockPlugin` now uses `schema.content.text({ default: 'text', min: 1 })` without `max: 1` and removes its `authoredVeto`, while plain code blocks still canonicalize to a single text leaf and `BaseCodeHighlightPlugin` splits syntax decorations across multi-leaf code blocks.

- [`f7fa388cfbdc2cf18d132c8f71e6074d2174dc7c`](https://github.com/udecode/plate/commit/f7fa388cfbdc2cf18d132c8f71e6074d2174dc7c) –

  - Keep a code fence's info string after its language, such as `title="a.ts" {3-5}`, as the code block's `meta` through Markdown and HTML import and export

- [`e62440fb393b151160de3f01010b9755469bab2c`](https://github.com/udecode/plate/commit/e62440fb393b151160de3f01010b9755469bab2c) – Add reactive per-block `config.extensions` support to `createCodeMirrorAdapter` so per-block options such as line wrap reconfigure in place without remounting CodeMirror

- [`69a42cb8b6f113e5693654204d0b4d4f9473c16e`](https://github.com/udecode/plate/commit/69a42cb8b6f113e5693654204d0b4d4f9473c16e) –

  - Remove the `ExternalTextDispatchResult` re-export from `platejs/react` and remove duplicate local rollback from `createCodeMirrorAdapter`.
  - Preserve decorations across canonical CodeMirror resets and accept typing after unlocking a read-only code block whose composition ended without `compositionend`.
  - Add `slots.externalText` support to `EditorStatic` (`RenderElementSlots` and `PlateStatic`) so components using `slots.externalText` render cleanly in static output.
  - Implement `ExternalTextView.scrollIntoView` on `createCodeMirrorAdapter` so `FindBar` and `api.dom.scrollIntoView` reveal matches inside scrollable and tall CodeMirror blocks below sticky headers.
  - Fix `EditorView.lineWrapping` vertical boundary navigation and pure-DOM wrapped visual-row column entry (with wrap-point `assoc`) in `createCodeMirrorAdapter`.
  - Cache CSSOM decoration `style` serialization by object identity in a `WeakMap` and center wrapped or tall range targets inside `.cm-scroller`'s visible box during `scrollIntoView`.

- [`eff0999e8ba281964882aa5f776c7fc04d0f68c1`](https://github.com/udecode/plate/commit/eff0999e8ba281964882aa5f776c7fc04d0f68c1) –

  - Fix a CodeMirror code block dropping the next keystroke, paste, cut or drop when the editor resets its text during an input method composition, such as after a refused edit or a collaborator's change.
  - Keep a CodeMirror code block's caret where the editor puts it when the editor resets its text.
  - Fix a CodeMirror code block turning into a paragraph in WebKit browsers when an input method empties it.

- [`bc54649cc5f4ea1319e5bbe4725a91de2cf2a23e`](https://github.com/udecode/plate/commit/bc54649cc5f4ea1319e5bbe4725a91de2cf2a23e) – Re-export `SyncRoomEvent`, `SyncBroadcastMatch`, `SYNC_MAX_EVENT_BYTES`, `SyncPresenceMeta`, and `SYNC_MAX_PRESENCE_META_BYTES` from `platejs/sync` and `platejs/sync/server`. Upgrade `createAIDraftSession` to per-block revision anchoring, atomic single-commit `withdraw + propose` replacement, and direct refusal handling.

- [`5a19ae451e66d26fedbbed246830ffd98dbf2448`](https://github.com/udecode/plate/commit/5a19ae451e66d26fedbbed246830ffd98dbf2448) –

  - Remove `clearSyncCache`, `SyncPersistenceMode`, `SyncPluginOptions.persistence`, and `SyncStatus.saveFailed` from `platejs/sync`, rename `SyncApi.resetOutbox()` to `recover()`, and remove `remoteCursorDecoration` from `platejs/sync/react`
  - Add view-bound `useSyncApi()` and `AnyEditor | null` safety across `platejs/sync/react` hooks, expose `SyncStatus.decide`, re-export `SyncPresenceMeta` and `SYNC_MAX_PRESENCE_META_BYTES` from `platejs/sync/server`, and support synced-room conditional-head `applyDiff()` via `platejs/diff`

- [`c847832fac11ed9725e683eb162ddcb8bc9d5fa6`](https://github.com/udecode/plate/commit/c847832fac11ed9725e683eb162ddcb8bc9d5fa6) – Rename `platejs/layout` and `platejs/layout/react` to `platejs/column` and `platejs/column/react`, replace string percentage `column.width` with positive finite numeric flex weights (default `1`, omitted at default), add `resizeColumns`, `unwrap`, `removeColumn`, `insertColumn`, empty-column Backspace, symmetric HTML codecs, subtree/paste non-nesting, DOCX sibling percentage normalization, and v54 migration support

- [`576e4844fd0a0c383a7858ec9d7a4d5ee34f1110`](https://github.com/udecode/plate/commit/576e4844fd0a0c383a7858ec9d7a4d5ee34f1110) – Scope combobox store notifications to the active popup and skip selection reads while closed

- [`6016f0da5257dc6752e84cc43e51e7e96b73b0dc`](https://github.com/udecode/plate/commit/6016f0da5257dc6752e84cc43e51e7e96b73b0dc) –

  - Fix a comment thread whose text was deleted still reading as attached over nothing. Its range now reads `status: 'unavailable'` until its text comes back, such as through undo, and `idsAt` no longer answers it at the spot where its text was.
  - Refuse to create, send or publish a thread over a range that covers no letter and no embedded item, as for a draft whose selected text was deleted before it was sent. Starting a draft over such a range between two blocks takes the first block.
  - Load a saved thread whose range covers nothing as unavailable.
  - Notify attachment listeners when a thread's text is deleted or comes back, even when its range keeps the same points, and answer `pendingRange()` with `null` once the pending draft's text is deleted.

- [`dee395d68e25980340ce470257e16c1d37486ac5`](https://github.com/udecode/plate/commit/dee395d68e25980340ce470257e16c1d37486ac5) –

  - Move a comment thread with its text when a drag, or a paste that directly follows its cut in the same editor, moves all of that text, and back again on undo. Moving part of the text leaves the thread on the part that stays. Undoing a drag and the thread's creation, then redoing both, puts the thread back on its text.
  - Keep a comment thread on the rest of its text when Backspace or a cut that starts inside the thread joins other text to it, such as the next paragraph or same-style text after a bold word, instead of moving the thread onto the joined text.

- [`e9b33d9f8c68a2dba7cb5f145483cbb4f1e7671b`](https://github.com/udecode/plate/commit/e9b33d9f8c68a2dba7cb5f145483cbb4f1e7671b) –

  - Fix a comment thread stretching over replacement content when its text is replaced as part of a larger edit, such as `tx.value.replace` or a remote peer's replace. The thread now re-attaches to its quoted text when the new content still has it, and otherwise reads `status: 'unavailable'` until its text comes back, so typing in the new content no longer rewrites and syncs its comment record on every keystroke.

- [`9e5dcae01c83cf9396ec9c43a8a0c86133d62dbc`](https://github.com/udecode/plate/commit/9e5dcae01c83cf9396ec9c43a8a0c86133d62dbc) –

  - Keep a comment thread unavailable when a letter in a new style is typed where its deleted text crossed a style change, instead of letting that letter join the thread.

- [`97deee16613bc1b94317f4876bf209f6eddee701`](https://github.com/udecode/plate/commit/97deee16613bc1b94317f4876bf209f6eddee701) –

  - Remove `editor.anchor.save`, `editor.anchor.restore`, and `EditorDocumentRange` re-exports from `platejs` and `platejs/react`
  - Rebase `comments.creation` history redo across `history-skip` edits and read stored comment anchor coordinates explicitly independent of Authored preview mode

- [`ab5688567c66b17025717cbbd3f04697808e187b`](https://github.com/udecode/plate/commit/ab5688567c66b17025717cbbd3f04697808e187b) –

  - Fix `BaseCommentsPlugin` `applyRemote` upserts to promote live orphan and pending composer anchors instead of detaching or Tier-3-teleporting them, and retire matching pending composers on remote commit handoff.

- [`31a30bfad5a54d29c3ef19f8836f5c9d0c93ee79`](https://github.com/udecode/plate/commit/31a30bfad5a54d29c3ef19f8836f5c9d0c93ee79) – Expose `PendingComment.id` matching the pending composer's thread ID and refresh `storage: 'crdt'` stored comment anchors across `reverifyLiveMap`, local `value.replace`, and undo edits.

- [`a5d6548f6aa92e2d6929cab73af970d3600b32ef`](https://github.com/udecode/plate/commit/a5d6548f6aa92e2d6929cab73af970d3600b32ef) –

  - Export `fitCommentBody(body, { to, from? })` and `FitCommentBodyOptions` from `platejs/comments` to adapt comment values to a target editor schema while projecting foreign void elements from the source editor's plain-text formats.
  - Export `SyncRefusal` and `isSyncRefusal` from `platejs/sync`.
  - Rename `CommentThreadIndex.changeThreads` to `CommentThreadIndex.groupThreads` in `platejs/comments/react`, keyed by every pending authored group ID across split suggestion groups.
  - Fix unresolved comment anchor retries after adjacent block edits or interior block deletions and report `'ambiguous-quote'` for overlapping repeated quotes when `occurrence` is omitted.

  **Migration:** Replace `index.changeThreads` with `index.groupThreads` keyed by `AuthoredChangeGroup.id`:

  ```tsx
  const threadIds = index.groupThreads.get(group.id) ?? [];
  ```

- [`675f4a0f4619c501cb1d22af7c7453f2796a6e53`](https://github.com/udecode/plate/commit/675f4a0f4619c501cb1d22af7c7453f2796a6e53) –

  - Add `reason: CommentInvalidReason` to `{ status: 'invalid' }` results returned by `BaseCommentsPlugin` mutations, and return `{ status: 'stale' }` for calls against a destroyed editor.
  - Move `resolveCommentChangeTarget`, `CommentChangeTargetStatus`, and `ResolvedCommentChangeTarget` from `platejs/comments/react` to `platejs/comments`.
  - Add `fromDocxComments` to `platejs/docx/import` and `toDocxComments` to `platejs/docx/export` to map Word comments to and from `BaseCommentsPlugin` with exact source reuse, reopened-comment export, and pending suggestion-comment export.

- [`bf860515c45296c04bfa27be5c5409f5310d403d`](https://github.com/udecode/plate/commit/bf860515c45296c04bfa27be5c5409f5310d403d) –

  - Hydrate unresolved comment anchors via quote verification and re-verify touched live comment anchors on `'collaboration-snapshot'` sync commits in `BaseCommentsPlugin`.

- [`51b18f7410ffe7798c3adf818c1a546796ec18a3`](https://github.com/udecode/plate/commit/51b18f7410ffe7798c3adf818c1a546796ec18a3) – Align `parseCommentSyncPayload` with canonical comment thread and anchor validation, converge live `storage: 'crdt'` anchors on remote thread-record updates, cache content revisions during local CRDT anchor refreshes, and avoid premature active-thread notifications on refused CRDT creates.

- [`12abcd6eba77baaa963c67812edab6ca874d8805`](https://github.com/udecode/plate/commit/12abcd6eba77baaa963c67812edab6ca874d8805) – Upgrade `platejs/comments` and `platejs/comments/react` to quote-verified `CommentAnchor` persistence and incremental versioned remote sync:

  - Replace `CommentRanges`, `api.ranges()`, `api.subscribeRanges()`, `api.replace()`, and `SavedComments.ranges` with `CommentAnchors` (`CommentAnchor` with block IDs, quote context, and document revision), `api.anchors()`, `api.encodeAnchor()`, `api.subscribeAnchors()`, `api.applyRemote({ upserts, deletes })` with monotonic versions, tombstones, `mutationId` echo reconciliation, and unresolved anchor hydration.
  - Remove `createDraft`, `discardDraft`, `publishDraft`, `draftThreadIds`, and `CommentThread.status`; add `signal?: AbortSignal`, `history?: 'record' | 'skip'`, `withHistory`, and `{ type: 'element' }` targets to `createThread`, add `{ status: 'aborted' }` to `CommentMutationResult`, pass `actorId`, `anchor`, and `signal` in `CommentMutationRequest`, and allow `begin()` on read-only and preview views.
  - Add `incarnation` and `members` to change targets, `elementId` and `quote` to attached range attachments, and `resolveCommentChangeTarget` to `platejs/comments/react`.
  - Update `migrateDocument` in `platejs/migrations` to accept `anchors` or legacy `ranges`, mint permanent element IDs, and return `anchors`, and fix DOCX import comment range remapping across inline links and coalesced text.

  **Migration:** Save `api.anchors()` instead of `api.ranges()` and pass `initialComments: { anchors, threads }`. Replace `subscribeRanges` with `subscribeAnchors`, `replace()` with `applyRemote({ upserts, deletes })`, and `createDraft`/`publishDraft`/`discardDraft` with abortable `createThread({ ..., signal })`. Update `mutate` handlers to read `request.anchor` and `request.actorId`, and update `migrateDocument` callers to read `result.anchors`.

- [`523178d42188c1207e9026785bad0e763de1f62b`](https://github.com/udecode/plate/commit/523178d42188c1207e9026785bad0e763de1f62b) – Fix `compileEditor` throwing when a plugin's `.extend()` callback reads `context.schema`

- [`84e1614bea549878eed2e23198d7a607f3fa1c35`](https://github.com/udecode/plate/commit/84e1614bea549878eed2e23198d7a607f3fa1c35) –

  - Move `readEditorSchemaContract`, `diffEditorSchemaContracts`, and the `EditorSchemaContract*` types from `platejs` and `platejs/react` onto `platejs/compiler`.
  - Remove `restoreEditorSchemaContract`, `compileEditorSchemaContract`, `GeneratedEditorTypeProvider`, and `EditorCompilation.bindings[].authoredToggle`.
  - Extend `EditorPropertyTypes<TPlugins, TSchema = undefined>` with an optional `TSchema` parameter that projects application `schema.properties` types, and widen `SchemaElementSupportsToggle` to accept text-allowing content expressions and `schemaContribution`.

- [`fa93647a04ee4cf461fd4e866044eef46ab703ec`](https://github.com/udecode/plate/commit/fa93647a04ee4cf461fd4e866044eef46ab703ec) – Export `isComposingKeyEvent` from `platejs/dom` and unify Plate IME shortcut guards onto it.

- [`43825d9d5adc11696c787e9483db652b0f77c48c`](https://github.com/udecode/plate/commit/43825d9d5adc11696c787e9483db652b0f77c48c) – Render Copilot ghost text inline inside list items regardless of plugin order relative to `ListPlugin`.

- [`b94933c1367adaf9915a829c71bda2e523453770`](https://github.com/udecode/plate/commit/b94933c1367adaf9915a829c71bda2e523453770) – Rewrite `CopilotPlugin` for streaming inline Markdown completions, parsed-node word acceptance, mark-aware type-ahead, filtered FIM context, and abort-on-accept.

  - Store parsed inline `suggestionNodes` via `tx.setField` (`history: 'skip'`), streaming through `editor.api.markdown.stream({ incompleteLinks: 'text', mode: 'inline' })`, truncating before newlines, and treating an empty HTTP 200 stream as no completion.
  - Split parsed inline nodes in `acceptNextWord` with marks preserved across Latin and CJK word boundaries while keeping inline voids (`inlineEquation`, `date`, `mention`) and links atomic and leaving in-flight streams alive for remaining tokens.
  - Match type-ahead against leading text leaves only when active marks match, rejecting atomic inline elements, mark mismatches, and IME composition.
  - Add `filter: EditorVisibilityFilter` and build bounded `<prefix>`/`<suffix>` FIM context skipping hidden blocks, locked blocks, and code blocks; remove unused `CopilotPlugin.update.setSuggestion`.
  - Abort in-flight completion requests on full `accept` as well as dismiss, cursor movement, readonly transitions, and view unmount.

- [`67d00b0cbcf6373e96d52fedf0b2a958add40a4a`](https://github.com/udecode/plate/commit/67d00b0cbcf6373e96d52fedf0b2a958add40a4a) – Add `key-info` and `keywords` autofill presets, `autoUpdate` on `DatabasePropertyAI`, and `createDatabaseAutoUpdateController` to `platejs/database`

- [`396e7dff3d5f611d66a90386a910baadb6a1999e`](https://github.com/udecode/plate/commit/396e7dff3d5f611d66a90386a910baadb6a1999e) – Add `platejs/database` and `platejs/database/react` entrypoints with database schema, query, calculation, clipboard, history, in-memory store, and React view controller primitives.

- [`8749612066eefae21229b004741c39404c38a775`](https://github.com/udecode/plate/commit/8749612066eefae21229b004741c39404c38a775) –

  - Add `createDatabaseRuntime` to `platejs/database` for transport-agnostic per-database FIFO mutation queuing, optimistic snapshot patching, cell and structural undo/redo replay, abort reconciliation, and queue-head autofill revalidation.
  - Enforce single-deadline admission queuing in `createDatabaseHistory().createAction` and add queue-head `revalidate` support to `createDatabaseAutoUpdateController` commits.

- [`4c1053b18ff25d6dda30b6ad56c459f5fbce4f2c`](https://github.com/udecode/plate/commit/4c1053b18ff25d6dda30b6ad56c459f5fbce4f2c) – Add `gallery`, `list`, `calendar`, `timeline`, and `chart` database layouts, `status`, `person`, `files`, `created-time`, and `edited-time` property types, `groupRowsByProperty` grouping, row template helpers, `useDatabaseList`, and property AI autofill configuration on `platejs/database` and `platejs/database/react`.

- [`7feb3d3c7786ae3348dea9d9fa0b1ce95af338b0`](https://github.com/udecode/plate/commit/7feb3d3c7786ae3348dea9d9fa0b1ce95af338b0) – Emit the HTML5 `datetime` attribute on canonical `BaseDatePlugin` `<time>` elements, decode pasted Google Docs date smart chips (`span[data-rich-links]`), and validate canonical calendar days in UTC during Markdown and HTML serialization so output does not vary by host timezone.

- [`2cca4dbe9a762b9425e6761f4684cd92aeb6471b`](https://github.com/udecode/plate/commit/2cca4dbe9a762b9425e6761f4684cd92aeb6471b) – Add declarative `render.domSpec`, `Component.domSpec`, and `wrapNodeChildren.domSpec` contracts across BlockFlow, React fallback, and `EditorStatic`, remove runtime component source sniffing, and emit heading, script, and list DOM specs natively.

- [`9d460d1776362a155e087a674fcdca24bd5c6021`](https://github.com/udecode/plate/commit/9d460d1776362a155e087a674fcdca24bd5c6021) –

  - Fix Enter in the empty last body line of an open Details moving the caret into the block after it. Enter now adds an empty paragraph right after the Details and puts the caret there.

- [`ac664c997f7d472fde4a911ae7ee1b570f1e61d4`](https://github.com/udecode/plate/commit/ac664c997f7d472fde4a911ae7ee1b570f1e61d4) – Mirror `plitejs/testing/sim`, `createSimRng`, `shrinkCounterexample`, `SyncClock`, and `createMemoryLocks` across `platejs/testing/sim`, `platejs/testing`, and `platejs/sync`

- [`ed3e41126b4fa4e49490a029e624c609629f45c4`](https://github.com/udecode/plate/commit/ed3e41126b4fa4e49490a029e624c609629f45c4) – Re-export `plitejs/diagnostics` at `platejs/diagnostics` and workspace diagnostic helpers at `platejs/workspace` and `platejs/workspace/react`, and back `BaseLintPlugin` (`platejs/lint`) with `platejs/diagnostics`.

- [`79a1ba7028d32d1bae90e610b0d20653db6d548f`](https://github.com/udecode/plate/commit/79a1ba7028d32d1bae90e610b0d20653db6d548f) – Remove unreachable `projection`, `policy`, `ComparisonEvidence`, `ComparisonSnapshot.fingerprint`, `ComparisonCorrespondence.id`, and dead lineage diagnostic codes (`expired-lineage`, `identity-hint-rejected`, `incompatible-schema`) from `platejs/diff`, and validate snapshot payloads directly in `AuthoredPlugin.api.proposeComparison`.

  **Migration:** Remove `projection` from `compare(...)` calls (project authored documents first with `projectAuthoredDocument` from `platejs/authored`) and stop reading `comparison.policy`, `snapshot.projection`, `snapshot.fingerprint`, `change.evidence`, `correspondence.evidence`, or `correspondence.id`.

- [`122ae04bb97815991f50f64eda81af09a297b16e`](https://github.com/udecode/plate/commit/122ae04bb97815991f50f64eda81af09a297b16e) – Re-export three-way `merge()` and `MergeConflict` / `MergeResolution` / `MergeResult` types from `platejs/diff`.

- [`76ae983bb5aa31a2e8aae363bec24b4cf51bfe50`](https://github.com/udecode/plate/commit/76ae983bb5aa31a2e8aae363bec24b4cf51bfe50) – Re-export `prepareDiff`, `applyDiff`, and `compare({ identity: 'authoritative' })` from `platejs/diff` for checked selective direct application without suggestions.

- [`73276ef8b1306c6870ef222e029bcca5ccf3c1d9`](https://github.com/udecode/plate/commit/73276ef8b1306c6870ef222e029bcca5ccf3c1d9) –

  - Compile Plate documents directly to OOXML in `exportDocx` via plugin `formats.docx` mappings without React static HTML rendering or a browser DOM, removing the `html-entities` dependency and the `color-name`, `html-to-vdom`, `juice`, `mime-types`, `virtual-dom`, and `xmlbuilder2` optional peer dependencies, and loading `katex` lazily only when exporting equations
  - Replace `mammoth` and browser `DOMParser` usage in `importDocx` with a direct OPC/WordprocessingML reader that runs on the server without DOM globals, removing the `mammoth` optional peer dependency and `converter-message` from `DocxDiagnostic`
  - Extend `formats.docx` mappings (`DocxNodeMapping`) with symmetric `{ encode, decode }` for element, mark, and element-property plugins, opaque `encodeBlocks`/`encodeInlines` fragments, and `contentRoot(slot)` for named-root export
  - Round-trip Word footnotes through `word/footnotes.xml` when footnote plugins are installed
  - Replace `DocxExportOptions.{component,presentation,stylesheet}` with optional typed `styles?: DocxExportStyles` (`DocxExportStyles`, `DocxParagraphStyle`, `DocxRunStyle`), remove `missing-static-presentation` from `DocxDiagnostic`, and omit `linkTarget` custom properties when regenerating an edited retained source
  - Inherit and report Word style formatting, drop hidden text (`w:vanish`/`w:webHidden`) with a lossy diagnostic, report missing heading/link/table plugins as lossy `unsupported-content`, unwrap `w:customXml` while preserving visible text, resolve header/footer/note parts through OPC relationships, and warn without failing strict import on exclusive-mark schema repairs

  **Migration:**

  - Replace `stylesheet`, `presentation`, and `component` options on `exportDocx(...)` with optional typed `styles: DOCX_EXPORT_STYLES` (or omit `styles` for neutral Word defaults).
  - Custom element and mark plugins exported or imported through `exportDocx(...)` and `importDocx(...)` now declare `formats.docx` (`{ encode }`, `{ decode }`, or `{ dropped }`) instead of relying on static React components or HTML intermediaries; unmapped elements and marks emit `unsupported-content` (`impact: 'lossy'`).
  - Remove `color-name`, `html-to-vdom`, `juice`, `mammoth`, `mime-types`, `virtual-dom`, and `xmlbuilder2` from app dependencies if they were only installed for `platejs/docx/export` or `platejs/docx/import`.
  - Remove any switch branch handling `diagnostic.code === 'converter-message'` or `diagnostic.code === 'missing-static-presentation'`.

- [`a5e49055170a42507e4aaa86f7589870107882f0`](https://github.com/udecode/plate/commit/a5e49055170a42507e4aaa86f7589870107882f0) – Add `platejs/dnd` (`BaseDndPlugin`) and `platejs/dnd/react` (`DndPlugin`, `DndExternalDropProvider`, `useDndDropIndicator`, `readDndGutterTop`, `startNativeBlockDrag`, `setExternalDragGhost`, `copyBlockLink`) for shared block drag-and-drop and external drop routing

- [`fb134b5c49ded450ffc10cf4734e9b6268a5c3a9`](https://github.com/udecode/plate/commit/fb134b5c49ded450ffc10cf4734e9b6268a5c3a9) – Remove three-way comparison and `resolveComparison` from `platejs/diff`, collapse `TwoWayComparison` into `Comparison` without `kind`, and move live comparison import from `proposeAuthoredComparison` to `editor.plugin(AuthoredPlugin).api.proposeComparison`. `compare` now hashes document `records` alongside `meta` in `before.envelopeFingerprint`, so callers importing through `proposeComparison` should pass `editor.read.value()` as `before` instead of `editor.read.children()`.

  **Migration:**

  ```ts
  // Before
  import { proposeAuthoredComparison } from 'platejs/authored';
  import { compare, type TwoWayComparison } from 'platejs/diff';

  const comparison: TwoWayComparison = await compare({ before, after, schema });
  const result = proposeAuthoredComparison(editor, { comparison, groupIds });

  // After
  import { AuthoredPlugin } from 'platejs/authored';
  import { compare, type Comparison } from 'platejs/diff';

  const comparison: Comparison = await compare({ before, after, schema });
  const result = editor
    .plugin(AuthoredPlugin)
    .api.proposeComparison({ comparison, groupIds });
  ```

- [`821fb39133e4e2ce8d7e64e0b955f2297455d54a`](https://github.com/udecode/plate/commit/821fb39133e4e2ce8d7e64e0b955f2297455d54a) –

  - Fix DOCX export comment anchoring on void blocks (`horizontalRule`, `equation`, captionless `image`, and `toc`), mark preservation on markable `{ dropped, text }` inline voids, `CommentReference` style emission, and JPEG dimension parsing with standalone markers
  - Fix DOCX import security and loss-policy gaps: enforce XML/relationship limits and lossy inventory on uppercase `.XML`/`.RELS` part names, block smuggled non-decoded media elements and spoofed hyperlink URLs in `customXml` review parts, report dangling endnote references, reject duplicate review parts, preserve end-of-paragraph to void-block comment anchors, split review-part fallback diagnostics from native revisions, and normalize pre-aborted signals without `.reason`
  - Fix Word paste hidden-text detection (`mso-hide: all` and stylesheet `display: none` on elements with resource-bearing inline CSS without inverting `!important` cascade order), container-block HTML wrapping, newline-delimited RTF image hex parsing, and redundant DOM parsing

- [`3d3de0d7c29446bfe0bf2970ce9a130f20f37905`](https://github.com/udecode/plate/commit/3d3de0d7c29446bfe0bf2970ce9a130f20f37905) – Add DOCX round-trip support for user-named bookmarks, paragraph pagination flow (`keepNext`, `keepLines`, `widowControl`, `pageBreakBefore`), `TOC \c` caption tables, and ordered fallback DOCX element decoders.

- [`e307b85e055c5a8e267553951be5c630c9ce5d36`](https://github.com/udecode/plate/commit/e307b85e055c5a8e267553951be5c630c9ce5d36) –

  - Fix `exportDocx` live `review` TOC bookmark recovery, `codeBlock` inside blockquote styling, continuous list numbering after a `startOverride`, per-root list diagnostics, and story-level `quote-structure` diagnostics inside table cells and footnote definitions.

- [`fb1a962ed0b2baf9889954e44e6d45b44a7b0978`](https://github.com/udecode/plate/commit/fb1a962ed0b2baf9889954e44e6d45b44a7b0978) – Emit `styles.table.header.backgroundColor` in a Word table look style so plain header cells keep their Word shading without leaking `backgroundColor` onto imported Plate cells

- [`3394f6c999f581fded5a8c3f31fed4b0e22c6480`](https://github.com/udecode/plate/commit/3394f6c999f581fded5a8c3f31fed4b0e22c6480) –

  - Reject duplicate ZIP entry names (exact and case-insensitive) in `importDocx`, enforce XML depth/node limits and loss inventory across all OPC-linked XML parts regardless of filename case or extension, tighten `customXml` review-part verification across stored, proposed, and accepted views (blocking link, equation, void, and `authored` mark smuggling), strip dropped properties from exported review parts, and report unresolved `<w:hyperlink>` targets as lossy under `lossPolicy: 'reject'`
  - Synthesize Word `w:rPrChange` revisions through the canonical run-property compiler so pending formatting suggestions preserve color, background, font, highlight, code, and keyboard marks, stamp `w14:paraId` on the last paragraph of multi-paragraph comments per `[MS-DOCX]`, parse `mm` dimensions and reject non-positive `margins`/`pageSize` values, attach comments on void blocks, preserve `rowSpan` table review bookmarks and detached review `records`, scale wide-table cell widths to match `w:tblGrid`, resolve `highlight` + `backgroundColor` without conflicting Word fills, and apply `styles.taskChecked` to checked task headings and image captions
  - Fix retained-source preservation limits and case-insensitive part matching, Word table `<w:bidiVisual w:val="0"/>` detection, native `w:pPrChange` image and list restoration, package-wide `maxRevisions`, non-combining `m:acc` math accents, nested OMML revision counting, `renderLatexToOmml` fallback reporting, `numStyleLink` `basedOn` inheritance, code-block indent warnings, named-root table review diagnostics, `toDocxComments` empty-message counts and reply targets, `decodeIrBlocks` block coverage, XML 1.0 unpaired surrogate stripping, and Word clipboard paste prototype-key crashes and RTF hex memory spikes

- [`e63d5c77a1fcd7c446e9a39843b86e43b0c8f45c`](https://github.com/udecode/plate/commit/e63d5c77a1fcd7c446e9a39843b86e43b0c8f45c) – Index DOCX export hosts once per render so comments and review revisions anchor inside rendered named roots without colon-delimited key collisions, fix multi-comment offset shifts on shared text nodes, paint review marks across every rendered copy of a shared named root without spanning v1 review bookmarks over foreign roots, and warn on `named-root` only for stored roots not rendered into the DOCX output.

- [`a752fda73b80e58a116dee1133fa586596d45b3b`](https://github.com/udecode/plate/commit/a752fda73b80e58a116dee1133fa586596d45b3b) – Report a `lossy-content` diagnostic with the table's path when a review DOCX export includes a table that holds a pending row, column or table format change, also when the export returns the retained source file unchanged. Word's revisions cannot carry that change, so the default `lossPolicy: 'reject'` refuses the export. Pass `lossPolicy: 'allow'` to export the file with the warning.

- [`3fa3d25886c337b278abe59f2bbfbf43d095dda6`](https://github.com/udecode/plate/commit/3fa3d25886c337b278abe59f2bbfbf43d095dda6) – Sync DOCX `w:tblHeader` import and export with table `stickyHeader` on safe leading header rows.

- [`eb95bab715925ac2d861e4be5259c9690bba48c9`](https://github.com/udecode/plate/commit/eb95bab715925ac2d861e4be5259c9690bba48c9) –

  - Remove the optional `jszip` peer dependency from `platejs/docx/export` so DOCX export and import both use `@zip.js/zip.js` directly without extra packages
  - Decode embedded raster body images through `BaseImagePlugin` (bounded by `DocxImportLimits.maxImageBytes` and `maxTotalImageBytes`) and round-trip `codeBlock` nodes through Word `HTML Preformatted` styles
  - Report unresolved Word footnote references as lossy diagnostics, reject duplicate root metadata relationships and uninspected ZIP metadata during source retention, classify dropped endnotes as invalidated, and cap Word RTF clipboard images at 5 MiB per image / 20 MiB total

- [`8c37372655d68dfdb2661568141a517659177775`](https://github.com/udecode/plate/commit/8c37372655d68dfdb2661568141a517659177775) – Remove `DataTransferFormatPhase` from `platejs/dom` and narrow `DomPluginUpdate` to `AutoScrollPluginUpdate`.

- [`7ae78059e93c950ed36cce1b788c88d6177afa41`](https://github.com/udecode/plate/commit/7ae78059e93c950ed36cce1b788c88d6177afa41) –

  - Remove `DOMResolutionError` from `platejs/dom` and adopt the single nullable `editor.api.dom` lookup contract (`resolve*` and `resolveWindow(): Window | null`).

  **Migration:** Replace `editor.api.dom.assert*` with nullable `editor.api.dom.resolve*`, replace `editor.api.dom.getWindow()` with `editor.api.dom.resolveWindow()`, and replace `editor.api.dom.findKey(node)` / `resolvePath(node)` / `isReadOnly()` with `editor.key(node)`, `editor.read.nodes.path(node)`, and `editor.api.react.isReadOnly()`.

- [`bfd708cf0ad583ed61e71077b2cf3fcc196c5740`](https://github.com/udecode/plate/commit/bfd708cf0ad583ed61e71077b2cf3fcc196c5740) –

  - Re-export `ScrollMargin` from `platejs/dom` alongside `ScrollIntoViewOptions.scrollMargin`

- [`5244f862277aea2f58d0f088edbe461eb3da282e`](https://github.com/udecode/plate/commit/5244f862277aea2f58d0f088edbe461eb3da282e) – Keep `domSpec.element` blocks on the native DOM path when `renderElement` is also provided, collapse plain unmarked text leaves to a single text host span, preserve virtualized scroll and slot positioning across focus and patches, clear detached editable DOM children and selection retainers on unmount, and avoid redundant virtualized layout and decoration refreshes.

- [`1c6a55d1d1fc758de42a565af882e644e1d83317`](https://github.com/udecode/plate/commit/1c6a55d1d1fc758de42a565af882e644e1d83317) – Remove optional `fractional-indexing` peer dependency from `platejs/labs/board`

- [`0de8480b7654cb8379c1f06e9a8312360ac6a920`](https://github.com/udecode/plate/commit/0de8480b7654cb8379c1f06e9a8312360ac6a920) –

  - Remove `ExitBreakPlugin` and `PLUGINS.exitBreak`; bind read-only-safe `tx.break.exit` directly in `ExitBreakKit`.
  - Consult `shouldMergeNodesRemovePrevNode` for empty-block Backspace merges, guard unselectable block voids with `state.nodes.isSelectable` and facing-edge structural sibling lookups, and fix cross-block `break.splitReset` while preserving required title joins in one Backspace.

- [`74280028c1c3a0840d2ea5f983104206e85c6a5a`](https://github.com/udecode/plate/commit/74280028c1c3a0840d2ea5f983104206e85c6a5a) – Fix `EditorRoot`'s `readOnly` letting a write through an `EditorContent` in the render that sets it. A write from a removed control's cleanup in that render now throws, also when the render removes, hides or suspends the `EditorContent`. An `EditorContent` with `readOnly={false}` stays writable.

- [`18ff3adb651bd676390c4d3ef7cdc06e4d8bbd95`](https://github.com/udecode/plate/commit/18ff3adb651bd676390c4d3ef7cdc06e4d8bbd95) – Fix `EditorRoot` commit observers for named roots, frozen document views, and lazy callbacks

  - Deliver root-scoped `onSelectionChange` on named-root `EditorRoot` views
  - Skip live owner commit callbacks on frozen document views and avoid replaying prior commits when attaching callbacks after mount

- [`2404e2887f8e9707947c2167ac9630545f8005d6`](https://github.com/udecode/plate/commit/2404e2887f8e9707947c2167ac9630545f8005d6) – Deliver `EditorRoot` change and commit callbacks for commits made during editor startup, child mount layout effects, and rerenders with inline `onNodeChange` or `onTextChange` handlers

- [`b2a6d3f682b60b3f70062f54e5359f27e16882a0`](https://github.com/udecode/plate/commit/b2a6d3f682b60b3f70062f54e5359f27e16882a0) – Add `presentation`, `fragment`, and `inertRemoteMedia` props to `EditorStatic` and `EditorPreview` in `platejs/static`, allowing live editors to render static previews and block fragments without schema drift while keeping remote media inert, and reject those reserved keys on `renderStaticHtml` `props`.

- [`a8d490eeddc3031ceea145693201a55ed46fc18d`](https://github.com/udecode/plate/commit/a8d490eeddc3031ceea145693201a55ed46fc18d) –

  - Accept `at: { id }` in node reads and transforms, including those that select by plugin, such as `editor.read.nodes.block({ at: { id }, type: BaseParagraphPlugin })`, and in the `insert` of date, mention, inline equation, field and footnote.
  - Remove `ElementIdPlugin`'s `read.entry(id)` and the `ElementIdEntry` type.

  **Migration:** Use `editor.read.nodes.byId(id)`. It returns `{ key, node, path, root? }`, or `null` instead of `undefined` when no element holds the id.

- [`9e41cf5b5bc832c86ac0609385ac5d282966b099`](https://github.com/udecode/plate/commit/9e41cf5b5bc832c86ac0609385ac5d282966b099) – Deliver updated elements synchronously from `ElementProvider` to `useElement` consumers without a one-frame stale render, while preserving nested-provider isolation and commit-only store updates for `useElementSelector`.

- [`325ea7b60967f2cdfa8cdc83df51cb8d93b24794`](https://github.com/udecode/plate/commit/325ea7b60967f2cdfa8cdc83df51cb8d93b24794) –

  - Accept `at: { id }` and other node targets in default element `insert`, `set`, and `remove` updates, and in `lineHeight`, `textAlign`, and `textIndent` `set` and `clear` updates.

- [`91be3d4d8c3f5defee24353a5e88f9df3c5cf378`](https://github.com/udecode/plate/commit/91be3d4d8c3f5defee24353a5e88f9df3c5cf378) –

  - Remove unused `KeyboardHandler` export from `platejs/react`, export `NodeChangeContext` and `TextChangeContext`, narrow `DOMHandler` default event type to `React.SyntheticEvent` and `domBeforeInput` to `InputEvent`
  - Skip node and text change walks when no `on.nodeChange`, `on.textChange`, `onNodeChange`, or `onTextChange` listener is registered
  - Scope `AffinityPlugin` boundary reads and selection updates to named content roots

- [`2de2c33f9e17ce053ef09a74795d801adbb0c67a`](https://github.com/udecode/plate/commit/2de2c33f9e17ce053ef09a74795d801adbb0c67a) –

  - Fix `normalize.removeEmpty` deleting elements that contain inline voids, atoms, objects, or content roots, and skip removal on locked or read-only nodes
  - Delegate `insertBreak` on locked or read-only blocks from `OverridePlugin` so `BaseLockPlugin` can insert an escape paragraph cleanly
  - Fix `AffinityPlugin` trapping arrow-key movement at block boundaries on single-mark `hard`-affinity text and leaking metadata text properties such as `authored` into pending marks
  - Prevent plugin keyboard shortcuts and `editOnly` DOM handlers from running or throwing in `AuthoredPlugin` preview views
  - Pass a root-scoped editor to `BlockPlaceholderPlugin` `query` callbacks inside named content roots

- [`e02d1564a354f988ca6379878b43bdf5cb4ef9b4`](https://github.com/udecode/plate/commit/e02d1564a354f988ca6379878b43bdf5cb4ef9b4) – Export `BrowserHandleRead` from `platejs/testing` for typed read access to the browser handle attached under `BROWSER_HANDLE_KEY`.

- [`13f3456fc30e683a2e7fa400f537219900a39075`](https://github.com/udecode/plate/commit/13f3456fc30e683a2e7fa400f537219900a39075) –

  - Add `fieldSubmission` and `readFieldAnswers` to `platejs/field`. `fieldSubmission(template, role, values, options?)` builds one role's submission from a record keyed by field name, so an app sends its own data without mapping names to ids. `readFieldAnswers(document, options?)` reads a saved document's answers back by role and name. Each answer is a `FieldAnswer` whose `kind` narrows its `value`, or one that names the problem `answer-conflict` or `name-conflict`.
  - Add `startFieldValues(template, submissions, start, options?)` to `platejs/field`. It replays the roles that already submitted, as `applyFieldValues` does, and returns the filled document a role starts from, with each value `start` gives written on its field and on every other field of its name. A field `start` leaves out starts blank, even one with a default, and so does a field that skips or waits on a role that has not submitted. The person who fills keeps, changes or clears each starting value and submits it as their own answer. A `start` that gives one name two values is refused as `answer-conflict`.

- [`d0fc7171ca593795319fdd92b6814f5e4dd5ef8e`](https://github.com/udecode/plate/commit/d0fc7171ca593795319fdd92b6814f5e4dd5ef8e) – Support multi-test field conditions (`{ all: FieldConditionTest[] }` and `{ any: FieldConditionTest[] }`) with three-valued evaluation shared by the fill view and `applyFieldValues`. Export `FieldConditionTest`, include other roles waited on by optional fields in `pending`, name the first waiting role in UTF-16 code-unit order in `waiting` refusals, map every test `ref` on paste, duplicate and table fill, compare condition lists in any order across named field groups, and allow `update` to repair broken rules one at a time while refusing newly introduced problems or loops.

  **Migration:**

  - **TypeScript callers:** `FieldCondition` is now a union of `FieldConditionTest`, `{ all: readonly FieldConditionTest[] }`, and `{ any: readonly FieldConditionTest[] }`. Narrow a condition (`'ref' in condition`, `'all' in condition`, or `'any' in condition`) before reading `ref`, `test`, or `value`.
  - **`pending` on optional fields:** `applyFieldValues` and `startFieldValues` now include any other role waited on by an unsubmitted role's optional field in `pending`, so existing templates where an optional field waits on another role return that role in `pending` until it submits.
  - **Reserved keys on legacy single-test conditions:** `all` and `any` are now reserved discriminators on `FieldCondition`. If a saved single-test document attached a custom extra key named `all` or `any`, rename that key before loading.
  - **Schema fingerprint (`validationVersion: 2`):** Widening the `condition` validator changes the derived schema fingerprint for editors using `BaseFieldPlugin` or `FieldPlugin`:
    - Apps with a named schema: bump `schema.version`, register the previous schema fingerprint, and return each document unchanged (after renaming any custom `all`/`any` key on legacy single tests).
    - Apps storing `{ document, schema }` envelopes on the default derived identity: reopen each document through `createEditor` and save it again.
    - Apps storing bare document JSON: no migration required unless a single test holds a custom `all`/`any` key.
    - Populated Yjs rooms: start a new room seeded with the converted document.

- [`8883a26aa151182dc884f24a9818ff1c3f2e5272`](https://github.com/udecode/plate/commit/8883a26aa151182dc884f24a9818ff1c3f2e5272) –

  - Report `condition-loop` on each field of a loop of conditions, such as A naming B while B names A, and refuse an `update` whose condition would close one.
  - Refuse a `fieldId` in the settings of `insert` or the patch of `update`.
  - Check a condition that names its own field against the kind the same `update` sets.
  - List the page's fields in `read.fields()` from a board note's view, in reading order.
  - Add `applies` to each read from `read.field` and `read.fields()`. It says whether the field applies under its condition, as the field's own role sees the answers the document holds. It is `null` while that depends on an answer another role has not given yet. `useFieldRead` renders again when it changes.

- [`c3f69d625b5dbece417a61d8aea2a3b85703684f`](https://github.com/udecode/plate/commit/c3f69d625b5dbece417a61d8aea2a3b85703684f) – Add `read.conditionTargets(fieldId)` to `BaseFieldPlugin` to return the field ids in document order that a condition on `fieldId` may target without closing a loop, plus any field the condition already names. Check name-group condition conflicts without recursion so deep chains of named fields do not overflow the stack.

- [`839996e5e21a0309f9c079602d03d8a9c0faece4`](https://github.com/udecode/plate/commit/839996e5e21a0309f9c079602d03d8a9c0faece4) –

  - Add `fillRole` to `BaseFieldPlugin`'s state. While it is set, the editor refuses every local change except a fitting or cleared value on that role's fields, and undo or redo returns `blocked` at a step that changed anything else.
  - Start a new undo step when a field write's role differs from the step before it, so a fill never shares an undo step with an author's edit.
  - Refuse the whole update instead of throwing when, while a fill role is set, `update` names a field that no longer exists or a value that no longer fits it.

- [`dca432b402ecaf554b5e662415c3966788e8051e`](https://github.com/udecode/plate/commit/dca432b402ecaf554b5e662415c3966788e8051e) –

  - Add `fillsField(field, value)` to `platejs/field` to check whether a value fills a field. `required`, the `filled` and `blank` conditions and the refusal of an answer on a skipped field all use it. A checkbox fills only when ticked. A text or signature answer needs a character other than whitespace. Any other field needs a value of its kind.

- [`b7b55b538bf4237488dc228dd1a4884a76549d83`](https://github.com/udecode/plate/commit/b7b55b538bf4237488dc228dd1a4884a76549d83) – Add the `multiple` field kind with optional `min` (`>= 2`) and `max` (`>= 1`) count bounds, `includes` and `not-includes` condition tests, order-insensitive comparison across name groups, `answer-conflict` and `startFieldValues`, comma-joined option labels in plain text and Word export, `data-field-min` and `data-field-max` HTML attributes (mapping imported `min=1` on `multiple` fields to `required: true`), and `{ kind: 'multiple', value?: readonly string[] }` in `readFieldAnswers`. Remove the unused `defaultValue` field property and `data-field-default-value` HTML attribute.

  **Migration:**

  - **Removed `defaultValue`:** Delete the `defaultValue` key (do not leave `defaultValue: undefined`) from every `field` node before loading documents under the closed schema or passing them to the field helpers. `applyFieldValues` and `startFieldValues` refuse a field carrying `defaultValue` as `malformed`, and `readFieldAnswers` and `fieldSubmission` silently skip malformed fields. Remove `defaultValue` from any `insert` or `update` call. Apps that store application defaults keep them outside the field schema or prefill with `startFieldValues`.
  - **TypeScript callers:** `FieldValue` now includes `readonly string[]`, `FieldKind` includes `'multiple'`, `FieldTest` includes `'includes'` and `'not-includes'`, and `FieldAnswer` includes `{ kind: 'multiple'; value?: readonly string[] }`. Note that `Array.isArray(value)` does not exclude `readonly string[]` from the false branch in TypeScript; narrow with `typeof value === 'object'` or a `value is readonly string[]` predicate where a scalar value is expected.
  - **Schema fingerprint:** Adding `'multiple'`, `min`, `max`, widening `value` (`validationVersion: 2`) and `condition` (`validationVersion: 3`), and removing `defaultValue` change the derived schema fingerprint for editors using `BaseFieldPlugin` or `FieldPlugin`:
    - Apps with a named schema: bump `schema.version`, register the previous schema fingerprint, and delete `defaultValue` from each `field` node in the migration step.
    - Apps storing `{ document, schema }` envelopes on the default derived identity: verify the previous fingerprint, delete `defaultValue` from each `field` node in `envelope.document`, open with `createEditor({ initialValue: migratedDocument, initialSelection: envelope.selection, plugins })`, and save a fresh envelope.
    - Apps storing bare document JSON: delete `defaultValue` from each `field` node before calling `createEditor`, `applyFieldValues`, `startFieldValues`, `fieldSubmission`, or `readFieldAnswers`.
    - Populated Yjs rooms: start a new room seeded with the migrated document.

- [`3fa7e458bcb68446ee4421114b8e4ed031149c72`](https://github.com/udecode/plate/commit/3fa7e458bcb68446ee4421114b8e4ed031149c72) –

  - Add an optional `name` to fields. A name is a text that is not empty, has no space at either end, and holds no control character, line or paragraph separator or lone surrogate. Loading, `insert`, `update` and a raw write refuse any other name, and `applyFieldValues` refuses a template that holds one as `invalid-template` with problem `malformed`. HTML writes it as `data-field-name`, Markdown as a `name` attribute, and both drop a name the rule refuses while keeping the field. A paste, a duplicate and a table fill keep the name and give the copy a new `fieldId`. Word export drops it with the other settings, and its warning now reads "Word keeps each field answer and drops its name and settings."
  - Add `name-conflict` and `answer-conflict` to `FieldProblem`, which `read.field` and `read.fields` report. Fields of one role that share a name must share their kind, their options' values and their condition. Each field of a name whose fields differ reads `name-conflict`, and the same name in two roles never conflicts. Each field of a name whose fields hold different stored values reads `answer-conflict`, so an empty text and no value differ. A copied `field` component that maps every `FieldProblem` needs both keys.
  - `applyFieldValues` refuses a template whose fields of one role and name differ in settings as `invalid-template` with problem `name-conflict`. Once a role's submission applies, it refuses each name of that role whose fields hold different answers as `{ code: 'answer-conflict', fieldIds, name, role }`, with every field of the name in document order, unless the submission already refused a field of the name as `invalid-value`, `wrong-role`, `skipped` or `waiting`. A name whose required field the submission left out still gets `answer-conflict` beside `missing-required`.
  - Every `applyFieldValues` refusal that names a field also carries that field's `name` when it has one: `invalid-template`, `invalid-value`, `missing-required`, `skipped`, `waiting` and `wrong-role`. Code that switches over `FieldRefusal` and reads `fieldId` in a default branch needs an `answer-conflict` case, which has `fieldIds` instead.
  - `update` writes a `value`, a cleared one included, to every field of the role that shares the field's name, in the same commit and the same undo step, unless the name reads `name-conflict`. No other setting reaches the other fields.
  - Adding `name` changes the schema fingerprint of every editor with the field plugin.

  **Migration:** A saved document holds no names, so it fills by `fieldId` as before. What to change depends on how the app saves:

  - With a named schema, bump `schema.version`, record the old fingerprint under `sourceFingerprints`, and add a migration step that returns the document unchanged.
  - If the app's own schema declared a `name` property on fields, remove that declaration. Its migration step moves each stored value to a key of the app's own, or keeps it only where the app means one answer per name and the value passes the name rule.
  - With the default derived identity and saved `{ document, schema }` envelopes, the editor refuses the old envelope because its fingerprint no longer matches. Check that the stored fingerprint is the one the editor produced before this change, then open the document with its selection and save it again:

    ```ts
    const editor = createEditor({
      initialSelection: envelope.selection,
      initialValue: envelope.document,
      plugins,
    });
    ```

    Name the schema from then on, as the editor guide's Schema identity section advises.

  - An app that saves the bare document changes nothing.
  - A populated Yjs room keeps the schema identity it was created with, so an editor with this version cannot join it. Convert the room's document, seed a new room with it, and move every writer to the new room.

- [`c16a73c0c5c24de614973e4d84f0c0f5f2743d78`](https://github.com/udecode/plate/commit/c16a73c0c5c24de614973e4d84f0c0f5f2743d78) –

  - Add `read.submission(role)` to the field plugin. It returns a `FieldSubmission`, `{ role, values }`, with the `value` of each of that role's fields keyed by `fieldId`. A field with no `value` is left out.
  - Add `applyFieldValues(template, submissions, options?)` to `platejs/field`. It checks each role's submission against an empty template, in the order the roles submitted, and returns a `FieldApplyResult`: the filled document, the roles that still have to submit as `pending`, or the refusals as `FieldRefusal` objects. A required checkbox counts as answered only when it is ticked. Pass a renamed field type as `options.type`.

- [`ba572f221e8c9047a7e3f8300b79f00d186985dc`](https://github.com/udecode/plate/commit/ba572f221e8c9047a7e3f8300b79f00d186985dc) – Fix `BaseFindPlugin` cross-root replacement targeting, composed same-transaction `replace` advancement, rolled-back replace cleanup, identical-text no-op skipping, whole-word lookaround boundaries, and drifted store scalar self-healing.

- [`599985367390f10eb3e402ce5b6af7d6b8267522`](https://github.com/udecode/plate/commit/599985367390f10eb3e402ce5b6af7d6b8267522) –

  - Add `FindOptions` (`caseSensitive`, `wholeWord`, `regexp`) to `BaseFindPlugin`'s `api.search(query, options?)`
  - Add `update.replace(replacement)` and single-undo `update.replaceAll(replacement)` on `BaseFindPlugin`, skipping locked, void, and non-content ranges
  - Replace `FindPluginState.matches` and direct `store.set({ activeIndex })` writes with read-only selectors (`count`, `activeMatch`), `api.matches(options?)`, `api.matchAt(point)`, `api.setActiveIndex(index)`, and scalar `version`

  **Migration:** Read matches via `find.api.matches()` (or `find.store.get('activeMatch')` / `find.store.get('count')`) and change the active match with `find.api.setActiveIndex(index)` or `find.api.move(delta)`.

- [`e54338e24259d4b87e4701dc6182254147657b26`](https://github.com/udecode/plate/commit/e54338e24259d4b87e4701dc6182254147657b26) – Reduce React wrapper nesting in element, text, leaf, and content renderers to prevent deep-tree SSR stack overflows and hydration mismatches in React 19

- [`840588effb8bb828e4f298d1c5e51025c1a8e750`](https://github.com/udecode/plate/commit/840588effb8bb828e4f298d1c5e51025c1a8e750) – Re-export flow pagination, page-bottom footnote/float slots, `LayoutIntrospector`, `convergePageLayout`, `usePageOfBlock`, `useRunningMarker`, `useLayoutIntrospector`, and `createPaginationLineBreakDecorations` from `platejs/pagination` and `platejs/pagination/react`, and forward `flow`, `budget`, `renderFootnotes`, and `renderFloat` on `PaginationContent`.

- [`1f876a44305e30eb5cacefbe8cdeb65f7edb2e37`](https://github.com/udecode/plate/commit/1f876a44305e30eb5cacefbe8cdeb65f7edb2e37) –

  - Fix `tx.footnote.insert` so an explicit `at` target ignores an unrelated expanded selection, targeting an existing `ref` preserves selected text, expanded `options.at` ranges seed new definitions, `select: true` places the caret after the inserted reference, trailing completely covered `footnoteDefinition` blocks stay untouched at root (avoiding delete and re-insert churn in edit and suggest modes), and nested definition blocks passed to `createDefinition` are flattened.
  - Place definitions added by `tx.footnote.createDefinition` before trailing empty default paragraphs.
  - Declare `BaseFootnoteDefinitionPlugin` and `BaseParagraphPlugin` as dependencies of `BaseFootnotePlugin`, and `FootnoteDefinitionPlugin` as a dependency of `FootnotePlugin` (updates compiled schema fingerprints for reference-only editors while preserving fingerprints when both plugins are already installed).
  - Remove unused or colliding footnote type exports (`FootnoteAnchor`, `FootnoteDefinitionElement`, `FootnoteReferenceElement`, `FootnoteElement`, `FootnoteDefinition`, `FootnotePluginState`, `CreateFootnoteDefinitionOptions`) and redundant reads (`read.isResolved`, `read.definitionText`); replace with `Boolean(read.definition({ ref }))` and joining `definition[0].children` text in UI code.
  - Return `boolean` from `update.selectDefinition` and `update.selectReference`, and narrow `read.definition`, `read.definitions`, and `read.references` to exact plugin element entries (`read.definition` includes `| undefined`).
  - Ignore struck-out suggestion footnotes in semantic reads (`definition`, `definitions`, `references`, `refs`, `isDuplicateDefinition`, `anchor`) while keeping `nextRef`, duplicate-definition collision checks, and unprojected HTML encoding unfiltered so pending deletions are never reused or dropped on copy.
  - Reuse unchanged footnote blocks in `EditorStatic` by anchor key instead of `render: { readsDocument: true }` (custom static footnote components reading beyond `read.anchor` can opt back with `.configure({ render: { readsDocument: true } })`), and omit dangling `target` and `href` values for unresolved references and uncited definitions on the main root.
  - Remap colliding pasted footnote reference and definition pairs to the next free numeric ref across document, table cell, multi-cell, and table pastes while preserving table grid shape.
  - Decode id-less GitHub footnote list items, trim trailing whitespace around copied GitHub backrefs, and keep partial copies from static footnote definitions as plain prose.

- [`7b6db1c8ae9646f8463fc2973343e80270f37851`](https://github.com/udecode/plate/commit/7b6db1c8ae9646f8463fc2973343e80270f37851) – Scope footnote anchors, HTML serialization, and static rendering by content root, and omit fragment targets for unresolved named-root footnotes.

- [`03728bdfeb4f32378afad5ee07c6f4def159ad1e`](https://github.com/udecode/plate/commit/03728bdfeb4f32378afad5ee07c6f4def159ad1e) – Add `Mod+Alt+F` (`mod+alt+keyf`) shortcut to insert and focus a footnote and unify `Escape` inside `footnoteDefinition` blocks across Pageless and Paged views to return focus to the matching inline reference.

- [`3aeb1d11766aff8bbc9e8b8a16d0a897b828104f`](https://github.com/udecode/plate/commit/3aeb1d11766aff8bbc9e8b8a16d0a897b828104f) – Re-export `plitejs` foreign-surface bridge, Shadow DOM helpers (`platejs/dom`), `useForeignSurface` and `<Plate nested>` (`platejs/react`), and `createNestedEditorSearchSource` (`platejs/search`).

- [`1cfe8ca784476767d6f98e93d27669a4c773d812`](https://github.com/udecode/plate/commit/1cfe8ca784476767d6f98e93d27669a4c773d812) –

  - Accept a single map or a non-empty tuple of `defineFormats(...)` calls (`PluginFormatMapInput`) on `formats` in plugin constructors and `.extend()`, evaluate callback `formats` in `.extend()`, and remove `formats: null` from plugin types.
  - Support priority-ordered Markdown element encoders, mark decoders, and mark `wrap` writers (`priority?: number`) with `undefined` decline fallthrough, operation-scoped leaf wrapping, and equal-priority conflict errors for duplicate element encoders and cross-owner overlapping mark writers.
  - Compose element `plainText` encoders with multi-property element-property wrappers so `BaseListPlugin` preserves list markers on headings, blockquotes, code blocks, and other configured targets.
  - Add `DocxNodeMappingInput` tuples for multi-property plugins and reject duplicate DOCX declarations targeting the same element, mark, or `(plugin, property)`.
  - Remove leaked internal format-mapping type exports `PluginProductNodeMappingRegistry`, `PluginSelfHtmlMappingMap`, and `PluginForeignHtmlMappingMap`.

- [`5c0aff5d261697b1e237946af31fc5230ad72247`](https://github.com/udecode/plate/commit/5c0aff5d261697b1e237946af31fc5230ad72247) – Add `editor.plugin(BaseHeadingPlugin).read.canSetLevel(level)`, which answers whether `setLevel(level)` can apply to every selected block. A menu can disable a heading level the caret's parent cannot hold.

- [`2d7de0f3d630f8d13e9150910268d8c9925abed3`](https://github.com/udecode/plate/commit/2d7de0f3d630f8d13e9150910268d8c9925abed3) – Route internal deep clones across comments, footnotes, AI context, and DOCX through Plite's Hermes-safe clone helper.

- [`bd4ea7fa51fab277cb38cc7d7f078b0e8f0554a5`](https://github.com/udecode/plate/commit/bd4ea7fa51fab277cb38cc7d7f078b0e8f0554a5) – Re-export `createHistoryCoordinator`, `HistoryCoordinatorEnsureMountedInfo`, `HistoryCoordinatorEnsureMountedResult`, `GlobalHistoryTarget`, and updated `useGlobalHistoryShortcuts` and `useEditorHistory` coordinator support from `platejs/history`.

- [`f41097b7f404d24d38217538c7eabda7d3c7760a`](https://github.com/udecode/plate/commit/f41097b7f404d24d38217538c7eabda7d3c7760a) –

  - Re-export the trimmed `platejs/history` surface (`Batch`, `History`, `HistoryJSON`, `HistoryStateApi`, `HistoryTxApi`) with `tx.history.isolate()`, `history: 'isolate'`, and `History.fromJSON(editor, json, { value })`
  - Keep consecutive field fills after a role switch grouped in one undo step, isolate find/replace, lint fixes, input-rule follow-ups, and upload insertions as standalone undo steps, and report caught error causes on comment replay failures

- [`2d8fe82233da9c91219b79c9a683a8410a127dab`](https://github.com/udecode/plate/commit/2d8fe82233da9c91219b79c9a683a8410a127dab) –

  - Prefix all Plate-serialized HTML data attributes with `data-editor-html-` and report any unclaimed `data-editor-html-*` attribute during HTML parsing.
  - Overload `HtmlDecodeContext.preserve` to accept a descendant `Element` target (`preserve(element, ...attributes)`), scoping attribute claims to each claimed element instead of inheriting across descendants.
  - Add `unwrap` to `HtmlElementPropertyCreateRule` so `createsElement` rules control which sibling properties survive unwrapping a non-text leading block.
  - Add HTML serialization and parsing rules for `BaseCalloutPlugin`, `BaseDatePlugin`, `BaseFilePlugin`, and `BaseTocPlugin`.
  - Re-export `serializeHtml`, `HtmlSerializeOptions`, and `HtmlSerializeResult` from `platejs/html/server`.

- [`3e9f5f0906fa343cd4492ef449b65b5395e97275`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) –

  - Read HTML by the same rules in the browser, on a server, and from the clipboard
  - Leave out a property that the schema does not allow on its block, such as an indent on a quote, with a warning, so that parsed content loads
  - Return an error for a mark without an HTML mapping under `lossPolicy: 'reject'`; pass `{ lossPolicy: 'allow' }` to drop it with a warning
  - Keep tables and other content as they are when the page also holds a formula
  - Keep spaces and line endings under `white-space: break-spaces` and `white-space-collapse: preserve`
  - Read each line of a code block that the page shows as a table with line numbers
  - Fix the extra space after a word copied from an app on Windows
  - Fix elements with a content root, whose blocks appeared again in the text of the element
  - Keep the `title` of images, and the color of a table cell on the cell
  - Pass `has` and `report` to `prepareDocument` in HTML mappings
  - Report half of a UTF-16 surrogate pair as `html-malformed-text`, and remove the unused code `html-schema-repair`

- [`bd8e3d40055d4f3a3c8f0fa1a7a88cd6c14418db`](https://github.com/udecode/plate/commit/bd8e3d40055d4f3a3c8f0fa1a7a88cd6c14418db) –

  - Fix `EditorStatic` dropping earlier `leafAttributes` class names when multiple leaf-attribute mark plugins apply to one leaf
  - Decode combined `text-decoration: underline line-through` and nested `font-style: normal` or `text-decoration: none` mark resets on HTML paste
  - Include `source.tag` on AST-stage `html-unsafe-content` element removals and preserve element locations on dropped list HTML styles
  - Remove the DOM entrypoint dependency from `platejs/static`

- [`e151054b5f655dd4c7ea14f9c5b7a66ddf92f9b1`](https://github.com/udecode/plate/commit/e151054b5f655dd4c7ea14f9c5b7a66ddf92f9b1) – Inline safe `<style>` CSS rules (including in-body style blocks and unconditional `@media screen`/`all` rules) during HTML parsing in both browser and server entrypoints while preserving inline-style precedence, `!important`, resource-bearing CSS filtering (including CRLF hex escapes), and linear-time CSS/URL parsing.

- [`868638ac2fe89fc0d7988d0e53db2cda6245c9a5`](https://github.com/udecode/plate/commit/868638ac2fe89fc0d7988d0e53db2cda6245c9a5) – Fix a hydration mismatch in a control that reads `useEditorFocused()` and hydrates after its editor took focus, such as a toolbar behind `Suspense` beside an `EditorContent` with `autoFocus`

- [`6530de587b0a20d8b8c66feab6508880640bfe29`](https://github.com/udecode/plate/commit/6530de587b0a20d8b8c66feab6508880640bfe29) – Add non-destructive `focus` (`{ x, y }`) focal-point coordinates with HTML `object-position` round-trip support to `BaseImagePlugin`.

- [`257e8dc8444b806676844cf0a4f15277bc44c43a`](https://github.com/udecode/plate/commit/257e8dc8444b806676844cf0a4f15277bc44c43a) – Re-export `isComposingKeyEvent`, `ComposingKeyEventLike`, and `ComposingEditorLike` from `platejs/react`, accept React keyboard events in `shouldHandleShortcut` and `matchShortcut`, and apply the unified IME composition guard across shortcut, combobox, table, ink, board, resizable, and CodeMirror handlers.

- [`a82e1dacc8fa52203b18bbaf8896c828fdb1b7b5`](https://github.com/udecode/plate/commit/a82e1dacc8fa52203b18bbaf8896c828fdb1b7b5) –

  - Bound prepared `text/html` clipboard payloads exceeding 5 MiB by raw transfer bytes in `decodeHtmlDataTransfer` while keeping parser node and depth limits on the prepared HTML
  - Add `impact` (`'lossless' | 'lossy'`) to `html-parser-recovery`, `html-unsupported-metadata`, `html-unsupported-root`, `markdown-tag-repair`, `markdown-property-omitted`, `markdown-unsupported-metadata`, and `markdown-unsupported-root` diagnostics
  - Include `model.property` on HTML continuation property omissions and report that property name in `importDocx` `property-dropped` diagnostics

- [`016369091a421c5766536f4fd2ab0c580876409c`](https://github.com/udecode/plate/commit/016369091a421c5766536f4fd2ab0c580876409c) –

  - Preserve table column widths, positive `marginLeft`, row heights, direct cell/row/table shading, and explicit or hidden (`nil`) cell borders in `importDocx` and `exportDocx`.
  - Decode Word `Table of Contents` content controls and `TOC` fields into `toc` blocks in `importDocx`, and wrap exported `toc` blocks in an `editor:toc` content control for lossless round-trips.
  - Preserve normalized column widths, row heights, positive table indentation, cell shading, and explicit borders when pasting tables from Microsoft Word or Excel via `WordPastePlugin`.
  - Validate `limits` (`maxBytes`, `maxNodes`, `maxDepth`) as positive safe integers throwing `TypeError` across HTML and Markdown parsing and streaming APIs.
  - Preserve the editor value type `V` in `HtmlApi<V>.serialize({ document })`.

- [`8ee72e795429f52fee828992188a3c20d3419575`](https://github.com/udecode/plate/commit/8ee72e795429f52fee828992188a3c20d3419575) –

  - Re-export `defineIndex`, `EditorIndexCycleError`, `useEditorIndex`, and reactive index types from `platejs` and `platejs/react`.
  - Export `tocHeadingsIndex` from `platejs/toc`, and back `BaseTocPlugin` and `BaseFootnotePlugin` reads with incremental reactive indexes.

- [`14fbdbf0ce6ab28afd74f4441191f43b25144004`](https://github.com/udecode/plate/commit/14fbdbf0ce6ab28afd74f4441191f43b25144004) – Unify `BaseIndentPlugin` update options and remove `BaseTextIndentPlugin`.

  - Flatten `IndentChangeOptions` on `BaseIndentPlugin.update.increase` and `decrease`, and add list-family-safe `set` and `clear` commands.
  - Require positive safe integer `indent` values (`validationVersion: 2`), clamp or unset `indentMax` safely, compose caller `match` with `targetPlugins`, and skip locked blocks in indent, line-height, and alignment updates.
  - Remove `BaseTextIndentPlugin`, `TextIndentPlugin`, `PLUGINS.textIndent`, `data-text-indent`, and Word paste `textIndent` emission, stripping legacy `indent: 0` and undeclared `textIndent` during v54 migration.

- [`c0aaa2ccf1598819d6a0530f4a343a47e4895bdf`](https://github.com/udecode/plate/commit/c0aaa2ccf1598819d6a0530f4a343a47e4895bdf) – Keep ink strokes visible across edits, wraps, RTL, and narrow viewports, support drawing on block-level void elements (such as images and videos with `[data-ink-box]`, scaling proportionally on resize), delete ink atomically when its block or marked paragraph is deleted (`Cmd+Z` restores both), and remove `InkSign`, `InkCopyView`, `InkSignPlace`, the `InkContent` `sign` prop, and the `ink-gone` record set.

  **Migration:** Remove `InkSign`, `InkCopyView`, and `InkSignPlace` imports and drop the `sign` prop from `<InkContent {...props} />`. If your app persists older beta document snapshots containing `records['ink-gone']`, strip that key before loading.

- [`3a8a547f5051ef46bdbea9360149e13da61d3b5f`](https://github.com/udecode/plate/commit/3a8a547f5051ef46bdbea9360149e13da61d3b5f) – Keep ink marks attached to their words across edits elsewhere in the same paragraph and across line wraps with shape-aware reflow (`flow`, `box`, `span`, `rigid`), add `BaseInkPlugin.read.liveMarks()`, and support live-block passages (`InkPassage.block`) and `{ block, start, end }` ranges in `read.range` and `InkPlugin.api.images`.

- [`cc2863a312dcb15d1ebc65dbf825584d33df0cf7`](https://github.com/udecode/plate/commit/cc2863a312dcb15d1ebc65dbf825584d33df0cf7) –

  - Add `strokeWidth` (`s` | `m` | `l` | `xl`), live stroke color and opacity preview, coalesced pointer sampling, Shift 8-way straight-line lock, `[` / `]` width stepping, pen-local style memory, and zoom-aware dual-ring pen/eraser cursors to `platejs/board` and `platejs/board/react`
  - Add smooth quadratic-Bezier pen outlines, flat chisel highlighter ends, and an adaptive dual-ring brush cursor to `platejs/ink` and `platejs/ink/react`

- [`388a1b86cbf4d177e465ad3246ecdde8e5f16f56`](https://github.com/udecode/plate/commit/388a1b86cbf4d177e465ad3246ecdde8e5f16f56) – Promote `platejs/board`, `platejs/board/react`, `platejs/ink`, and `platejs/ink/react` out of `labs`, split `platejs/board/export` (`BoardExportPlugin`), `platejs/ink/export` (`InkExportPlugin`), and `platejs/ink/ai` (`InkAIPlugin`), add `includeInk` to `DocxExportOptions`, require export plugins when `includeInk: true` is passed to static HTML or DOCX export, and remove `inkStrokeText`, `inkAddAnchoredMark`, `inkMeasureAnchor`, and the timeline re-export from `platejs/ink`.

  - Add `foldInkPlaces` to `platejs/ink` for documents that you send to people who can only read
  - Add `digitize` to `SyncGrant` so a server-side agent with `suggest` access can mark ink as dealt with
  - Add `projectDocxDocument` to `platejs/docx` to rearrange the projected document and its comments before `exportDocx`
  - Keep ink on its words in `projectAuthoredDocument`, static HTML of named roots, DOCX headers and footers, and print

- [`0461a263a2c13299d680f2d894dc125d78e35e0e`](https://github.com/udecode/plate/commit/0461a263a2c13299d680f2d894dc125d78e35e0e) – Add pen brush styles (`solid`, `fountain`, `calligraphy`, `pencil`, `dashed`, `dotted`), highlighter-only eraser filtering (`only: 'highlighter'`), an ephemeral synced laser pointer tool (`{ type: 'laser' }`), and chronological freehand stroke replay (`InkPlugin.api.replayMarks` / `stopReplay`).

- [`b394752f55273cea3a929311b9a49a5dc154ddbb`](https://github.com/udecode/plate/commit/b394752f55273cea3a929311b9a49a5dc154ddbb) – Preserve ink marks across Copy, Cut, Paste, partial-span Paste, and block Duplicate with single-step undo

- [`a410ebb53bd8d38def5bdb7099a803d750848f72`](https://github.com/udecode/plate/commit/a410ebb53bd8d38def5bdb7099a803d750848f72) – Make `InkContent`'s `sign` prop optional for headless setups, ignore ink capture over block-level void elements instead of mis-anchoring onto neighboring paragraphs, and measure sibling blocks when rendering edited multi-block Digitize passages.

- [`b651022a7b8b5302f2a1c695cd7ad5166e31f72c`](https://github.com/udecode/plate/commit/b651022a7b8b5302f2a1c695cd7ad5166e31f72c) – Fix ink clipboard and stroke-text validation: preserve `brush.style` and partial inline `voids` across copy/paste, ignore malformed `application/x-editor-ink` clipboard payloads without throwing, and reject invalid brush styles, non-positive sizes or opacities, and inverted timings in `decodeInkStrokePayload`.

- [`71f62cad0e643d0c8121480651a74858499779a8`](https://github.com/udecode/plate/commit/71f62cad0e643d0c8121480651a74858499779a8) – Add remote deletion convergence for synced ink marks, live collaborative pen presence over `SyncPlugin` pointers, per-author ink visibility filtering (`hiddenAuthors`, `setHiddenAuthors`, `toggleAuthor`), and a normal-mode hover attribution card with `Alt+click` mark selection.

- [`7a0e402a17374c80d3c16537a6c2988ffb28949f`](https://github.com/udecode/plate/commit/7a0e402a17374c80d3c16537a6c2988ffb28949f) – Replace `InkLayer` with `InkContent`, which mounts as the ink plugin's `wrapContent` slot. In development, it throws when anything sits between the Editable and the ink layer, such as a toolbar the layer would cover.

  **Migration:** Replace the `wrapContent` slot that rendered `<InkLayer sign={Sign} />` after its children with `wrapContent: (props) => <InkContent {...props} sign={Sign} />`.

- [`d8be70886ed9a7bfa0b016daaca901cfb335e95f`](https://github.com/udecode/plate/commit/d8be70886ed9a7bfa0b016daaca901cfb335e95f) – Expose `data-ink-tool`, `var(--ink-cursor, crosshair)`, and optional `className`/`style` forwarding on `InkContent`'s overlay layer gated on active non-read-only, non-hidden tools.

- [`d77c7d130811bceae182c260b60337a8f949f3fd`](https://github.com/udecode/plate/commit/d77c7d130811bceae182c260b60337a8f949f3fd) –

  - Add experimental digitized ink state on `BaseInkPlugin`: the `ink-digitized` record set, `tx.plugin(BaseInkPlugin).setDigitized(ids, value)` and `editor.plugin(BaseInkPlugin).read.shownMarks()`. Digitized marks stay saved without showing signs or deleted signs, leave with `remove`, and drop orphan digitized records on load.

- [`498f31bd0596b6f2c7b28ca659d641c8130cd447`](https://github.com/udecode/plate/commit/498f31bd0596b6f2c7b28ca659d641c8130cd447) – Freeze editable DOM editability, native text selection, and iOS callouts during active Ink Draw without toggling logical `readOnly`, seal strokes on `lostpointercapture` while holding the live preview until the committed mark paints, keep `Cmd+Z`, `Escape`, and lasso `Backspace`/`Delete` working from the ink layer without focusing the editable on pen or touch, and ignore stylus `pointerType === 'pen'` in `NodeSelection` marquee drags.

- [`6ee702bf7cb0bf9031cfe5ade1891c553867bbb8`](https://github.com/udecode/plate/commit/6ee702bf7cb0bf9031cfe5ade1891c553867bbb8) – Improve ink annotation capture and reflow for circled phrases, em-dash word joins, wavy underlines, text-to-margin callouts, and margin symbols across column resizes.

- [`d4459c65e9556a9c082cfb4997da760b9a9409a5`](https://github.com/udecode/plate/commit/d4459c65e9556a9c082cfb4997da760b9a9409a5) –

  - Add the eraser to `platejs/ink/react`. `setTool({ size, type: 'erase' })` removes each mark whose painted ink the eraser's path touches. One contact's removals undo as one step unless another edit, local or remote, lands between them. `InkTool` is now a union, so code that reads `tool.brush` checks `tool.type === 'draw'` first.

- [`405fd82c363be236baba67a96033653dd735683b`](https://github.com/udecode/plate/commit/405fd82c363be236baba67a96033653dd735683b) – Keep a pen mark's sign where its block stood when the block is deleted while the mark is being drawn, here or by a collaborator, however many other edits come before the mark saves

- [`b79225414f950beff240f0c85aab8149ebce6dbe`](https://github.com/udecode/plate/commit/b79225414f950beff240f0c85aab8149ebce6dbe) –

  - Add experimental `editor.plugin(InkPlugin).api.images(passages, { maxSide })` (with `InkImagesOptions` and `InkPassageImages` types) to render `inkAlone` and `inkOnText` Canvas 2D PNGs, pixel mark boxes, and inline void text from the live view.

- [`3b41838cb5c8964167526c1fe0d4e137d625c564`](https://github.com/udecode/plate/commit/3b41838cb5c8964167526c1fe0d4e137d625c564) – Focus the Editable without scrolling after a Lasso drag completes in `InkPlugin` so dragging a lasso in a scrolled document no longer snaps back to the caret mid-drag.

- [`386eb106088a769eb68486aa241748c844114ffe`](https://github.com/udecode/plate/commit/386eb106088a769eb68486aa241748c844114ffe) –

  - Add the lasso to `platejs/ink/react`. `setTool({ type: 'lasso' })` draws a loop that picks the marks with more than half their samples inside it, and its press focuses the Editable so the keys reach the pick. While the lasso is on, Backspace or Delete removes the picked marks in one undo step and Escape clears the pick. Keys with Alt, Control or Meta, input method keys and the repeats of a held key leave the pick alone. Any other tool and hiding ink clear the pick. An eraser or lasso contact now ends when its primary button lifts while another button stays down.

- [`37d27797cb476bab4efa22e0a491effe711830e1`](https://github.com/udecode/plate/commit/37d27797cb476bab4efa22e0a491effe711830e1) –

  - Clip cross-page ink strokes cleanly across page headers, footers, footnotes, and top/bottom page margin bands in `PaginationSurface`.
  - Overlay ink SVGs directly onto matching rendered HTML blocks in `renderStaticHtml(..., { includeInk: true })` (with a standalone section fallback only for unmatched blocks).
  - Support `exportDocx(..., { includeInk: true })` by embedding passive PNG ink drawings right after their anchored paragraphs.

- [`d2af1efb9783ba40aa5d8ef856eeb42c9c462368`](https://github.com/udecode/plate/commit/d2af1efb9783ba40aa5d8ef856eeb42c9c462368) –

  - Fix the ink layer holding the outline of each removed pen mark in memory while undo history can still restore that mark

- [`0938c3d8da13cf94bf8e7bcee15731b73f0ca2a2`](https://github.com/udecode/plate/commit/0938c3d8da13cf94bf8e7bcee15731b73f0ca2a2) – Save pen marks in a packed format about half the size. Marks saved by 54.0.0-beta.2 still read, but an app still on 54.0.0-beta.2 shows none of the marks this version saves

- [`6bed86f7cc939a9ddbd1c9601c0d5b8ddea3ad30`](https://github.com/udecode/plate/commit/6bed86f7cc939a9ddbd1c9601c0d5b8ddea3ad30) –

  - Add experimental `read.passages(ids)` and `read.range({ copy, start, end })` on `BaseInkPlugin` (with `InkPassage`, `InkPassageMark`, `InkPassageWord`, and `InkRangeInput` types) to read marked line passages and resolve saved copy character offsets to live ranges.

- [`847716624d4ad66308e51dca3827b9aee4eeb75d`](https://github.com/udecode/plate/commit/847716624d4ad66308e51dca3827b9aee4eeb75d) – Fix ink placement on hidden text blocks, CSS-scaled lasso drag and brush cursor alignment, margin clipping inside scroll and column containers, stale void ink after media source or crop changes, and 1-tap mark selection in Lasso

- [`75ccea043df637b9405f396a3f0ac9d0d5e7c284`](https://github.com/udecode/plate/commit/75ccea043df637b9405f396a3f0ac9d0d5e7c284) – Add print visibility toggle (`printInk` / `InkPlugin.api.setPrintInk`), pure-JS static HTML ink SVG export (`renderInkDocumentSvg` and `renderStaticHtml(..., { includeInk: true })`), and pagination page-break gutter splitting for strokes crossing `[data-editor-page-gutter]` bands.

- [`a256f4e034b6aa33727e360f443e334fe8886511`](https://github.com/udecode/plate/commit/a256f4e034b6aa33727e360f443e334fe8886511) – Fix Ink annotations that slightly graze an adjacent paragraph's empty padding or rim from turning into multi-block marks, keeping word circles and strokes attached to their wrapped words across column reflow.

- [`a26683346efe7689acc2a8f69c0e221dee04d0e9`](https://github.com/udecode/plate/commit/a26683346efe7689acc2a8f69c0e221dee04d0e9) –

  - Add `ink-rounds` (`submitRound`, `read.round`, `read.rounds`) with `ownerField: 'author'` on `ink-marks` and `ink-rounds` plus client `read.canRemoveMark` filtering
  - Widen `setDigitized` to store structured `InkDigitizedMeta` (`read.digitized`) and enrich `InkPassage` with spatial `clusters` and `{ author, kind, roundId?, shape }` on `InkPassageMark`
  - Export pure-JS zero-DOM `renderInkPassageSvg` from `platejs/ink`

- [`c01f11cc5024e0431fe211a2f982d8f478a752d8`](https://github.com/udecode/plate/commit/c01f11cc5024e0431fe211a2f982d8f478a752d8) – Add an interactive draggable and rotatable on-screen straightedge ruler (`InkRulerState` and `InkPlugin.api.setRuler`) with magnetic edge snapping while drawing, plus full 8-handle resize and top rotation handles on lassoed ink selections.

- [`dffae16cdf7e17595560985bbbca0982b69e5ecd`](https://github.com/udecode/plate/commit/dffae16cdf7e17595560985bbbca0982b69e5ecd) – Fix ink marks left off their words after a style change moves the words without resizing the paragraph. Marks now place again a quarter second after the last edit, layout change or scroll

- [`9a59062f4719db64336066ac0e8429cb1c521cbc`](https://github.com/udecode/plate/commit/9a59062f4719db64336066ac0e8429cb1c521cbc) – Add hold-to-snap Smart Shapes (circles, ellipses, rectangles, arrows), baseline-snapping Smart Highlighter, stylus tilt pressure modulation and barrel-button quick lasso, headless `updateMarks` and `duplicateMarks` edits, lasso bounding-box corner resize handle, and `mode: 'partial'` segment-splitting eraser.

- [`f7e3f32bf609ca9ad6ffa8d2c2060d13e00ca5f3`](https://github.com/udecode/plate/commit/f7e3f32bf609ca9ad6ffa8d2c2060d13e00ca5f3) –

  - Replace `InkViewState.showDigitized` and `InkPlugin.api.setShowDigitized` with `digitizedMode: 'dim' | 'hide' | 'show'` (default `'hide'`) and `setDigitizedMode(mode)`, painting digitized marks at 30% opacity in `'dim'` and full opacity in `'show'` with `data-ink-digitized="true"` while keeping the eraser, Backspace, and Delete off them.
  - Add `InkViewState.fingerDraws` and `InkPlugin.api.setFingerDraws(fingerDraws)` with non-passive `touchstart`/`touchmove` stylus palm rejection and pen-over-touch preemption.
  - Upgrade `InkContent` with an SVG `<circle data-ink-eraser-ring>` hover/drag indicator, atomic `pointerup` eraser commits filtered by `read.canRemoveMark`, fallback-only `+22px` underline matching, `[data-ink-passthrough]` review-control click-through in draw mode, and Round 2 authored-suggestion styling plus `priorMarkIds` fading in `api.images`.

- [`4fee183455c0b47330198f30fc9afcd66f43c34a`](https://github.com/udecode/plate/commit/4fee183455c0b47330198f30fc9afcd66f43c34a) – Skip redundant `InkContent` layout re-measurement on text keystrokes in unmarked blocks when no ink marks changed or moved.

- [`cd8ae9a946845dc65068b96621a52d68e026b2a3`](https://github.com/udecode/plate/commit/cd8ae9a946845dc65068b96621a52d68e026b2a3) –

  - Add predictive stylus ink preview (`getPredictedEvents()`), 2-finger tap undo, 3-finger tap redo, pinch-zoom cancel passthrough, `InkPlugin.api.toggleLastTool()`, keyboard mark traversal (`Tab` / arrow-key nudge with `aria-live` announcements), and vertical writing-mode plus mixed-bidi layout measurement.

- [`e7e7ac4f72e10b64991d863374d0a83475b29d8d`](https://github.com/udecode/plate/commit/e7e7ac4f72e10b64991d863374d0a83475b29d8d) –

  - In `platejs/ink/react`, changing the Draw tool, hiding ink or turning the view read-only now ends the current pen or eraser contact at once, and a pen stroke that ends this way saves nothing more. Turning the view read-only turns the tool off, even when it turns back in the same batch. While ink is hidden, every press reaches the content. The pen and the eraser read the layer's position at each sample, so a removal that moves the layer leaves the next sample on the ink under the pointer. `setTool` returns false and keeps the current tool for a `size` that is not a finite number above 0, a brush `opacity` that is not a number above 0 and at most 1, or a brush `color` that is not a non-empty string.

- [`07685614d0298cc6e5a47454ba13a91cfba0cb54`](https://github.com/udecode/plate/commit/07685614d0298cc6e5a47454ba13a91cfba0cb54) – Synthesize obstacle-avoiding topological contours with personal hand-style residuals for wrapped 2D ink enclosures and compound callouts while keeping draw-width offscreen VLM capture and exact raw-stroke restoration.

- [`7bc3175013df3e0a08e41c5852c3014dcea1043f`](https://github.com/udecode/plate/commit/7bc3175013df3e0a08e41c5852c3014dcea1043f) – Speed up typing, drawing, scrolling and deleting many marked blocks in documents with many ink marks. `read.marks()` keeps each unchanged mark's object between reads.

- [`6d7c41251cab3bd08f73fc5a1f40372c7cd238a8`](https://github.com/udecode/plate/commit/6d7c41251cab3bd08f73fc5a1f40372c7cd238a8) – Leave out the ink paragraph snapshots no mark points at when an editor opens a saved document, so a removed mark's words leave the file at its next save. Snapshots saved by 54.0.0-beta.2 stay, so an app still on beta.2 can undo back to its own marks.

- [`0274644f3fbfcef7555711eb693fd055ed698f34`](https://github.com/udecode/plate/commit/0274644f3fbfcef7555711eb693fd055ed698f34) –

  - In `platejs/ink`, a mark drawn on a mention, or on another inline void, now shows its changed sign once that void is swapped for a different one or its properties change, instead of staying on the new one. A void's id and review marks don't count, so a mark on a suggested mention stays live when the suggestion is accepted. A mark saved before this change on a block that holds an inline void shows that sign too, because its saved copy has no record of the voids.

- [`105b77cf771468ab28c700d9f3f7dad23f3d9962`](https://github.com/udecode/plate/commit/105b77cf771468ab28c700d9f3f7dad23f3d9962) – Allow Ink Draw strokes started in the whitespace beside a loaded centered media or void block to capture ink cleanly instead of dropping input as a dead zone, while still skipping unloaded zero-size media placeholders.

- [`510aa3f77a4331e1717fbc3184510bbdb18a637d`](https://github.com/udecode/plate/commit/510aa3f77a4331e1717fbc3184510bbdb18a637d) –

  - Omit `position: relative` from inline `EditorElement` wrappers so a native text caret beside an inline chip paints above the chip instead of behind it.

- [`ee8116e64ed432b3f17d230287216bc2ceea01dd`](https://github.com/udecode/plate/commit/ee8116e64ed432b3f17d230287216bc2ceea01dd) – Enforce `inputRuleVeto` element and mark guards for `defineInputRule` `insertText` and `insertBreak` rules inside `BaseCodeBlockPlugin`, inline code, and delimited inline spans

- [`8f9b4672daa4c71055f2e7a0cc633d114e89cd89`](https://github.com/udecode/plate/commit/8f9b4672daa4c71055f2e7a0cc633d114e89cd89) –

  - Extend `inputRuleVeto` to a discriminated union (`{ element: string } | { mark: string }`), contribute `{ mark: context.schema.key }` from `BaseCodePlugin`, and block typing/break input rules inside inline code while keeping URL pastes over selected inline code, bold/smart quotes around inline code, and unclosed-backtick suppression working across all mark rules.
  - Bind `InputRulesPlugin` immediate Backspace revert to the exact committed transaction, view, and root, fixing named-root revert misses, cross-view Backspace corruption, and multi-edit `editor.update` batch corruption.
  - Accept NBSP (`\u00A0`) alongside ASCII space on all space-triggered block shorthand rules (`HeadingRules`, `BlockquoteRules`, `HorizontalRuleRules`, `CodeBlockRules`, and list rules).
  - Fix `matchDelimitedInline` across multi-leaf text spans and `requireClosingDelimiter: true`, refuse spans crossing inline elements, voids, or vetoed marks, and decline inline `$a$` math inside links without throwing.
  - Remove `createBlockStartInputRule`, `BlockStartInputRuleConfig`, `getBlockTextBeforeSelection`, `InputRulesDefinition`, `ResolvedInputRule`, `ResolvedInputRulesMeta`, `TrailingBlockDefinition`, and `TrailingBlockPluginState.level`; require a `PluginReference` descriptor for `TrailingBlockPluginState.type` (default `BaseParagraphPlugin`).

  **Migration:**

  - Update `inputRuleVeto.of(context.schema.type)` to `inputRuleVeto.of({ element: context.schema.type })` (or `{ mark: context.schema.key }` for literal marks).
  - Replace `createBlockStartInputRule(...)` with `defineInputRule(...)` + `matchBlockStart(...)`, and `context.getBlockTextBeforeSelection()` with `context.getBlockStartText() ?? ''`.
  - Replace `TrailingBlockPlugin.configure({ initialState: { type: 'paragraph' } })` with `TrailingBlockPlugin.configure({ initialState: { type: BaseParagraphPlugin } })` (or omit `type` to use the default).

- [`442b59c9037c989bb92239b835aabb07c1b6197d`](https://github.com/udecode/plate/commit/442b59c9037c989bb92239b835aabb07c1b6197d) –

  - Remove internal-only `platejs/interchange` mirror exports to match `plitejs/interchange`.

- [`f4107dd8bbfcf7ccb79e9999a2e047c2cf8c5841`](https://github.com/udecode/plate/commit/f4107dd8bbfcf7ccb79e9999a2e047c2cf8c5841) – Clear stale editable activeElement on iOS window blur so tapping the editor after dismissing the software keyboard reopens it on the first tap

- [`960e48d50054e3d68c6588577d0ad0d088f44b59`](https://github.com/udecode/plate/commit/960e48d50054e3d68c6588577d0ad0d088f44b59) –

  - Update `katex` optional peer dependency from `0.16.22` to `0.19.1` to fix GHSA-238p-pmpm-9mq7, and remove `@types/katex` now that KaTeX ships bundled types.

- [`1dd58f2ddb9a2899d426b23e9a55b1ef687f8738`](https://github.com/udecode/plate/commit/1dd58f2ddb9a2899d426b23e9a55b1ef687f8738) – Synthesize `validationVersion: 1` for custom property validators in `platejs/compiler`, coalesce adjacent plain text leaves after mark stripping in `deleteExpandedTextRange`, strip disallowed element properties when `details` promotes a first child to `summary`, and place the caret at the first text leaf when `BaseLockPlugin` inserts a nested container block on `InsertBreak`.

- [`f9cec78d6e28878562b4203acb55821ece940bbc`](https://github.com/udecode/plate/commit/f9cec78d6e28878562b4203acb55821ece940bbc) – Fix 6 kernel-law regressions across `columnGroup`, `deleteSlice`, `Delete({ at })`, and `authored` Suggesting mode (`authoredAcceptAll`/`authoredRejectAll`, expanded `breakInsert`, empty non-void heading classification).

- [`eb61d9bc290e8b381747478c452e95078311b2d4`](https://github.com/udecode/plate/commit/eb61d9bc290e8b381747478c452e95078311b2d4) – Collapse plain text leaves into a single span when registry mark renderers emit no host attributes, and skip redundant `data-index` attribute rewrites on shifted virtualized blocks during block splits.

- [`72014a0252e0e04d36c5d57e88e60683c4dcf5f6`](https://github.com/udecode/plate/commit/72014a0252e0e04d36c5d57e88e60683c4dcf5f6) – Fix linear history to merge adjacent same-key `setProps` commits within `mergeWindowMs` and preserve programmatic DOM caret placement while table grid selection is active

- [`4b1bfd7d8ebd5dff1d32caadcf2b41de2dc659db`](https://github.com/udecode/plate/commit/4b1bfd7d8ebd5dff1d32caadcf2b41de2dc659db) – Fix inline-void projection, stale same-transaction fixes, write-permission checks, and async teardown in `platejs/lint`, and add session `dismiss`, `range`, flattened overlap paint, labeled `LintFix`, and array `at()`.

  **Migration:**

  - Read `lint.api.at()` as `readonly LintFinding[]` instead of `LintFinding | null`.
  - Read `fix.text` (and optional `fix.label`) from each `LintFix` entry in `finding.fixes`.
  - Replace `[data-lint-id]` queries with `lint.api.range(finding.id)`.

- [`3e9f5f0906fa343cd4492ef449b65b5395e97275`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) – Fix documents that did not load again because a paste into a list, or a collapsible section that became a list item, gave an indent to a block that cannot have one

- [`3dcee398db20a062baf2cc8788937e57bc799243`](https://github.com/udecode/plate/commit/3dcee398db20a062baf2cc8788937e57bc799243) –

  - Remove `LIST_PRESETS`, `ListPreset`, `ListPresetId`, `LIST_STYLE_SCHEMES`, `createListLevels`, and `formatListOrdinal` from `platejs`; keep `ListLevel`, `ListLevels`, `ListStyleScheme`, `ListMarker`, `defaultLevelStyles`, `read.marker`, `read.ordinal`, and `set({ levels })`. **Migration:** Pass plain `ListStyleScheme` objects to `defaultLevelStyles`, plain `ListLevels` records to `list.update.set({ levels })`, and read formatted labels from `list.read.marker(...)`. Copy preset definitions into your toolbar UI if needed.
  - Fix live and detached compound list marker updates when ancestors are deleted, restyled, reconfigured, or separated by intervening items, and refresh DOM markers when `defaultLevelStyles` changes.
  - Scope `list.update.set({ levels })` to matching `(listId, listType)` runs, clear stale `listLevels` on cross-kind conversions, rebase `%N` compound labels on paste, and preserve explicit list styles across HTML, Markdown, and DOCX codecs.
  - Fix `BaseIndentPlugin` list-family detection, named-root cleanup, lock checks, and stranded paragraph-indent resets.

- [`2854149593d7880cb42624bb1502c970213f5411`](https://github.com/udecode/plate/commit/2854149593d7880cb42624bb1502c970213f5411) –

  - Add `platejs/sync/local` exporting `LocalSyncPlugin` and re-exporting `plitejs/sync/local` storage, oplog, E2EE, and blind-relay APIs.
  - Re-export `createWebLocks` and durable `storage`/`locks` options on `SyncPlugin` (`platejs/sync`), and `openWorkspace` on `platejs/workspace`.

- [`8aa43dcb9ea8ed1d36836e5912901413d277a03b`](https://github.com/udecode/plate/commit/8aa43dcb9ea8ed1d36836e5912901413d277a03b) –

  - Maintain locked content-root lookups incrementally across property, structural, and board reshaping commits
  - Read active transaction drafts in `BaseLockPlugin.read`, veto locked ancestors and `childRoots` during structural writes, and insert schema default blocks with structured refusal errors on `insertBreak`
  - Update `useIsLocked` and `useIsOwnLocked` on document replacement and return `false` safely when `LockPlugin` is not installed

- [`eacb83722d24274af8aa57d6116b3a89dabe8204`](https://github.com/udecode/plate/commit/eacb83722d24274af8aa57d6116b3a89dabe8204) –

  - Check all ranges of `MultiRangeSelection` and cells of `GridCellSelection` in `BaseLockPlugin` lock queries.
  - Prevent `NodeSelectionDrag` marquee drags and focus restores on DOM-frozen editables and restrict `NodeSelectionHighlight` to block node selections.

- [`f8d0bdf2c61ee2fef6943932a76208097147fadd`](https://github.com/udecode/plate/commit/f8d0bdf2c61ee2fef6943932a76208097147fadd) –

  - Enforce `BaseLockPlugin` block and content-root lock rules during `SyncServer` peer admission while preserving client remote replay, `server.run` turns, `lockWriteExemption` fills, and authorized lock/unlock commits

- [`27cab7475eec47b27fc1d93cc6ec47a3d30b8f4b`](https://github.com/udecode/plate/commit/27cab7475eec47b27fc1d93cc6ec47a3d30b8f4b) – Add `platejs/lock` and `platejs/lock/react` for per-block client-side locking with inline field fill exemptions and lock-aware feature guards.

- [`ad8afca493a6801591a53db8976a1d9f0f691598`](https://github.com/udecode/plate/commit/ad8afca493a6801591a53db8976a1d9f0f691598) – Restore default mark selection affinity rules (`hard` on `CodePlugin` and `KbdPlugin`; `directional` on `StrikethroughPlugin`, `HighlightPlugin`, and `ScriptPlugin`) and wire affinity arrow navigation, boundary pinning, and edit guards through the DOM input engine.

- [`43012db41e2791370c76993414637f603121e5a4`](https://github.com/udecode/plate/commit/43012db41e2791370c76993414637f603121e5a4) – Fix stale `render.mark.placement` caching across editors sharing the same mark plugin

- [`d6215c2136bc65fc44cf45958237006a7b6f6937`](https://github.com/udecode/plate/commit/d6215c2136bc65fc44cf45958237006a7b6f6937) – Clean up Markdown mapping types, bare-URL and break-marker serialization, runtime bugs, and default italic delimiter

  - Remove unused and redundant Markdown mapping fields (`build`, `previousSibling`, `serializeUnknown`, `decodeNodes`, `isFlow`, `isPhrasing`, `preserveEmptyParagraphs`, `encodeBlocks`, `resourceLink`), `MarkdownPluginRegistry`, `MarkdownNodeKinds`, `MarkdownDefinition`, and `MarkdownEditor`. Use `decode`, `encodeFlow`, `PluginFormatRegistry`, and `editor.plugin(MarkdownPlugin).api` instead.
  - Serialize bare URLs through the Markdown serializer so CommonMark-only editors emit `<url>` autolinks instead of plain text and GFM table cells keep `|` URLs lossless via escaped-pipe resource links.
  - Fix carriage-return (`&#xD;`), split CRLF across link boundaries, double `<br/>` between table-cell media blocks, literal `U+200B`-only paragraphs, leading BOM diagnostic offsets, CR-only block tags, `remarkStringifyOptions` preserving plugin `join`/`unsafe` settings, `<figure>`/`<figcaption>` owned attribute validation, and table-cell list depth validation.
  - Change default Markdown italic serialization delimiter from `_` to `*` so CJK italic exports without HTML character references under `remark-cjk-friendly`; pass `remarkStringifyOptions: { emphasis: '_' }` to keep underscores.

- [`78987a92e20e96972625f5e3a81af7a182fc1ee5`](https://github.com/udecode/plate/commit/78987a92e20e96972625f5e3a81af7a182fc1ee5) –

  - Keep a Markdown file's leading YAML or TOML front matter. `editor.api.markdown.parse` stores it at `meta['markdown.frontmatter']` instead of reading it as a rule and a heading, `serialize` writes it back first, and `getMarkdownFrontmatter` from `platejs/markdown` reads it
  - Fail `serialize` under the reject policy with `markdown-frontmatter-omitted` when it cannot write the stored front matter back. Under `lossPolicy: 'allow'` it writes the file without the block and warns
  - Start a serialized file with a line ending when its body would otherwise read back as front matter, such as two `---` rules

- [`c00a868b8c8ba745c6d12c486adb044a0186464c`](https://github.com/udecode/plate/commit/c00a868b8c8ba745c6d12c486adb044a0186464c) –

  - Preserve bare URL serialization and incremental Markdown streaming fast paths in minified production bundles.
  - Parse GitHub-style same-line `<details><summary>...</summary>` openers with their body and closing tag cleanly, and report loss instead of silently dropping void/media blocks inside `<summary>`.
  - Round-trip GFM table column alignment (`:---`, `:---:`, `---:`) via `textAlign` when `BaseTextAlignPlugin` is installed, and report `markdown-property-omitted` when the schema cannot store it.
  - Strip leading BOM and align diagnostic source offsets in `editor.api.markdown.parseInline` and inline streams, and preserve leading/trailing spaces on plain-text paste surrounded by blank lines.

- [`b9ae8ae02f322b3b986598ff8bceee1e6ee5ac6b`](https://github.com/udecode/plate/commit/b9ae8ae02f322b3b986598ff8bceee1e6ee5ac6b) –

  - Serialize non-paragraph list items admitted by `BaseListPlugin`'s configured `targetPlugins` (such as headings, blockquotes, code blocks, and `<details>`) as Markdown list items (including inside GFM table cells) while checking `BaseListPlugin` property ownership so custom plugins with their own `listType` property are never hijacked on serialize or parse.
  - Preserve list numbering, nesting, headings, and multi-paragraph containers when copying multi-block open selections as `text/markdown` while keeping single-block partial-selection unwrapping.
  - Split custom block elements decoded from inline Markdown nodes out of paragraphs using schema block/inline metadata instead of hardcoding `image`.
  - Elide key-reordered `omitDefault` JSON tag attributes on Markdown serialize, escape attributes and preserve enclosing marks on refused inline tag fallbacks, skip synthetic emoji probes for non-`remark-emoji` custom plugins on serialize, preserve leading spaces after a BOM on plain-text Markdown paste, and halt tail-healing cleanly on unclosed `<https://...` autolinks without poisoning later inline code.

- [`a29e09abe74b974301a09e51070f065c1e99227c`](https://github.com/udecode/plate/commit/a29e09abe74b974301a09e51070f065c1e99227c) –

  - Fix Markdown export writing document text that a CommonMark or GFM reader runs as HTML or reads as a script link, such as a tag in a details summary, in an equation's TeX or at the start of a footnote. Plate reads the exported file back as the same document.
  - Fix copying part of a code block writing its raw text into `text/markdown`. The copied code is now escaped Markdown text.

- [`2ad50b014c94356114aa2e42c399bedac192ccf9`](https://github.com/udecode/plate/commit/2ad50b014c94356114aa2e42c399bedac192ccf9) –

  - Style an unclosed bold, italic or strikethrough run in a `partial` `parse`, `parseSlice` or `parseInline` preview as it will read once it closes, and hide up to three trailing `*`, `_`, `~` or `\` characters until the next chunk decides them. A later chunk can take back styling a preview showed

- [`828f50035cbbfa158cb2412064a5f8268df7ba16`](https://github.com/udecode/plate/commit/828f50035cbbfa158cb2412064a5f8268df7ba16) –

  - Add `RawHtmlPlugin` to `platejs/markdown`. Installed beside `MarkdownPlugin`, it keeps a Markdown file's raw HTML, such as a README's centered header, and HTML comments on lines of their own. Export writes that HTML back when it passes a check of tags, attributes and URLs, and otherwise writes it escaped with a `markdown-unsafe-content` warning.
  - Keep raw HTML as plain text when `MarkdownPlugin`'s `plainMarks`, or a `serialize` call's, names `rawHtml`.
  - Drop a 53.x document's saved `rawHtml` in `migrateV54` where no plugin declares it, as `migrateV54` drops `ai`.
  - Refuse a 53.x document in `migrateV54` when a pending suggestion changes `ai` and no plugin declares `ai`, instead of opening a suggestion that loses the mark when accepted.

- [`12b0275dbb1bf5a21a6aa8738620bdc85cf71551`](https://github.com/udecode/plate/commit/12b0275dbb1bf5a21a6aa8738620bdc85cf71551) – Remove `RawHtmlPlugin` from `platejs/markdown`. Unmapped raw HTML stays plain text on import and escapes on export, and HTML comments drop with a lossless `markdown-unsupported-node` warning.

  **Migration:**

  - Remove `RawHtmlPlugin` from your `platejs/markdown` imports and plugin lists.
  - If your app saved beta v54 documents containing `rawHtml: true` on text leaves, strip the `rawHtml` property from text leaves before opening them under the updated schema (or increment your named schema `version` and strip `rawHtml` in a migration step).
  - Update saved `{ document, schema }` fingerprints, Yjs rooms, and saved `History` snapshots that included `RawHtmlPlugin` in their schema fingerprint.

- [`824887fff62da30e8297a1d15eef8ee39e9f8c0e`](https://github.com/udecode/plate/commit/824887fff62da30e8297a1d15eef8ee39e9f8c0e) –

  - Fix Markdown that read back differently after a save: code spans with line endings or edge spaces, emphasis around a link, nested emphasis, a bare URL right after text and an empty list item before a nested ordered list
  - Fix streamed Markdown parses that missed a link definition inside a quote or a list item

- [`d4437a6b3a25132cf769acad5821b137ccf8da02`](https://github.com/udecode/plate/commit/d4437a6b3a25132cf769acad5821b137ccf8da02) –

  - Simplify `MarkdownStream`: remove `MarkdownStreamDelta`, `revision`, `baseRevision`, `stableCount`, `done`, optional `slice?`, and `stream.snapshot`; narrow `MarkdownStreamSnapshot` to a discriminated union (`ok: true` with frozen `nodes` and warning diagnostics, `ok: false` with error-first diagnostics and no `nodes`); return `MarkdownSliceParseResult` directly from `stream.finish()`.
    - Migration: check `snapshot.ok` before reading `snapshot.nodes`, read `final.slice.content` from `stream.finish()` when `final.ok`, and reconcile live previews from frozen `===` object identity on committed blocks and table rows instead of `snapshot.delta` or `snapshot.revision`.
  - Fix `MarkdownStream` inline-mode BOM/whitespace handling and surface `stream.finish()` parse errors in `createAIDraftSession`.

- [`876f211ddfd5cb15e520eee124f6b7a1a1cf5dea`](https://github.com/udecode/plate/commit/876f211ddfd5cb15e520eee124f6b7a1a1cf5dea) – Suppress lone trailing `*` markers at line start during Markdown streaming so bold or italic openers do not flash an empty bullet list item before the next token arrives.

- [`a1af219edc003dcbced0eeedb205f92c55616e4b`](https://github.com/udecode/plate/commit/a1af219edc003dcbced0eeedb205f92c55616e4b) –

  - Fix `parseSlice` with `previous` returning a different preview than a fresh parse for streamed Markdown that holds, among others, no-break spaces in a blank line, a math block opened with more than two dollars, a link definition with an escaped bracket, a byte order mark or a lone CR line ending

- [`f38fe351931d6e35552125d088fe4ed5755de5ec`](https://github.com/udecode/plate/commit/f38fe351931d6e35552125d088fe4ed5755de5ec) – Replace stateless `partial` and `previous` streaming options on `editor.api.markdown.parse*` with stateful `editor.api.markdown.stream({ mode, incompleteLinks, lossPolicy, limits })`.

  `editor.api.markdown.stream()` owns single-pass bounded tail healing (emphasis, strikethrough, inline code, inline and block math, links, images, GFM tables, and half-typed registered tags), incremental segment reuse, fixed-width table row and open fence fast paths, revisioned `MarkdownStreamDelta` patches, and strict `finish()` parity with `parseSlice` / `parseInline`.

  **Migration:**

  - Replace `parseSlice(accumulated, { lossPolicy: 'allow', partial: true, previous })` with `const stream = editor.api.markdown.stream()` followed by `stream.append(chunk)` (or `stream.set(accumulated)`) and `stream.finish()`.
  - Remove `partial` from `parse`, `parseSlice`, and `parseInline` option objects, and remove `previous` from `parseSlice` option objects.

- [`3e9f5f0906fa343cd4492ef449b65b5395e97275`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) –

  - Read and write Markdown without `unified`, `remark-parse`, `remark-stringify`, or another remark package
  - Add `syntax` to `MarkdownPlugin` to turn on GFM, math, emoji, CJK emphasis, and MDX
  - Add `processor` to `MarkdownPlugin` for a parser with your own tokenizers, and refuse remark plugins that bring a tokenizer in `remarkPlugins`
  - Keep comments, link definitions, and the lines around an edit as they are when you save a document into its Markdown source
  - Refuse a spread or an expression on a mapped MDX component under `lossPolicy: 'reject'` when the document cannot hold it, instead of dropping it or writing it as text
  - Refuse a mapped component property named `type` or `children`; use another name with `attributes`, such as `attributes: { tone: 'type' }`
  - Report half of a UTF-16 surrogate pair as `markdown-malformed-text`
  - Write `| --- |` below the header of a new table when `tablePipeAlign` is `false`
  - Apply the default `allowedSchemes` of `LinkPlugin` in conversions without an editor, and its configured list in Live Markdown
  - Require the optional peer `entities` to read Markdown outside a browser

  **Migration:** Replace the remark plugins that add syntax with `syntax`, and uninstall the remark packages that you no longer import:

  ```tsx
  import { get as getEmoji } from 'node-emoji';
  import { MarkdownPlugin } from 'platejs/markdown';

  MarkdownPlugin.configure({
    syntax: { cjk: true, emoji: getEmoji, gfm: true, math: true },
  });
  ```

  Pass a parser that runs your own tokenizers in `processor`:

  ```tsx
  import { MarkdownPlugin } from 'platejs/markdown';
  import remarkDirective from 'remark-directive';
  import remarkParse from 'remark-parse';
  import { unified } from 'unified';

  const remark = unified().use(remarkParse).use(remarkDirective).freeze();

  MarkdownPlugin.configure({
    processor: () => ({ parse: (source) => remark.parse(source) }),
  });
  ```

- [`4105671b08400e4d9b1016300cea84ec521bd7f9`](https://github.com/udecode/plate/commit/4105671b08400e4d9b1016300cea84ec521bd7f9) – Unify `platejs/media` embed URL parsing into `parseMediaEmbedUrl` (preserving Vimeo `?h=` hashes and path-ID YouTube precedence), add `ImageRules.autoImage({ variant: 'paste' })`, remove 18 dead/internal exports and `disableEmbedInsert`, widen `AlignedMediaInsertInput['textAlign']` for logical RTL alignment, and derive default `BaseFilePlugin` filenames from URL pathnames.

- [`56d08cf2649ffede11a2864310a7c93c5a556cfe`](https://github.com/udecode/plate/commit/56d08cf2649ffede11a2864310a7c93c5a556cfe) – Prefer `sourceUrl` in `BaseVideoPlugin` plain-text serialization, omit empty URL parentheses across media plain-text encoders, and guard zero or non-integer pixel dimensions in `BaseImagePlugin` DOCX import and export.

- [`7232ab1dfc03c30d554be9336bbec3f5776e9b1e`](https://github.com/udecode/plate/commit/7232ab1dfc03c30d554be9336bbec3f5776e9b1e) – Fix dropped media URLs embedding via `insertData` rules and preserve the autolinked paragraph on undo when pasting space-padded media URLs

- [`2e6c48bdacd557f034b06cfdb679f85f27b58a60`](https://github.com/udecode/plate/commit/2e6c48bdacd557f034b06cfdb679f85f27b58a60) – Add `MediaGuardPlugin` to `platejs/media` for transaction-level media URL policy validation, empty-container refilling, local upload deferral, and capped abortable remote-image rehosting

- [`c591cd0613a1f001ec0b934b4556ea5f779a551a`](https://github.com/udecode/plate/commit/c591cd0613a1f001ec0b934b4556ea5f779a551a) –

  - Preflight `BaseMediaPlugin.api.insertUrl` with `editor.can` before opening the URL prompt, and update `ParagraphPlugin`'s toggle shortcut to `mod+alt+digit0`.
  - Rename `StructuralRuleContext.read` (`StructuralRuleRead`) to `StructuralRuleContext.state` (`StructuralRuleState`) so structural rules keep access to their plugin's own root-scoped `read` methods.
  - Limit void `on.keyDown` cancellation to `event.preventDefault()`, ignore pre-cancelled events, preserve `return false` across `onKeyDown` props, and keep `event.stopPropagation()` stopping later handlers on non-keydown events such as `onPaste`.
  - Scope `BaseLockPlugin` authorization nonces to the active update so refused lock or unlock updates do not leak nonces, and notify `editor.can` subscribers when `BaseFieldPlugin` changes `fillRole`.

- [`6c5bab8626c6f53de6baa432d2c7c86fd9dbda2a`](https://github.com/udecode/plate/commit/6c5bab8626c6f53de6baa432d2c7c86fd9dbda2a) – Migrate Plate v53 and Slate table rows without cells (such as rows covered by a `rowSpan`) into valid empty `tableRow` nodes instead of keeping bare placeholder text or adding phantom cells.

- [`3e9f5f0906fa343cd4492ef449b65b5395e97275`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) –

  - Report half of a UTF-16 surrogate pair as `malformed-text` in every importer of `platejs/migrations`
  - Return `diagnostics` from `migrateDocument` for text that U+FFFD had to repair

- [`23c21bad23f3e741e8b72ce036f21aae348348b9`](https://github.com/udecode/plate/commit/23c21bad23f3e741e8b72ce036f21aae348348b9) –

  - Remove `SchemaElementShapeFor`, `BaseElement`, `BaseNode`, `BaseText`, `BasePoint`, and `BaseRange` re-exports; use `SchemaElementFor`, `Element`, `Node`, `Text`, `Point`, and `Range` instead.
  - Export `SchemaPropertySource`, `SchemaPropertyDescriptorMap`, `EditorRuntimeCarrier`, and `EditorRuntimeOwnerOf`.
  - Add an optional second contributor type parameter to `EditorElementProps<TPlugin, TContributors>` in `platejs/react` and `platejs/static`.

- [`77f4cbebd70190fecbaaa1520685ee02a7ebee67`](https://github.com/udecode/plate/commit/77f4cbebd70190fecbaaa1520685ee02a7ebee67) –

  - Guard plugin schema property handle lookups against `Object.prototype` keys such as `constructor`
  - Preserve `schema.content.elements(...)` defaults and `content.default.properties` during Plate model lowering

- [`c5f16e9db052799a69fd2cf70bdbcf6b89675d79`](https://github.com/udecode/plate/commit/c5f16e9db052799a69fd2cf70bdbcf6b89675d79) – Add configurable multi-level list style schemes (`defaultLevelStyles`, `ListLevel.style`, `LIST_STYLE_SCHEMES`, `LIST_PRESETS`, `createListLevels`), live compound outline label resolution (`read.marker`, `formatListOrdinal`), and DOCX multi-level style/glyph round-trip support to `BaseListPlugin` and `ListPlugin`

- [`b11b099b79cf948f49b4e71e57b8409c7b5a27e7`](https://github.com/udecode/plate/commit/b11b099b79cf948f49b4e71e57b8409c7b5a27e7) – Reconcile scattered multi-span commits without tearing down untouched viewport blocks or live IME compositions in linear and toroidal views, preserve block DOM elements and React widget state across cross-chunk moves, and keep shifted virtualized block splices free of redundant `data-index` attribute rewrites.

- [`3ce314e9d3b2183a215e0b6d7bdf6d1f1b0065ef`](https://github.com/udecode/plate/commit/3ce314e9d3b2183a215e0b6d7bdf6d1f1b0065ef) – Dispatch persisted named envelopes in `migrateDocument` by lineage `id` and `version`, running the ordered step chain for older versions without fingerprint matching and admitting lossless same-version additive schema changes while failing closed with a schema mismatch error on lossy repairs, set canonicalization takeovers, unique-value rewrites, lost authored members, dropped records, or validation errors. Remove `sourceFingerprints` from `defineDocumentMigrations`.

  **Migration:** Delete `sourceFingerprints` from every `defineDocumentMigrations({ ... })` call and remove any `import { fingerprint } from './migrations/.../from'` imports used only for it.

- [`6dc14fa70c119908bfe6be737ca023ec1082240c`](https://github.com/udecode/plate/commit/6dc14fa70c119908bfe6be737ca023ec1082240c) – Replace the legacy Slate bridge with the native document kernel, view, DOM mount, React hooks, and opt-in collaboration/review engine across all `platejs` subpaths

  - Run core editing, selection, history, virtualized viewport rendering, authored suggestions, comment threads, sync, HTML/Markdown/DOCX codecs, and static SSR directly on the native kernel without Slate or `plitejs` compatibility adapters
  - Split end-to-end room encryption into the opt-in `platejs/sync/e2ee` subpath so base `platejs/sync` stays minimal
  - Preserve isolating/void media blocks on HTML paste into non-empty paragraphs, keep static multi-id comment spans free of duplicate `data-comment-id` attributes, and keep `rowSpan` column placement accurate on table row removal
  - Keep the work of an edit to what it changed in long documents and large tables, compile the same plugins once for all editors on a page, and add `doc.splices(before, root)` to tell where the top blocks of two documents differ

- [`f4f653bab32f17bb8307350f1874e191187c9d08`](https://github.com/udecode/plate/commit/f4f653bab32f17bb8307350f1874e191187c9d08) – Preserve another focused field's DOM selection when `NodeSelectionDrag` releases after a focus redirect or receives key events while unfocused

- [`bbfe276a46e7b978f25cd9ea66fcefe6d8fd9e9a`](https://github.com/udecode/plate/commit/bbfe276a46e7b978f25cd9ea66fcefe6d8fd9e9a) – Finish marquee block selection at the last held pointer position when a move arrives with the primary button already released

- [`3dd2aca24c8ed6b341f9ac265f906e0999c957e4`](https://github.com/udecode/plate/commit/3dd2aca24c8ed6b341f9ac265f906e0999c957e4) – Write marquee box styles after committing selection updates during block selection drags.

- [`e0815bb28df33bc7f470c4404512039e4a5c91e7`](https://github.com/udecode/plate/commit/e0815bb28df33bc7f470c4404512039e4a5c91e7) –

  - Stop preventing default on `Shift` and `keyup` events in `NodeSelection` keyboard navigation and reuse Plite's Shadow DOM composed-range helper

- [`257320aaba502b009feb4250b19dad6b0cc062d1`](https://github.com/udecode/plate/commit/257320aaba502b009feb4250b19dad6b0cc062d1) –

  - Type the node a `match` callback receives in a plugin's `tx.nodes.set` as `Element` instead of `any`.

- [`e9ae8794a393b9d5ed6763e2d6f8b47e096ee500`](https://github.com/udecode/plate/commit/e9ae8794a393b9d5ed6763e2d6f8b47e096ee500) – Fix pasting Notion to-do lists, toggles, and callouts from the clipboard so task checkboxes, toggle titles and bodies, and callout blocks with icons are preserved.

- [`7e2bb79c62ad4bb27359110e5639c706aeeb35a3`](https://github.com/udecode/plate/commit/7e2bb79c62ad4bb27359110e5639c706aeeb35a3) –

  - Restore arrow-key navigation into and out of object blocks and their visible captions (`ArrowDown`/`ArrowUp`/`ArrowLeft`/`ArrowRight`).

- [`3e585b5770d0045b8c4deaee0419f9a60869e03a`](https://github.com/udecode/plate/commit/3e585b5770d0045b8c4deaee0419f9a60869e03a) – Mirror `platejs/outline` 1:1 from `plitejs/outline`, re-export `revealTarget` and `revealEditorTarget`, and register `BaseDetailsPlugin` on `revealTarget` so generic `editor.api.dom.reveal` and `revealSearchMatch` unfold collapsed details blocks automatically.

- [`9fc3e9a4ac72ae81db336ef4642da2306729dbd7`](https://github.com/udecode/plate/commit/9fc3e9a4ac72ae81db336ef4642da2306729dbd7) –

  - Make `useEditor()` outside every editing area of an `EditorRoot`, such as in a fixed toolbar, return the editor of the root that holds the caret. A toolbar command such as `editor.plugin(BoldPlugin).update.toggle()` then changes a board's note while the caret is in it. With nothing selected it returns the editor of the primary root. `useEditorSelector`, `useEditorReadOnly`, `useEditorFocused` and the other hooks that read that editor follow it too, and a component whose selected value stays equal no longer renders when the caret moves.
  - Make `useEditorHistory()` with no `editor` or `root` undo and redo the editor `useEditor()` returns. It no longer needs an `EditorRoot` around it.
  - Make `useModelEditor()` under `EditorController` return the document editor of the `EditorRoot` used last, where it threw.

  **Migration:** A lock set through the editor that `useEditor()` returns outside every editing area refuses the commands sent through that editor and no longer locks an `EditorContent`. To lock one `EditorContent`, call `useEditor()` inside its `EditorContainer`:

  ```tsx
  function Lock() {
    const editor = useEditor();

    return (
      <button onClick={() => setEditorReadOnly(editor, true)}>Lock</button>
    );
  }

  <EditorRoot editor={editor}>
    <EditorContainer>
      <Lock />
      <EditorContent />
    </EditorContainer>
  </EditorRoot>;
  ```

- [`d3ae200219ea6a26cbbb31f52c08404966b917b1`](https://github.com/udecode/plate/commit/d3ae200219ea6a26cbbb31f52c08404966b917b1) – Mirror `platejs/sync/mesh` for P2P Negentropy V1 RBSR mesh sync over WebRTC, LAN, and BLE, plus multi-region `SyncServer` room federation (`createRoomFederationPeer`, `SyncServer.applyFederated`, `SyncServer.applyFederatedErasure`).

- [`8f2dafe478e27f8dac3e0e76233e32545276a979`](https://github.com/udecode/plate/commit/8f2dafe478e27f8dac3e0e76233e32545276a979) – Delegate `platejs/pagination/react` `usePageBox` and `PageOverlay` to `plitejs/pagination/react` without private Plite DOM selectors, and remove the duplicate reversed-argument `resolveBlockSectionIndex` export from `platejs/page-chrome` (import `resolveBlockSectionIndex` from `platejs/pagination`).

- [`f0b458fbf0118bbf7621795b131b9e628fe16726`](https://github.com/udecode/plate/commit/f0b458fbf0118bbf7621795b131b9e628fe16726) –

  - Added `resolvePageNumberDisplay`, `compilePageChromeBrowserPrintCss`, and `PageChromeNumbering` exports to `platejs/page-chrome` for `startAt`, `showOnFirstPage`, and browser `@media print` running headers, footers, and page counters.
  - Added DOCX `<w:pgNumType w:start="..." />` import and export round-trip support for `pageNumbering.startAt`.
  - Re-exported `PageNumbering` and `PageNumberPosition` from `platejs/pagination`.

- [`24a77564c956d70ebb39b7afa7d80a3c0a57f59b`](https://github.com/udecode/plate/commit/24a77564c956d70ebb39b7afa7d80a3c0a57f59b) – Contribute block flow flags (`pageBreakBefore`, `keepWithNext`, `keepLinesTogether`) from `BasePageFlowPlugin` into `PaginationPlugin` so virtualized paged documents compute exact page counts on initial mount.

- [`5bac3d9522062724d95489dc74fd3d1ef590dfd7`](https://github.com/udecode/plate/commit/5bac3d9522062724d95489dc74fd3d1ef590dfd7) – Focus newly projected page-bottom footnote bands immediately after inserting a footnote in Paged mode so typed text lands in order without garbling the first character.

- [`a0e806d48f002ded2777a432f3d4c4e5daec7d41`](https://github.com/udecode/plate/commit/a0e806d48f002ded2777a432f3d4c4e5daec7d41) – Render page-bottom footnotes in Paged mode via `footnotePageFlowIndex`, `createPageFootnotesLens`, and `PagedFootnotesBand` without changing the stored footnote schema, and emit CSS `@footnote` and Typst `#footnote[...]` in `compilePageChromePrintHtml` and `compilePageChromeToTypst`.

- [`9f839dbff20980c65d0942d6edd77d9667d8771f`](https://github.com/udecode/plate/commit/9f839dbff20980c65d0942d6edd77d9667d8771f) – Ignore continuation table header mirrors and support `<thead>` to `<tbody>` page-break boundaries in `useTableControls`.

- [`69c1054db6f18ead8e898945adca3d6c212f3c09`](https://github.com/udecode/plate/commit/69c1054db6f18ead8e898945adca3d6c212f3c09) – Add continuous start/end and first-line/hanging paragraph indents (`indentStart`, `indentEnd`, `firstLineIndent`, `setParagraphIndent`), paragraph before/after spacing (`spaceBefore`, `spaceAfter`, `setSpacing`, `clearSpacing`), and first-party `BasePageFlowPlugin` / `PageFlowPlugin` (`keepWithNext` and pagination flow hints) with HTML and DOCX import/export round-trip.

- [`b2e15561794cfef97f7e766d4a5fa71dac0b872d`](https://github.com/udecode/plate/commit/b2e15561794cfef97f7e766d4a5fa71dac0b872d) –

  - Add paragraph tab stops: `IndentPlugin` stores sorted, deduplicated `tabStops` (`{ alignment: 'left' | 'center' | 'right', positionPx }`) through `tx.plugin(IndentPlugin).setTabStops(stops)`, and exports `normalizeParagraphTabStops`
  - Export and import paragraph tab stops as Word `w:tabs`
  - Add `lineNumbers` and `watermark` options to `exportDocx`, written as Word line numbering and a header watermark
  - Return imported Word line numbering and watermarks as `pageChrome` on `importDocx` results

- [`716c3da3f6e159f6efc65d5342388f31471ea96b`](https://github.com/udecode/plate/commit/716c3da3f6e159f6efc65d5342388f31471ea96b) – Scope inline AI edits to the selected substring within a block instead of rewriting the entire block

- [`3106db0d824bb0fa3334aa68f7a5e87e5668a909`](https://github.com/udecode/plate/commit/3106db0d824bb0fa3334aa68f7a5e87e5668a909) –

  - Add follow-up paste rules. A `defineInputRule` rule with `target: 'insertData'`, `resolve` and `followUp` runs `followUp` after a local paste that history saved, as its own undo step on the view that pasted.
  - Add `key` to an input rule's `editor`, which returns a node's stable key, as `editor.key` does.
  - Add `MediaEmbedRules.autoEmbed({ variant: 'paste' })` to `platejs/media`. A YouTube, Vimeo, Dailymotion, Youku, Coub or X link pasted alone on an empty paragraph becomes a media embed above that paragraph, and one undo gives back what the paste landed. A Vimeo link with an `h` parameter stays a link.

- [`8bcb16ca53c2036fd9e01c29d99e98be9b229998`](https://github.com/udecode/plate/commit/8bcb16ca53c2036fd9e01c29d99e98be9b229998) –

  - Re-export `PersistedDocument`, `PersistedSelection`, and `editor.read.persisted(options?)` from `platejs`, move `SerializedEditorSelection` to `platejs/history`, replace `EditorValueInput` with `InitialValue`, and remove `readEditorSelection` and `PlateV54Migration`.
  - Treat `source` in `migrateDocument` as a raw-input fallback so persisted envelopes always migrate from their verified schema identity and mixed raw-and-envelope stores convert with one call shape.
  - Fold deterministic, list-ownership-gated `listId` assignment into `migrateV54` and remove the standalone `migrateListIdentity` export from `platejs/migrations`.

- [`d51cd683a6de113522813fd31cafaf3a16c86025`](https://github.com/udecode/plate/commit/d51cd683a6de113522813fd31cafaf3a16c86025) –

  - Re-export `isPersistedDocument` from `platejs` and use it in `sanitizeImportDocument`.
  - Preserve WeakMap-attached records and `__proto__` record IDs across `migrateDocument` inputs and step outputs.

- [`7a2234cd2bf26a709c0644e46c59c39466bb1f17`](https://github.com/udecode/plate/commit/7a2234cd2bf26a709c0644e46c59c39466bb1f17) –

  - Refuse combining legacy `suggestion_*` marks with native node `.authored` marks or `authored-*` document record sets in `migrateV54` instead of silently overwriting native marks.
  - Preserve `fill.*` element IDs when `migrateDocument` validates an already-current envelope with no migration steps or comment anchor/range mappings, restoring strict idempotency for `plate migrate run --check`.

- [`7c07401a99c99ba5e1451da815cee05bc4b453ab`](https://github.com/udecode/plate/commit/7c07401a99c99ba5e1451da815cee05bc4b453ab) –

  - Remove `EditableProps`, `LeafNodeProps`, `TextNodeProps`, `RenderElementFn`, `RenderLeafFn` and `RenderTextFn`. Use `EditorContentProps` for `EditorContent` props, and write a plugin's `leafAttributes` and `textAttributes` callbacks inline, where Plate infers their props.
  - Type `context.editor` as Plate's `Editor` in every `EditorContent` handler that takes a context, such as `onKeyDown`, `onClick` and `onPaste`, and in the handler types, such as `EditableKeyDownHandler`. `scrollSelectionIntoView` gets Plate's `Editor` too. Export `EditablePointerSelectionEndHandler` from `platejs/react`.
  - Accept a plugin in `PluginPortal` and `BasePluginPortal`, as in `PluginPortal<typeof MyPlugin>`, distribute over unions of plugins, and keep an erased `PluginReference` portal's `schema` optional and kind-dependent.
  - Export `EditorReference`, type `useRootEditor` to return Plate's `Editor`, and refuse at compile time an `EditorRoot` `editor` typed as a non-editor value or a raw Plite editor or view. A generic component that passes its editor to `EditorRoot` constrains it, as in `<E extends EditorReference>`.
  - Remove `name` from `PluginDefinitionInput` and `BasePluginDefinitionInput`.
  - Refuse at compile time a `definePlugin` `schema` key other than `contentRoots`, `element`, `mark` and `properties`, including explicit unions containing Plite-only keys.

- [`04d0e759eed0c44902c6eb77f2bbc6ea1d509528`](https://github.com/udecode/plate/commit/04d0e759eed0c44902c6eb77f2bbc6ea1d509528) –

  - Export `Editor` as an interface on `platejs` and `platejs/react` so consumer `.d.ts` files emit cleanly without `TS2883` errors
  - Bind plugin `read` and `update` context helpers (`api`, `read`, `update`, `viewStore`) to the active editor view, key `DOMPlugin` auto-scroll state by runtime owner, allow Plate `conflicts` descriptors when absent, widen `editor.read.schema.create(Plugin)` under application schema overrides/properties, and reject Plate plugins in `view.install(...)` and nested dynamic dependencies
  - Keep `TransferPlugin` required in React `createEditor` (only `HistoryPlugin` and `AffinityPlugin` are optional on React)
  - Remove `applyDeepToNodes`, `ApplyDeepToNodesOptions`, `defaultsDeepToNodes`, `mergeDeepToNodes`, and `PluginName` from `platejs`

- [`29bcbd62fd52eae12183b302bcb3ebdecc40df9c`](https://github.com/udecode/plate/commit/29bcbd62fd52eae12183b302bcb3ebdecc40df9c) – Rename the `definePluginSlot` re-export to `definePluginCompartment`.

  **Migration:** Replace `definePluginSlot` imports from `platejs` with `definePluginCompartment`.

- [`7006e5fa0f48043801adc60d44591aec13417f9a`](https://github.com/udecode/plate/commit/7006e5fa0f48043801adc60d44591aec13417f9a) –

  - Remove unused `inject` options (`excludePlugins`, `excludeBelowPlugins`, `maxLevel`), `inject.nodeProps` hooks (`classNames`, `transformClassName`, `transformStyle`), `getPluginNodeClass`, and duplicate node prop type aliases (`LeafStaticProps`, `NodeStaticProps`, `TextStaticProps`, `EditorNodeProps`, `EditorHTMLProps`); simplify `getInjectMatch(editor, plugin)` to return `(node) => boolean`
  - Require explicit `inject.nodeProps.styleKey` instead of defaulting to `nodeKey`, preventing invalid inline styles on non-CSS node properties while keeping `lineHeight` styles intact
  - Fix live and static rendering parity across `editOnly.render` element fallbacks (preserving children, declared `contentRoots`, and non-`editOnly` wrappers), `leafAttributes` and `textAttributes` (merging `className`/`style`, passing plugin context and `attributes`, activating numeric `0` marks, and gating on `readOnly`), `useViewElementAttributes` (`editOnly` gating and reserved editor host attribute rejection), and static void-tag `<EditorElement>` rendering

- [`bf9b87c35fc8b27c05ba7903d5d0413ea0cd76db`](https://github.com/udecode/plate/commit/bf9b87c35fc8b27c05ba7903d5d0413ea0cd76db) – Remove `useContentRoot`, `ContentRootController`, and `UseContentRootOptions` from `platejs/react`

  **Migration:** Use `slots.contentRoot`, `useChildRoot`, and `useRootChrome` for element-owned child roots.

- [`af2fd55466381871b51c694b2f630b3c6191a801`](https://github.com/udecode/plate/commit/af2fd55466381871b51c694b2f630b3c6191a801) –

  - Fix SSR `useLayoutEffect` warnings in `EditorRoot` and `EditorContent` providers
  - Fix `EditorProvider` `useEditorContainerRef()` returning `null` when passed a base editor from `useCreateEditor()`
  - Skip `EditorController` context subscriptions when an explicit `editor` or `target` is passed to `useSpeculativeLanes`, `useSpeculativeLane`, `useAnchorGeometry`, `useAnchorGeometryFrame`, `useRangeGeometry`, `useRangeAnchorGeometry`, `useRangeAnchorGeometryFrame`, `useLineBoxAnchors`, `useLineBoxAnchorsFrame`, `useRegisterAnchor`, and `useGlobalHistoryShortcuts`

- [`69a1b13d754f6bd94951fe43ccf4029c54671530`](https://github.com/udecode/plate/commit/69a1b13d754f6bd94951fe43ccf4029c54671530) – Mirror `plitejs/template` 1:1 from `platejs/template` and route shared template path validation and condition evaluation through `plitejs/template`.

- [`857b080090e5c2adbcd5852f57be787c7abda4a4`](https://github.com/udecode/plate/commit/857b080090e5c2adbcd5852f57be787c7abda4a4) – Export DOM selection for logically read-only editors when focus rests on the document or a non-competing control such as a toolbar button.

- [`5240f780d58f5290997915cad1fd460868875f3e`](https://github.com/udecode/plate/commit/5240f780d58f5290997915cad1fd460868875f3e) – Add opt-in `readOnly` support to plugin shortcuts, enable `CommentsPlugin` `mod+shift+m` in read-only views, guard `TablePlugin` read-only keydown writes, clear orphaned `outward`-affinity marks on delete, and clear active `NavigationFeedbackPlugin` range flashes on `editOnly` unmount.

- [`3c20b81c643bb76c76b66b4eaf86a93fce39bc88`](https://github.com/udecode/plate/commit/3c20b81c643bb76c76b66b4eaf86a93fce39bc88) – Consolidate Plate React read hooks and selection reads:

  - Add `editor.read.selection.value()` and remove `readEditorSelection`
  - Merge `useEditorPluginStore` into `usePluginStore(editor, plugin, ...)`
  - Remove `useElementPath`, `useEditorId`, `useEditorMounted`, `useEditorHasSelection`, `useEditorValue`, `useEditorSelection`, and `createZustandStore` from `platejs/react`

  **Migration:** Replace `readEditorSelection(editor)` with `editor.read.selection.value()`, `useEditorPluginStore(editor, ...)` with `usePluginStore(editor, ...)`, `useElementPath()` with `usePath()`, `useEditorId()` with `useEditor().id`, `useEditorMounted()` with `useEditorRootElement(useEditor()) !== null`, `useEditorHasSelection()` with `useEditorSelector((editor) => editor.read.selection() !== null, { dependsOn: 'selection' })`, `useEditorSelection()` with `useEditorSelector((editor) => editor.read.selection(), { dependsOn: ['selection', 'document'] })`, and `useEditorValue()` with `useEditorSelector((editor) => editor.read.children(), { dependsOn: 'document', equalityFn: Object.is })`.

- [`1f7b27ced7f71a3f0684f9346dcba63a79cc7940`](https://github.com/udecode/plate/commit/1f7b27ced7f71a3f0684f9346dcba63a79cc7940) –

  - Remove `useAnnotationStore`, `useAnnotation`, `useAnnotations`, `UseAnnotationStoreOptions`, `Annotation*` re-exports, and unused `ViewSource*` (`ViewSourceOptions`, `ViewSourceStatus`, `ViewSourceError`, `ViewSourceErrorSink`, `ViewSourcePhase`) exports from `platejs/react`.
  - Export `CommentAttachmentChange` from `platejs/comments` as the payload type for `subscribeAttachments`.

  **Migration:** Replace `useAnnotation*` with `editor.anchor`, `commit.changed.anchors()`, and `DecorationSource`. Update `subscribeAttachments` listener types from `AnnotationChange` to `CommentAttachmentChange` from `platejs/comments`.

- [`82c983d464e0ea7f605923b9952c1739cc38cd54`](https://github.com/udecode/plate/commit/82c983d464e0ea7f605923b9952c1739cc38cd54) – Remove `ElementIdPlugin` and reserve `id` across every editor schema

  - `plitejs` schemas now refuse declaring an element `id` property (naming the reserved `id` key), and editor readers type returned elements with a required `id: string` while detached inputs (`ElementIn`, `InitialValue`) and element guards (`ElementApi.isElement`) keep `id` optional.
  - Removed `ElementIdPlugin`, its `generateId` option, `HtmlExportKit` / `HtmlExportSchemaKit`, and the internal `readElementById` helper; Markdown `<block id>`, Ink, HTML export, and document migrations now read core's reserved `id` directly.

- [`af08a8ec008f9ea86dd439f4d1405040263954d3`](https://github.com/udecode/plate/commit/af08a8ec008f9ea86dd439f4d1405040263954d3) –

  - Remove `editor.read.ranges.project` and `ProjectedRangeSegment` re-export

- [`c006703caf41807bc7e3e95bb3846430aa3b9c3b`](https://github.com/udecode/plate/commit/c006703caf41807bc7e3e95bb3846430aa3b9c3b) – Remove the `platejs/tabbable` subpath and drop the `unist-util-visit` runtime dependency.

  **Migration:** Import `TabbableEntry` and `TabbablePluginState` from `platejs/tabbable/react`:

  ```ts
  import type {
    TabbableEntry,
    TabbablePluginState,
  } from 'platejs/tabbable/react';
  ```

- [`39fa61e5662eddb51c3df1003ec7e9581bda7c7c`](https://github.com/udecode/plate/commit/39fa61e5662eddb51c3df1003ec7e9581bda7c7c) – Remove unused `jotai`, `jotai-x`, `jotai-optics`, and `optics-ts` dependencies so apps using Jotai no longer install duplicate copies

- [`3c2d53236875b8f418d62e38a29889fe6c4748ee`](https://github.com/udecode/plate/commit/3c2d53236875b8f418d62e38a29889fe6c4748ee) – Remove `platejs/yjs` (`BaseYjsPlugin`, `YjsPlugin`, `KEYS.yjs`) and its Yjs/Hocuspocus dependencies; migrate collaboration setups to `platejs/sync`, `platejs/sync/react`, `platejs/sync/server`, and `platejs/sync/cloudflare`

- [`ffb8e065276f5c4bfd009012c8c3ce18fdcc7209`](https://github.com/udecode/plate/commit/ffb8e065276f5c4bfd009012c8c3ce18fdcc7209) –

  - Move render prop types off root `platejs`: import `RenderElementProps`, `RenderLeafProps`, `RenderTextProps`, `RenderTextHostProps`, and `RenderTextPieceProps` from `platejs/react`, and import `StaticRenderLeafProps`, `RenderStaticNodeWrapper`, `RenderStaticNodeWrapperFunction`, and `RenderStaticNodeWrapperProps` from `platejs/static`.
  - Pass `attributes` into `render.mark.textAttributes` callbacks during static HTML rendering, matching React rendering.

- [`1878a75ac11e21cf214eba95c3e407ae259153c4`](https://github.com/udecode/plate/commit/1878a75ac11e21cf214eba95c3e407ae259153c4) – Allow `Resizable`'s `onResizeEnd` callback to return `false` to discard the local preview width when a resize write is vetoed (for example by `BaseLockPlugin`).

- [`9d50952b886fa1178349c4f3564af4c9150302d2`](https://github.com/udecode/plate/commit/9d50952b886fa1178349c4f3564af4c9150302d2) – Upgrade runtime dependencies (`nanoid` to `^5.1.16`, `fractional-indexing` to `3.4.0`, `parse5` to `^8.1.1`, and `perfect-freehand` to `1.2.3`)

- [`98b836aeea162e015364d94f476787f505762398`](https://github.com/udecode/plate/commit/98b836aeea162e015364d94f476787f505762398) – Adopt capability-subset live sync (`SYNC_PROTOCOL = 5`), default `unknown: 'preserve'` on named schemas, and opaque unknown rendering:

  - Remove the `schema-lens` re-exports, `SyncSchemaBoundary`, `SyncServerOptions.schemaLenses`, `LocalOplogOptions.schemaLenses`, and `SchemaLens` steps from `DocumentMigrationStep`.
  - Add `unknown?: EditorSchemaUnknownPolicy` to `EditorApplicationSchema` (defaulting named schemas with `id` and `version` to `unknown: 'preserve'`) and mark default block content rules `open: true`.
  - Forward `renderUnknownElement` on `EditorRoot` and `EditorContent` and re-export `RenderUnknownElementProps` and `RenderUnknownElementRenderer` from `platejs/react`.
  - Replace `'schema'` with `'protocol'` and `'unservable'` in `SyncStoppedReason` and `RefusedReason`.

- [`08e1dce59d03d9a8d8379be4a49d41876c100107`](https://github.com/udecode/plate/commit/08e1dce59d03d9a8d8379be4a49d41876c100107) –

  - Mirror `projectDocumentChange`, `liftLensChange`, sub-block `text.mask` lens types, and `SyncServerOptions.lens` from `plitejs`

- [`b68c1f4a20d0d70d030b736ccb6389a5aa71e263`](https://github.com/udecode/plate/commit/b68c1f4a20d0d70d030b736ccb6389a5aa71e263) –

  - Remove the re-exported `SelectionValue`, `SpanApi`, `SpanInterface`, and `EditorSelectionTargetOptions` aliases from `platejs` to match `plitejs` (use `EditorSelection` and `LocationApi.isSpan`).
  - Guard `NodeSelection` pointer capture and post-drag `finishFrame` focus restoration against synthetic/released pointers, disconnected editables, and focus drift.

- [`e6c96f04c3a2dc6f8c5ff1450b7da04ed74e6c33`](https://github.com/udecode/plate/commit/e6c96f04c3a2dc6f8c5ff1450b7da04ed74e6c33) –

  - Clear stray collapsed DOM carets while node selection is active in `EditorContent`
  - Place the caret in the trailing text leaf when clicking past trailing inline elements without `DndPlugin`
  - Keep peer-view click collapse bookmarks from overwriting another view's live selection

- [`cbdeeb7b7de22f2a069ed86fcf9b8e2d892ddb71`](https://github.com/udecode/plate/commit/cbdeeb7b7de22f2a069ed86fcf9b8e2d892ddb71) –

  - Fix Shadow DOM table clipboard range matching and enforce editable-scoped DOM selection writes and clears across node selection, tables, and board clipboard bridges.
  - Preserve accurate caret placement when collapsing details blocks on lens and authored-preview views.

- [`64c32576914dc34edf9a3225da8bdc177bb50df8`](https://github.com/udecode/plate/commit/64c32576914dc34edf9a3225da8bdc177bb50df8) –

  - Run a `useEditorSelector` selector again when its editor shows a different review preview, so hooks built on it, such as `useFieldRead`, show what the preview shows.
  - Fix `renderStaticHtml` with a `document` option throwing while the editor shows a review preview.

- [`621f2b6cb9d98b2f1645c7a9facb6dd5741fa65c`](https://github.com/udecode/plate/commit/621f2b6cb9d98b2f1645c7a9facb6dd5741fa65c) – Parse inline CSS declarations in `platejs/html/server` with `!important` priority, case-insensitive property names, comment stripping, shorthand expansion (`font`, `background`, `margin`, `padding`, `list-style`), and `CSSStyleDeclaration.item()`.

- [`0d7134d73ff6deb4e16ad1f4d96318200175e865`](https://github.com/udecode/plate/commit/0d7134d73ff6deb4e16ad1f4d96318200175e865) –

  - Export `did:key` Ed25519 signing, C2PA-shaped `CommitProvenance`, attenuated `CapabilityToken` chains, audience-signed `CapabilityInvocation` proofs, convergent revocations, `SyncGrant.scope`, `createCapabilityAuthorizer`, and `HashChainDigest` audit chain APIs from `platejs/sync/local` and `platejs/sync/server`.

- [`00623dbf43d121e919fe6b805e15120c7dd511ed`](https://github.com/udecode/plate/commit/00623dbf43d121e919fe6b805e15120c7dd511ed) –

  - Re-export `plitejs` spatial pointer presence types, hooks (`useSyncRemotePointerIds`, `useSyncRemotePointer`), and lifted sync-grant delegation constants and `{ prefix, access? }` matchers from `platejs/sync`, `platejs/sync/server`, and `platejs/sync/react`. Note: grants with more than 32 entries or `{ prefix }` entries require upgraded v2 clients, and `SyncPlugin.create({ delegatedActors })` throws `TypeError` on invalid entries.

- [`bdb0124a111ce5753a7c6f60f733a04090dd72ed`](https://github.com/udecode/plate/commit/bdb0124a111ce5753a7c6f60f733a04090dd72ed) – Remove `valueCodecs`, `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect` re-exports and expose opaque `EditorStateField`, `EditorEffectType`, and `EditorUpdateAnnotation` handles

  **Migration:**

  - Replace `valueCodecs` presets with direct inline `persist: { decode, encode, version }` declarations on `defineStateField` and `defineEffect`.
  - Update explicit generic annotations from `EditorStateField<T, TEncoded, TCollab>` to `EditorStateField<T>`, and from `EditorEffectType<T, TEncoded, THistory>` / `EditorEffect<T, TEncoded, THistory>` to `EditorEffectType<T, THistory>` / `EditorEffect<T, THistory>`.
  - Remove `collab` from `defineEffect` options, remove `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect` type imports, and seed initial field values through `defineStateField({ initial })` or `tx.setField(field, value)` instead of `field.serialize(...)` or `field.effect`.

- [`21b64962ba74b83736eaf54a8bc3796c2e4722ef`](https://github.com/udecode/plate/commit/21b64962ba74b83736eaf54a8bc3796c2e4722ef) – Align Plate root exports and `useStateFieldValue` with single-store shared state fields, `'configuration'` commits, and `StateFieldDescriptor` cuts

  - Share default `useStateFieldValue` equality for cloned non-JSON field values (`Date`, `Map`, `Set`, `Uint8Array`) while preserving custom `field.compare`
  - Re-export `LocalStateFieldDescriptor` and `SharedStateFieldDescriptor`, remove `invertEffect`, `mapEffect`, `encodeEditorEffect`, and `decodeEditorEffect` from `platejs`, and retire `field.effect` on `collab: 'shared'` fields

  **Migration:**

  - Replace `commit.dirtyStateKeys.includes('$configuration')` with `commit.changed.hasAny('configuration')`, and add `'configuration'` to `dependsOn` or `commit.changed.hasAny(...)` checks that relied on `'state'` waking on plugin reconfiguration.
  - Replace `editor.read.meta()` with `editor.read.value().meta` or `editor.read.getField(field)`.
  - Update shared fields via `tx.setField(field, value)` instead of `tx.effects.emit(field.effect, ...)`, and serialize collaborative changes with `commit.changes.toJSON()` instead of `encodeEditorEffect` / `decodeEditorEffect`.

- [`5b6b606f3b39af70e27e05f1f21b94cde2127c44`](https://github.com/udecode/plate/commit/5b6b606f3b39af70e27e05f1f21b94cde2127c44) – Isolate static rendering from editing-only plugin behavior and fix static equation round-tripping:

  - Add `decorate.static?: boolean` (default `true`) on plugin definitions and set `static: false` on `BaseFindPlugin`, `BaseLintPlugin`, `YjsPlugin`, and `SyncReactPlugin` so editing overlays never render in `<EditorStatic>` or `renderStaticHtml`.
  - Filter static decoration sources by plugin name when `renderStaticHtml` receives `presentation`.
  - Suppress `editOnly` components, `render.attributes`, `inject.nodeProps`, `leafAttributes`, `textAttributes`, and wrapper slots across all static renders, with or without `presentation`.
  - Support unbound component-object `afterNodeChildren` slots (such as `React.memo`) in `<EditorStatic>`.
  - Preserve `attributes.ref` (composing with `ref` when both exist) and make `path` optional on `EditorElement` from `platejs/static`.
  - Keep surrounding spaces when `parseHtml` collapses whitespace around static zero-width `\uFEFF` placeholders inside `data-editor-string` elements.

- [`3e9f5f0906fa343cd4492ef449b65b5395e97275`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) – Fix `EditorStatic` in a React Server Component, which failed on a development server

- [`984c23e7a11312adb8493c0d1dd487ebadacd90d`](https://github.com/udecode/plate/commit/984c23e7a11312adb8493c0d1dd487ebadacd90d) –

  - Fix `EditorStatic` and `renderStaticHtml` hiding the empty line when the last text of a block ends with a line break, and preserve root `style` attributes such as `white-space: pre-wrap` when parsing static HTML documents.

- [`1a242195333bec426223b99238010bf8832e1a9a`](https://github.com/udecode/plate/commit/1a242195333bec426223b99238010bf8832e1a9a) –

  - Keep incomplete streaming Markdown links inert (`#`) in `incompleteLinks: 'placeholder'` mode (including nested-bracket links and linked badges), hold unclosed streaming images until `)` closes in both `'placeholder'` and `'text'` modes, preserve outer emphasis in `incompleteLinks: 'text'` when labels contain balanced markers, support balanced parentheses inside streaming URLs, suppress partial 1-2 character setext underline heading flashes (including trailing space/tab and blockquotes), and keep incremental GFM table row streaming active across 1-3 leading spaces.
  - Reuse unchanged leading child rows inside growing containers in `EditorStatic` (both plain and decorated) so streaming tables stay O(N) instead of re-rendering every prior row on each tick.

- [`2449c380ea63e67e053fe784d84f12c2a3f7af1e`](https://github.com/udecode/plate/commit/2449c380ea63e67e053fe784d84f12c2a3f7af1e) –

  - Add `platejs/search` mirroring `plitejs/search` (`compileSearchQuery`, `createSearchCursor`, `matchNodes`, `createSearchController`, `createSearchDecorationSource`, `revealSearchMatch`) and delegate `BaseFindPlugin` onto it
  - Re-export workspace streaming search, atomic multi-document replace, and hybrid vector RRF APIs from `platejs/workspace` and `platejs/workspace/query`

- [`3a58168863ad22e242faa305d4f8329828baf84f`](https://github.com/udecode/plate/commit/3a58168863ad22e242faa305d4f8329828baf84f) –

  - Remove unused `LineHeightDefinition` and `TextAlignDefinition` type exports
  - Composite translucent CSS colors (`rgba()`, `hsla()`, `#RGBA`, `#RRGGBBAA`) over white and convert HSL hue angle units (`turn`, `rad`, `grad`) in DOCX export
  - Set `data-editor-format-painter="once" | "sticky"` on mounted editable hosts while `FormatPainterPlugin` is armed and editable

- [`48ac95db97d117f093457f9710d8aad80f4ddac5`](https://github.com/udecode/plate/commit/48ac95db97d117f093457f9710d8aad80f4ddac5) –

  - Avoid inserting an empty trailing paragraph when clicking below the last block in `AuthoredPlugin` suggesting mode (`focusOrAppendTrailingBlock` places the caret at the end of the last block instead of creating an empty suggestion).
  - Extract leading emoji icons from `<aside>🔥 Text</aside>` and `<aside><p>🔥 Text</p></aside>` callout HTML during paste without requiring a `<br>` separator.

- [`ca52412f9df5b99ad82996fb3a0ab7dc5971fdd4`](https://github.com/udecode/plate/commit/ca52412f9df5b99ad82996fb3a0ab7dc5971fdd4) – Paint each suggestion author in one color: `data-editor-authored-color` now holds the palette slot of the author whose change an element paints, and `suggestionColorOf` takes an author id

- [`1afc3a5dbde21360182c72b00015d5036753ffb6`](https://github.com/udecode/plate/commit/1afc3a5dbde21360182c72b00015d5036753ffb6) – Pin the current user's own suggestions to palette slot 0 and map other authors to slots 1 through 6 via `suggestionColorOf(authorId, { userId })`

- [`fec2a7b8d5ae9ce8811e94b424c184322e081685`](https://github.com/udecode/plate/commit/fec2a7b8d5ae9ce8811e94b424c184322e081685) – Support 1x1 table cell subdivision (`table.update.split({ rows, columns })`) in Suggestion mode

  - Enable `table.read.canSplit({ rows, columns })` and `table.update.split({ rows, columns })` while proposing, recording one `'split'` grid suggestion that preserves shown column widths and matches Editing on accept and restores cleanly on reject

- [`0a9ee2d18f087f37fd5d642071ebc683c863f7bb`](https://github.com/udecode/plate/commit/0a9ee2d18f087f37fd5d642071ebc683c863f7bb) –

  - Re-export `clearSyncCache`, `DocumentChangeJson`, `SyncAccess`, `SyncStoppedReason`, `SyncConnectRequest`, `SyncPeerMatch`, and `SyncServer` across `platejs/sync*`
  - Skip persistent `editor-sync-cache-v1` caching for editors using the unconfigured `'local'` default user ID
  - Update `platejs/sync/cloudflare` to expose typed `SyncRoomHost<TServer>.server`, `alarm()`, and `SyncRoomOptions`

- [`49d5e7a04bdde3d777d3c55a77818f3d11185877`](https://github.com/udecode/plate/commit/49d5e7a04bdde3d777d3c55a77818f3d11185877) –

  - Add `platejs/sync/postgres` re-exporting `postgresStorage`, `postgresSyncSchemaSql`, and PostgreSQL adapter types
  - Re-export `SYNC_MAX_ENTRY_META_BYTES`, `SyncDocumentSnapshot`, `SyncGetDocumentOptions`, `SyncJoinRefusal`, `SyncSubmitRefusal`, `SyncReceipt`, and updated server hook/storage types across `platejs/sync` and `platejs/sync/server`
  - Accept `initial?: SyncDocumentSnapshot` on `SyncPlugin` and `SyncReactPlugin` for SSR hydration
  - Add `policyCode`, `grantMeta`, and `expiresAt` support to `createSyncServerAgent` in `platejs/ai`

- [`ef419a0e073513cbe1bc4cb43a96cec9a086d66e`](https://github.com/udecode/plate/commit/ef419a0e073513cbe1bc4cb43a96cec9a086d66e) – Add `createSyncServerAgent` to `platejs/ai` and re-export `SyncServerRunResult` from `platejs/sync/server` for server-side document agents running directly over authoritative sync rooms under suggest-only grants (caching only successful write receipts under `idempotencyKey`), and scope proposed-block reads to dirty clusters for O(page) large-document reads.

- [`abfc9a41572dc4dd5e46ed7014c1c51df12e9dbe`](https://github.com/udecode/plate/commit/abfc9a41572dc4dd5e46ed7014c1c51df12e9dbe) –

  - Run `TabbablePlugin` as an exact-view fallback after plugin shortcuts, open comboboxes, nested editors, and void controls, with Shadow DOM and iframe support.
  - Rename `TabbableEntry.slateNode` to `node` and simplify `insertTabbableEntries` to return `{ domNode, path }` stops.

- [`36056dc89a983328eb9c5a483bb026c9a53d009d`](https://github.com/udecode/plate/commit/36056dc89a983328eb9c5a483bb026c9a53d009d) –

  - Unify table column and row sizing onto flat logical `update.resize`, `api.createResize`, and `TableResizeHandle`, and remove `update.setColumnWidth`, `update.setRowHeight`, `TableColumnWidthOptions`, `TableRowHeightOptions`, `edge: 'left'`, `TableDefinition`, `describeTableSuggestion`, and `describeTableSuggestionGroup` from `platejs/table`.
  - Add `update.select`, `update.moveColumn`, and `read.canMoveColumn` on `BaseTablePlugin` for programmatic canonical cell selection and atomic column reordering.
  - Remove `clampTableSelection` so programmatic selection and pointer drags keep exact cross-edge ranges, resolve explicit table targets directly in `update.remove` for nested tables, negate RTL column resize deltas in `useTableResize`, localize RTL cell arrow navigation, collapse Safari IME composition without cancelling `which === 229`, and land `Shift+Tab` at the end of the previous cell.

- [`9b58160b47d392199912de6a650a4ddc4a7d9297`](https://github.com/udecode/plate/commit/9b58160b47d392199912de6a650a4ddc4a7d9297) –

  - Fix `useTableControls` column width measurement when a table without a `<colgroup>` starts with a full-width merged banner row
  - Fix `useTableControls` column resize and reorder indicator alignment inside padded table wrappers in LTR and RTL

- [`aa25d2e94f6bfd930d9d6f54a19903057bac0d34`](https://github.com/udecode/plate/commit/aa25d2e94f6bfd930d9d6f54a19903057bac0d34) – Filter pending deleted suggestions when exporting `GridCellSelection` slices in `BaseTablePlugin` and decorate block, expanded, and multi-row table selection attributes in `TablePlugin`.

- [`f74b81b31ce7bb6196be67cc3ca4d63e67a9439c`](https://github.com/udecode/plate/commit/f74b81b31ce7bb6196be67cc3ca4d63e67a9439c) – Decorate outer table cell selection edges (`data-table-cell-selection-edges`), full-row selection (`data-table-row-selected`), and selected column handles (`data-table-column-selected`) in `TablePlugin` and `useTableControls`

- [`951e6b1bffba2ddee0d72d2fcd9e4e8b6af6d367`](https://github.com/udecode/plate/commit/951e6b1bffba2ddee0d72d2fcd9e4e8b6af6d367) – Skip default empty source paragraphs and keep the named root when merging table cells, insert body cells before the first body row below a header row, and preserve cell `NodeKey` identity when removing a `rowSpan` anchor row.

- [`038a7bcf7fdf9fbb9ebcd6367017a86fbb168554`](https://github.com/udecode/plate/commit/038a7bcf7fdf9fbb9ebcd6367017a86fbb168554) – Give each tile of a table paste, and each cell of a table fill, its own copy of an element another element references, such as a field. Each copy gets a new id, and each copied reference names the copy in its own tile or cell.

- [`efacbf43e864eace35725522795e62665067b7b7`](https://github.com/udecode/plate/commit/efacbf43e864eace35725522795e62665067b7b7) – Give each column its own width while a suggested column insertion or deletion waits. `api.table.columnWidths` and `read.table.cell` show a struck column at its old width and an inserted one at its new width. `api.table.createResize` throws a `RangeError` for every edge while the table waits as a suggested deletion or holds a pending row, column or format suggestion.

- [`aec1e8e234c557b74a6149279fc50706f84731d3`](https://github.com/udecode/plate/commit/aec1e8e234c557b74a6149279fc50706f84731d3) –

  - Round table pointer resize measurements and deltas to integer pixels in `useTableResize`
  - Preserve non-spec attributes such as `dir` on DOM wrapper elements across reconciler patches
  - Snap table side-padding clicks into the adjacent cell and exit grid or node selection on plain editable padding clicks

- [`cc06ae9a7abb2d61da2d951016cd121a5fcd38e5`](https://github.com/udecode/plate/commit/cc06ae9a7abb2d61da2d951016cd121a5fcd38e5) – Allow whole row, column and table format suggestions in Suggesting mode, preserve displayed column widths when copying across a pending column deletion, and keep merged cells, row moves, container edits around tables, and a second row, column, or format suggestion already visible to the writer refused up front.

- [`16215df652a57ca7acdb16c607eb6bd784f773ef`](https://github.com/udecode/plate/commit/16215df652a57ca7acdb16c607eb6bd784f773ef) –

  - Add headless table symmetry commands (`read.canMoveRow`, `read.header`, `update.moveRow`, `update.toggleHeader`, `update.clearCells`, `update.duplicateRow`, `update.duplicateColumn`, `update.distributeColumns`), rename `TableMoveColumnOptions` to `TableAxisMoveOptions`, export named table option types, preserve custom border color/style in `toggleBorders`, and inherit per-column header flags on `insertRow`.
  - Seed column resize sessions from measured DOM widths on fluid (`defaultTableWidth: null`) tables, copy adjacent widths when inserting columns on resized tables, and complete multi-cell keyboard handling (`Escape`, `Enter`, `ArrowUp`/`ArrowDown`, multi-cell `Tab`, 3-stage `Cmd+A`, and DOM-rect horizontal-X vertical exit).
  - Export UI-neutral `useTableControls` from `platejs/table/react` for table edge hit-testing, touch/keyboard resizing, `NodeKey`-anchored column drag, and single-transaction `+` extend bars.

- [`f3f9e23bc35f56bbf51568318ce96b50dcfecf0b`](https://github.com/udecode/plate/commit/f3f9e23bc35f56bbf51568318ce96b50dcfecf0b) –

  - Re-export monotonic sensitivity lattices, `propagateTaint`, `createSensitivityLens`, WORM legal hold records, v2 DEK `cryptoShred`, `ErasureCertificate`, and `EDiscoveryManifest` verification across `platejs`, `platejs/sync/local`, `platejs/sync/server`, `platejs/calc`, `platejs/interchange`, `platejs/workspace`, `platejs/workspace/query`, and `platejs/workspace/blobs`

- [`b416826badf22bab7f00d69fa073f38ecd210c18`](https://github.com/udecode/plate/commit/b416826badf22bab7f00d69fa073f38ecd210c18) – Consolidate headless testing, hyperscript fixtures, schema arbitraries, and browser inspection into `platejs/test` and remove `platejs/testing` and `platejs/hyperscript`

- [`8a705a8239477af9471864c89700598770d3e0f5`](https://github.com/udecode/plate/commit/8a705a8239477af9471864c89700598770d3e0f5) – Wire `platejs/outline` heading-section folding, view-local hoist-root lenses, and `revealTarget` search auto-unfold through `BaseTocPlugin` (`api.fold`, `unfold`, `toggleFold`, `foldAll`, `unfoldAll`, `isFolded`, `foldRegion`, `foldSnapshot`, `foldController`, `hoist`, `unhoist`, `zoomOut`, `hoistState`, `hoistController`) and `TocPlugin` (`TocHoistLensView`, `TocFoldPlaceholderRenderer`, `useTocFoldSnapshot`, `useTocHoistState`).

- [`e51e83a2eed94f059187ec08608504579e24631d`](https://github.com/udecode/plate/commit/e51e83a2eed94f059187ec08608504579e24631d) –

  - Add `useTocHeadings`, `useTocActiveHeading`, and `navigateToTocHeading` to `platejs/toc/react` for shared outline heading subscriptions, scroll-spy with click-pinning, and reveal-aware heading navigation.
  - Fix `useTocHeadingPage` and `TocPlugin` fold placeholder updates when extending `BaseTocPlugin` via `toReactPlugin` or updating `renderFoldPlaceholder` via `store.set`.
  - Remove internal-only `tocPageFlowIndex`, `TocPageFlowBlockHint`, `TocPageFlowSnapshot`, and `BaseTocPlugin.read.blockKey` exports from `platejs/toc`.

- [`d1d78971fdd27c414c587aa572ee19b05303bf0d`](https://github.com/udecode/plate/commit/d1d78971fdd27c414c587aa572ee19b05303bf0d) – Preserve native browser caret and mobile keyboard activation on touch focus instead of clearing DOM selection during focus

- [`d8bbe23ad3ad89ee84d85bbb58f5b08831f394fa`](https://github.com/udecode/plate/commit/d8bbe23ad3ad89ee84d85bbb58f5b08831f394fa) – Ignore touch pointers in `NodeSelectionDrag` when starting on the editable root so single-finger touch scrolling on empty editor padding does not trigger marquee block selection.

- [`4c5f0366dba280e78d283abc44a11781edf5cf83`](https://github.com/udecode/plate/commit/4c5f0366dba280e78d283abc44a11781edf5cf83) – Append and focus an empty plain paragraph when clicking below the last block with `TrailingBlockPlugin` installed, reusing an existing trailing empty plain paragraph without mutating in read-only mode or after marquee drags.

- [`ee4dfda0b6360520c57684ab0fc42d530cc6a741`](https://github.com/udecode/plate/commit/ee4dfda0b6360520c57684ab0fc42d530cc6a741) – Fix a `BaseIndentPlugin` correction crash on top-level paragraphs when `indentMax: 0` is configured, narrow plugin correction and transform input-rule `tx` types to match their runtime transaction surfaces, and strip nested `txOnly` controls on `state.transaction` portals.

- [`b92cb81964e024ed09f7c2ae52dfaa58674ad26e`](https://github.com/udecode/plate/commit/b92cb81964e024ed09f7c2ae52dfaa58674ad26e) –

  - Preserve the calling view on `ctx.update.*` plugin portals, reject root-transaction fallbacks when a plugin defines no update group, and reflect `R | undefined` refusal return types.
  - Exclude `txOnly` methods and `txOnly` update groups from plugin `shortcuts` at both compile time and runtime.

- [`c8765f71878a869334c4930927eac5afcbc98e46`](https://github.com/udecode/plate/commit/c8765f71878a869334c4930927eac5afcbc98e46) – Forward `unknownRecords` in `createEditor` options and re-export Plite unknown-record policy types so minimal diff and read-only snapshot editors can project undeclared non-`authored-*` record sets cleanly.

- [`ac8c7cb1fc8674ba5a1930eed982829cfacb2d5f`](https://github.com/udecode/plate/commit/ac8c7cb1fc8674ba5a1930eed982829cfacb2d5f) –

  - Add typed `editor.update.result(policy?, fn)` overloads on Plate editors with full plugin transaction inference.
  - Export `isAuthoredRefusal` from `platejs/authored`, `isLockRefusal` and `LockRefusal` from `platejs/lock`, and `EditorJsonObject` from `platejs`.

- [`164c49dfca9806b455180aed6ade211ddfa4bd5a`](https://github.com/udecode/plate/commit/164c49dfca9806b455180aed6ade211ddfa4bd5a) – Key `UploadRules` by `UploadKind` with standard HTML `accept` patterns, replace `client` + `getUrl` with a single SDK-neutral `upload` handler, add key-local `update.retry(key)` and `api.accept(kind)`, and fix post-completion caption undo and secondary-root pasted picture uploads.

  **Migration:**

  - Key `rules` by `'audio' | 'file' | 'image' | 'video'` with optional `accept?: readonly string[]`, `maxBytes`, and `maxFiles` (removing `UPLOAD_FILE_TYPES`, `UploadFileType`, `UploadRule.kind`, `UploadRule.minFiles`, `too-few-files`, and `allowedTypes`).
  - Replace `client` and `getUrl` with `upload: (file, { onProgress, signal }) => Promise<string>` (removing `UploadClient`, `missing-client`, `missing-url-resolver`, `resolver-error`, `UploadFailure.result`, and `files-sdk` from `platejs` optional peer dependencies). `invalid-url` and `completion-error` now carry `url`, and `missing-upload` replaces `missing-client`.

- [`9b218c9cb6c60809c4f6de75f51b4c6e2df3f682`](https://github.com/udecode/plate/commit/9b218c9cb6c60809c4f6de75f51b4c6e2df3f682) –

  - Add `admit` and `fill` to the upload plugin's update API. A plugin with its own insert, such as one that wraps each file's placeholder in a container, checks a batch with `admit`, inserts the placeholders it returns and gives each file its placeholder with `fill`.

- [`8639d6e1c854b1f01ef19f9b78117bb8eebc4245`](https://github.com/udecode/plate/commit/8639d6e1c854b1f01ef19f9b78117bb8eebc4245) – Remove duplicate `editor.plugin(UploadPlugin).api.accept(kind)` in favor of `editor.plugin(UploadPlugin).store.get('accept', kind)` (and `usePluginStore(UploadPlugin, 'accept', kind)` in React). Reject pending-deleted drafts in `admit().fill()` and `submit({ slot })`, and fix the `.odt` fallback MIME mapping to `application/vnd.oasis.opendocument.text`.

- [`0db21cf93a87eb3fc1ed40d4c2723cefd4f9f669`](https://github.com/udecode/plate/commit/0db21cf93a87eb3fc1ed40d4c2723cefd4f9f669) –

  - Report an unsupported file type first when a file of another kind is picked for an upload placeholder, before the size and configuration checks.
  - Fix an upload placeholder's submit sending its file twice, losing it or sending an older file when its transaction spec replays, another commit or a Cancel comes first, or a newer submit overtakes it.

- [`67a170bed8befd74bdd14a4a3df73a7460e23116`](https://github.com/udecode/plate/commit/67a170bed8befd74bdd14a4a3df73a7460e23116) – Export `UploadPlugin` and upload helpers from `platejs/upload` instead of root `platejs`, and resolve Bun runtime imports on `#dnd-platform` and `#html-platform` to server platform modules.

- [`87d20bd7ecd3715e49bc10fa3be9f0b4abfabe26`](https://github.com/udecode/plate/commit/87d20bd7ecd3715e49bc10fa3be9f0b4abfabe26) – Change `useAuthoredGroups` in `platejs/authored/react` to accept an optional `AuthoredGroupQuery` (`{ at?, authorId? }`) matching `AuthoredPlugin.read.groups`, and re-export `AuthoredGroupQuery` from `platejs/authored/react`.

  **Migration:** Replace positional `useAuthoredGroups(blockKey)` calls with `useAuthoredGroups({ at: blockKey })`, or call `useAuthoredGroups()` to read all pending groups in document order.

- [`170132f8b1a80e2284d33d06b1388432cfaa3a8c`](https://github.com/udecode/plate/commit/170132f8b1a80e2284d33d06b1388432cfaa3a8c) – Enforce zero-argument runtime guards on `useEditor()` and `useOptionalEditor()`, tighten `useCreateEditor()` typing, and rebind `useStateFieldValue` and `useSetStateField` to Plate's `useEditor()`.

  - `useEditor()` and `useOptionalEditor()` in `platejs/react` now throw when passed any argument (including `undefined`), matching `plitejs/react`.
  - Zero-argument `useCreateEditor()` now returns a non-null default editor and refuses caller-supplied generics without an options object.
  - `useStateFieldValue` and `useSetStateField` now resolve through Plate's `useEditor()`, so components under a passive `EditorProvider` read and update the provider's editor. Plate's `UseStateFieldValueOptions` omits `deferred` to match `useEditorState` and `useEditorSelector`.
  - Inside `<EditorContent readOnly>`, Plate's per-node render `readOnly` now reports `true`.

- [`22269ffe1f7ec947d018ca4cd5e6f49cb655d248`](https://github.com/udecode/plate/commit/22269ffe1f7ec947d018ca4cd5e6f49cb655d248) –

  - Keep `usePath` equality callback stable across parent re-renders when using inline selectors

- [`d5f3a595540cb5ecc7b4558f25d7ce9042e4e666`](https://github.com/udecode/plate/commit/d5f3a595540cb5ecc7b4558f25d7ce9042e4e666) –

  - Contract saved comment ranges inward across degraded or removed unsafe media in `migrateV54` instead of expanding over synthesized alt text or file names.
  - Preserve `NodeSelection` paths across `migrateV54` input-literal expansions, unsafe URL cleanup, and code-block flattening, and compute `mappedSelection` lazily when a migration step supplies its own `mapSelection`.

- [`adea77a5789b7b61d165fcdcad3895b9506fa1e6`](https://github.com/udecode/plate/commit/adea77a5789b7b61d165fcdcad3895b9506fa1e6) – Expose collaborative viewport, spotlight, follow, and soft reservation sync APIs and React hooks (`platejs/sync`, `platejs/sync/server`, `platejs/sync/react`), deterministic `MutationBudget` guards on `platejs`, and opt-in `budget` and `respectReservations` controls on `createSyncServerAgent` (`platejs/ai`)

- [`1cf5f560c4719b650b1a1ee62e568998876700b6`](https://github.com/udecode/plate/commit/1cf5f560c4719b650b1a1ee62e568998876700b6) – Remove `DOMGeometryRect` from `platejs/dom` and export `ViewportRect` for `editor.api.dom.visibleRect`.

  **Migration:** Replace `DOMGeometryRect` imports from `platejs/dom` with `ViewportRect`.

- [`1d26bc6438e09e073c1789cf22a995d4f151a75b`](https://github.com/udecode/plate/commit/1d26bc6438e09e073c1789cf22a995d4f151a75b) – Remove the `plitejs` runtime dependency and ship the unified engine directly from `platejs`.

- [`4081ba8baae622b170ea68fb3666a43753947942`](https://github.com/udecode/plate/commit/4081ba8baae622b170ea68fb3666a43753947942) –

  - Fix Markdown copied from VS Code pasting as a Markdown code block; it now pastes as headings, lists and marks
  - Paste code copied from VS Code as a code block at the caret, replacing an empty block, instead of after the current block
  - Paste text copied from a plain-text file in VS Code as plain text instead of a code block

- [`23146917f226a8228d8d2bb8e644d1ef434c0615`](https://github.com/udecode/plate/commit/23146917f226a8228d8d2bb8e644d1ef434c0615) – Add `platejs/worker` subpath mirroring `plitejs/worker` for worker-hosted editors and headless remote delta transport.

- [`f844761bae96a0510232e9ee3affc435371b6844`](https://github.com/udecode/plate/commit/f844761bae96a0510232e9ee3affc435371b6844) – Add Workspace AI HTTP/NDJSON client, attachment serializer, error normalization, and preference storage helpers to `platejs/agent/runs`.

- [`ed747f30fbb04ecbc7935b6e4f8fa689f56f371d`](https://github.com/udecode/plate/commit/ed747f30fbb04ecbc7935b6e4f8fa689f56f371d) – Add `platejs/workspace/blobs` with `createBlobUploadHandler`, accept canonical `blob:<sha256>` URIs natively in `platejs/media` and `platejs/upload`, and add optional `blobs` offload and read support to `importDocx` and `exportDocx`.

- [`1b779eca49e735ad8624b9f83b52180557d7b1be`](https://github.com/udecode/plate/commit/1b779eca49e735ad8624b9f83b52180557d7b1be) – Add neutral workspace document session and mutation primitives (`createKeyedWriteQueue`, `createDocumentTitleBurstController`, `runDocumentReplay`, `classifyDocumentReplayError`, `findCachedDocumentSummary`, `moveDocumentInLists`, `computeDocumentSyncState`, `createLocalDocumentSaver`, `attachSyncedEditorHistory`, `createDocumentHistoryEffectHandler`, `registerDocumentHistoryEffects`, `attachDocumentRoomCatchUp`, `hasUnsavedDocumentChanges`) in `platejs/workspace` and React hooks/bridges (`useDocumentTitleBurst`, `useWorkspaceLocalSave`, `useWorkspaceSyncSession`, `WorkspaceHistoryBridge`) in `platejs/workspace/react`.

- [`52dfcb0129e0c71046c0bb0d1fdf9069f481f143`](https://github.com/udecode/plate/commit/52dfcb0129e0c71046c0bb0d1fdf9069f481f143) – Re-export reactive workspace IVM queries (`WorkspaceQueryStore.watch`, `queryHierarchy`, `evaluateRecordFilter`, FTS5 `fields`/`orderBy`/`offset`, `countDistinct`) from `platejs/workspace/query` and `useWorkspaceQuery` from `platejs/workspace/react`.

- [`7a35ec930a25237900643280ab0869ecf2e16787`](https://github.com/udecode/plate/commit/7a35ec930a25237900643280ab0869ecf2e16787) – Add local workspace store queue, 3-way unpersisted state merge, and bounded import sanitizer helpers to `platejs/workspace`

- [`a89a52f90c3fe73a4de0b06faf47d7eb4fda0bd3`](https://github.com/udecode/plate/commit/a89a52f90c3fe73a4de0b06faf47d7eb4fda0bd3) – Mirror `plitejs/workspace/query` hardening and API removal in `platejs/workspace/query`:

  - Remove re-exports for Worker RPC (`createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`), multi-tab query proxies (`mountMultiTabQueryStore`, `coordinatedWorkspaceQueryStore`), `fuseReciprocalRank`, `hybridSearchDocs`, `VectorIndexAdapter`, `storeBlocks`, and `LiveQuerySpec` `pivot` / `schedule` / `groupedTopK` / `interval` stages
  - Require atomic `SqliteQueryDriver.batch` and expose v4 sensitivity confinement, `aggregateRecords` `orderBy[].nulls`, and `LiveQueryAggregateSpec.maxGroups`

- [`915bf92c806f50f008796d3fde8e82ebc4abb048`](https://github.com/udecode/plate/commit/915bf92c806f50f008796d3fde8e82ebc4abb048) –

  - Add `platejs/workspace/query` re-exporting the disposable SQLite `WorkspaceQueryStore`, SQL filter compilers, FTS5 query compiler, and Web Worker RPC helpers (`createWorkspaceQueryStore`, `createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`, `compileShapeFilterToSql`, `compileRecordFilterToSql`, `compileFts5Query`, `extractDocumentBodyText`, `WorkspaceQueryError`).
  - Re-export `WorkspaceDelta`, `WorkspaceDocDelta`, `WorkspaceRecordDelta`, and `WorkspaceRemoveReason` from `platejs/workspace`.

- [`69e44a52e2dc13d73f00e52bfaf1d532421c66f3`](https://github.com/udecode/plate/commit/69e44a52e2dc13d73f00e52bfaf1d532421c66f3) – Mirror the `plitejs/workspace` domain subpath split and runtime detachment across `platejs/workspace/*` and `platejs/sync/server`.

  - Add `platejs/workspace/{context,diagnostics,fs,history,local,multibuffer,search,skeleton,transclusion}` identity mirrors and move federated external-mount re-exports to `platejs/sync/server`, keeping `createWorkspace`, `createPlateDocProjection`, `extractPlateDocProjection`, core graph/index/shape/transport primitives, and CloudSafe frontmatter evaluators on `platejs/workspace`.
  - Follow the `plitejs/workspace` standalone factory and teardown contract: `createWorkspaceBranch(workspace)`, `openDocumentSkeleton(workspace, idOrUrl, options?)`, `attachWorkspaceCoordinator(workspace, coordinator, options?)`, positional `openWorkspaceFilesystemBridge(workspace, options)`, and `destroy()` on `MultiBuffer`, `WorkspaceTransclusionController`, and `WorkspaceDiagnosticsConnection`.

- [`3263784e029063fd39f7d15e49599de290ebc638`](https://github.com/udecode/plate/commit/3263784e029063fd39f7d15e49599de290ebc638) –

  - Re-export Plite writable bidirectional lens APIs (`defineLens`, `defineRecordLens`, `composeLenses`, `EditorLensError`) and support `<EditorRoot lens>` and lens-confined `createEditorAgent` views

- [`4e2c7f5cd3148017ce3c32d977cb94f84e55f43b`](https://github.com/udecode/plate/commit/4e2c7f5cd3148017ce3c32d977cb94f84e55f43b) –

  - Add fingerprint-neutral `slice: { plainText?: boolean }` on block text element schemas, flattening semantic pastes at the top of `planPaste` (dropping `slice.roots`) and skipping rich clipboard formats only when `text/plain` differs from `text/html`.
  - Make external drops atomic on refused, no-op, and non-writable targets, and fix `eventCarriesBlockFragment` to unwrap shared open block ancestors before checking for block payloads.
  - Replace `BaseCodeBlockPlugin`'s three paste-flattening hooks with `slice: { plainText: true }` and guard `InputRulesPlugin` `insertData` rules against exact Plite clipboard slices.

- [`d2b78c68c1b0e10e7f3e54b22fdf73a7eddb262c`](https://github.com/udecode/plate/commit/d2b78c68c1b0e10e7f3e54b22fdf73a7eddb262c) – Scope focus-change DOM spec refreshes to placeholder-eligible blocks and preserve runtime table selection attributes during in-place DOM patching

- [`9482f794155d573a562353eda9fe7d367b66dbe5`](https://github.com/udecode/plate/commit/9482f794155d573a562353eda9fe7d367b66dbe5) – Export headless `PromptEditorPlugin` (`PROMPT_EDITOR_RECEIVE_TAG`, `PromptEditorPluginState`, `PromptEditorDefinition`) from `platejs/prompt-editor` with plain/Markdown paste normalization, unknown mention chip stripping, active-trigger Copilot suppression, IME-safe plain Enter submission, and controlled value sync.

- [`92170b18d11b374c541492788ef6d0f9e97aca45`](https://github.com/udecode/plate/commit/92170b18d11b374c541492788ef6d0f9e97aca45) –

  - Add `platejs/markdown/live` zero-remark subpath with `commands: false`, void-chip span isolation, bounded inline scanning, and incremental `isLiveMarkdownCodeContext`
  - Unify `<mention>` and `<cite>` wire codecs in `platejs/agent/prompt` with explicit `kind` support, XML entity unescaping, `escapeSlotPlainText` tag-breakout protection, and server-safe `parsePromptTurnMetadata` and `formatPromptTitle`
  - Fix `reducePromptQueue` idle `promote-next`, `inFlightSteer` overwrite guard, recovery item-cap retention, `stopReachedRun` pause on `run-ended`, and `update-item` skill/slot preservation, and add optional `maxChars` to `classifyPromptPaste`
  - Extend `PromptEditorPlugin` with headless cite/mention/text commands, `splitPromptMessageAtPoint`, slot decorations, and `Tab` slot-jump; fix `ReplaceSlice` cite preservation; remove unused `prompt_chip`; and extend `PromptEditorPolicyPort` for `CopilotPlugin`
  - Export `getActiveCombobox` and `openComboboxTrigger` from `platejs/react` to inspect and trigger inline comboboxes without DOM queries or synthetic `beforeinput` events

- [`3d067eefa159e9564c1a2261169eb24574e29eb5`](https://github.com/udecode/plate/commit/3d067eefa159e9564c1a2261169eb24574e29eb5) –

  - Remove `platejs` root runtime `dependencies` (inline WebCrypto `nanoid`; move `fractional-indexing`, `parse5`, `perfect-freehand`, and `unified` to optional `peerDependencies`)
  - Split local oplog, Eg-walker, and mesh helpers out of `platejs/sync` into `platejs/sync/local`, and move E2EE runtime helpers to `platejs/e2ee-vault`
  - Decouple `platejs/ai` from `perfect-freehand` via `INK_AGENT_PORT`, harden base64url/UTF-8 E2EE validation, and expose headless `decide`, `disconnect`, `recover`, and `restart` on `SyncPlugin`

- [`3b73e7a2373aa8f3b82be4b2feaad11618b115bb`](https://github.com/udecode/plate/commit/3b73e7a2373aa8f3b82be4b2feaad11618b115bb) –

  - Curate `platejs` exports into 48 stable subpaths and 38 `platejs/labs/*` subpaths while keeping `platejs/database`, `platejs/lock`, and `platejs/diff` stable
  - Fold 18 thin feature subpaths into `platejs`, `platejs/react`, `platejs/markdown`, and `platejs/authored`
  - Update `platejs` package metadata and README for the curated v54 entrypoints

- [`2678cdbe6ad375d21490dc479709aa7f90eb6996`](https://github.com/udecode/plate/commit/2678cdbe6ad375d21490dc479709aa7f90eb6996) – Fix `useEditorSelector` snapshot caching when a selector lazily initializes `editor.state` during its first read

- [`c15753c407a51eccb85b8ecdec365d1318eea78e`](https://github.com/udecode/plate/commit/c15753c407a51eccb85b8ecdec365d1318eea78e) – Fix direct-sliced table cell typing dropping alternating keystrokes and replace word-substitution preview translations with full-string presets and a custom-text notice

- [`9a79b567f7fdc5ba4a32bd5a10deb4333e386ff0`](https://github.com/udecode/plate/commit/9a79b567f7fdc5ba4a32bd5a10deb4333e386ff0) – Prefer record display fields (`title`, `name`, `task`, `item`) before `file.name` in `resolveRowLabel` so timeline, calendar, and gallery projections show record titles instead of raw file slugs.

- [`d6ba8a642f908262a4b9fc1c154c31822ec33144`](https://github.com/udecode/plate/commit/d6ba8a642f908262a4b9fc1c154c31822ec33144) – Extend `EditorVisibilityFilter` in `platejs/ai` with `{ forDocument }` for once-per-revision document-scoped visibility predicates and export `EditorVisibilityPredicate`.

- [`82df938c02e89efcd6f16c71d1053ab15762674e`](https://github.com/udecode/plate/commit/82df938c02e89efcd6f16c71d1053ab15762674e) – Remove `allBlocks` from `platejs` and `platejs/core`

  **Migration:** Read only the range you need with `firstBlock`, `lastBlock`, `blocksIn(editor, range)`, or `visitBlocks(editor, range, fn)`. For an explicit whole-root read, pass `span(0, editor.doc.size(root), root)`.

- [`713c83eec21a4b6015e7820fe10dc05ab28f3e3c`](https://github.com/udecode/plate/commit/713c83eec21a4b6015e7820fe10dc05ab28f3e3c) – Remove the move of comments out of documents that earlier v54 betas saved: `LegacyCommentsPlugin`, `legacyComments`, `extractLegacyCommentMarks`, `stripLegacyCommentMarks` and the type `LegacyComments` from `platejs/migrations`, and `cutOverRoom` and the types `Retired` and `RoomCutover` from `platejs/sync/server`. `migrateV54` and `extractLegacyCommentRanges` still upgrade v53 documents.

  **Migration:** If a sync room still holds comments in its document, run `cutOverRoom` on `platejs@54.0.0-beta.214` before you update.

- [`8fa2c96046c367612d6a3ec8860caeeb74fd9ec1`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) – Remove exports and options that duplicate another one or that nothing uses:

  - **`platejs`:** `ColumnElement` (use `ColumnItemElement`), `tocExpandAll`, `tocGetHeadings`, and the `PLUGINS` keys `hr`, `img` and `tableHeader`. Column commands take `columns` instead of `count`, and `listUpsert` takes `type` instead of `listType`. `FootnotePlugin` takes its numbering only in `initialState`.
  - **`platejs/authored`:** `rewriteContent`. Import it from `platejs`.
  - **`platejs/diff`:** `ConflictHunkResolution`. Use `MergeResolution`.
  - **`platejs/field`:** `fieldUpdate`. Use `fieldSet`.
  - **`platejs/migrations`:** the type `MigrateV54Options`.
  - **`platejs/react`:** `StoreEqOption`, `isPluginHandleLike`, the object form of `slotView`, and the element props `contentRoots` and `childRoot`. Use `childRoots`.
  - **`platejs/sync/e2ee`:** the `previousEpoch` option of `rotateKeyEpoch`. Use `previousEpochs`.
  - **`platejs/table`:** the node type names that `createEmptyCell`, `createEmptyRow` and `createTableNode` take.
  - **`platejs/labs/emailpress`:** the `stripLegacyReviewMarks` option.
  - **`platejs/labs/explainer`:** `normalizeLiveBlockSpec` and `LIVE_BLOCK_SPEC_SCHEMA_VERSION`.
  - **`platejs/labs/reference`:** the field `name` of `ReferencePlugin`, which was `'reference'`. Use `key`.
  - **`platejs/labs/template`:** the node type option `tableHeaderCell`.
  - **`platejs/labs/workspace`:** the `spec` field of a shape request and the messages `shape-data` and `shape-control`. Send `shape`, and the server answers with `shape-delta` or `shape-reset`.
  - **DOM:** the attribute `data-editor-foreign-surface`. Use `data-foreign-surface`.

  **Migration:** Pass footnote numbering in `initialState`, and pass `slotView` its place and component:

  ```tsx
  const plugins = [
    FootnotePlugin.configure({ initialState: { numbering: 'document' } }),
    slotView('afterEditable', FootnoteCombobox),
  ];
  ```

- [`8fa2c96046c367612d6a3ec8860caeeb74fd9ec1`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) – Remove the v53 document names that plugins, codecs and server features read beside the v54 names:

  - **Node types:** `p`, `h1` to `h6`, `hr`, `img`, `code_block`, `column_group`, `table_row`, `table_cell`, `tr`, `td`, `th`, `tableHeader`, `tableHeaderCell`, `inline_equation`, `media_embed`, `footnote` and `footnote_definition`. Use `paragraph`, `heading` with `level`, `horizontalRule`, `image`, `codeBlock`, `columnGroup`, `tableRow`, `tableCell`, `inlineEquation`, `mediaEmbed`, `footnoteReference` and `footnoteDefinition`. A header cell is a `tableCell` with `header: true`.
  - **Table:** `colSizes`, row `size` and cell `background`. Use `columnWidths`, `height` and `backgroundColor`.
  - **List:** `listStyleType`, the types `todo`, `decimal` and `disc`, and the node type `list`. Use `listType` (`bulleted`, `numbered` or `task`) and `listStyle`.
  - **Script:** the marks `subscript` and `superscript`. Use `script: 'sub' | 'sup'`. The shortcut names in `ScriptPlugin` are now `sub` and `sup`.
  - **Equation and footnote:** `texExpression` and `footnoteId`. Use `latex` and `ref`.
  - **Playbook:** clauses made of adjacent blocks with the same `clauseId`. Use a `clause` container.
  - **Live blocks:** the upgrade of a spec with `schemaVersion` below 2.

  **Migration:** Run `migrateV54` on each stored document that still has one of these document names. It renames all node types and properties above, moves `footnoteId` to `ref`, and turns a `list` block into flat paragraphs. It throws when an old and a new name hold different values, and when a `list` block has text beside its blocks.

  `migrateV54` does not change clauses or live blocks. Put the blocks of one clause in a `clause` container. An old live block still renders, in the layout that it was saved with.

- [`6af67230f7eb41ead2f079dff95d2c00600b7f9f`](https://github.com/udecode/plate/commit/6af67230f7eb41ead2f079dff95d2c00600b7f9f) – Restore idempotent SQLite `is_chunked` and `part_idx -> part` column migrations in Cloudflare blind-relay storage

- [`94800ffa230c46c2a84ed0c29884f8efa49ad27f`](https://github.com/udecode/plate/commit/94800ffa230c46c2a84ed0c29884f8efa49ad27f) – Restore automatic per-block `dir` resolution from each text block's first strong character in live and SSR editor rendering while preserving document direction on empty and neutral blocks.

- [`5c54d47dd7bf524d18b5d81a84e1584eb1eebacf`](https://github.com/udecode/plate/commit/5c54d47dd7bf524d18b5d81a84e1584eb1eebacf) –

  - Keep Tab focus on the editor when switching back to a view with a saved caret inside an external text field.
  - Fix false missing-child errors when typing replaces a placeholder with editable text.
  - Preserve selections, comments and pending suggestions when editing across multiple views and nested documents.
  - Keep table spans, list indentation and formatting when pasting rich text.
  - Prevent changes outside a collaborator's assigned document view and stop sending updates after access expires.
  - Check HTML tags, attributes, links and styles before rendering static content.

- [`73dd690c909ffde0ba8ad7b6a757194f952999e3`](https://github.com/udecode/plate/commit/73dd690c909ffde0ba8ad7b6a757194f952999e3) – Fix `schema.createDefaultChild` and empty-parent repair so emptying a text block or inline container (such as accepting deletions that empty a paragraph holding a link) leaves an empty text leaf instead of inserting a nested empty paragraph.

- [`89ba75e3f28265058daaac130b4969ef34598ff7`](https://github.com/udecode/plate/commit/89ba75e3f28265058daaac130b4969ef34598ff7) – Fix Unicode case-folding offsets and matching in `platejs/search` (`findTextMatches`) and `platejs/workspace/query` (`splitSearchHighlights`, `buildSearchSnippet`) for Turkish `İ`, Greek final sigma, and astral cased pairs

- [`c22abce857903305b47cb22a1ecb4f946ef917c8`](https://github.com/udecode/plate/commit/c22abce857903305b47cb22a1ecb4f946ef917c8) – Replace the contents of a node-selected container element when its parent disallows the inserted slice instead of deleting the container.

- [`3c2c801ea89fbb69066cb47223dacdeeb7b9f412`](https://github.com/udecode/plate/commit/3c2c801ea89fbb69066cb47223dacdeeb7b9f412) –

  - Type `slotFacet` as `SlotComponent`, so an object literal in place of a component is a compile error **Migration:** Replace `provide(slotFacet, { component, name, pluginKey })` with `slotView` from `platejs/react`:
    ```tsx
    slotView('afterEditable', MentionCombobox);
    ```
  - Render Copilot ghost text in an overlay at the caret, outside the editable and hidden in print
  - Render only a page's own footnotes in `PagedFootnotesBand`, keep a selection and its edits in one footnote, and return `Escape` to the citation of that footnote
  - Draw table rows directly in the `<tbody>` that a table component puts its `children` in

- [`3f05138a8e900a7ba4bca8523be376293d02b783`](https://github.com/udecode/plate/commit/3f05138a8e900a7ba4bca8523be376293d02b783) –

  - Replace `createEditorAgent` with `createEditorAI` and require an explicit `lens` option (`'allow-all'` or a visibility lens) on `createEditorAI`, `useEditorAI`, `AIPlugin`, and `CopilotPlugin`
  - Replace `AIPlugin` imperative actions with 7 verbs (`aiOpen`, `aiClose`, `aiStart`, `aiSet`, `aiFinish`, `aiAccept`, `aiReject`) and remove the `MarkdownPlugin` peer requirement from `CopilotPlugin`
  - Add `authoredPropose({ on })` proposal scoping and return a `'changed'` refusal from `authoredAccept` when intervening edits alter a suggestion's target text
  - Rehome non-editor agent engines from `platejs/ai/*` and `platejs/labs/ai/*` into 9 `platejs/agent/*` subpaths (`artifacts`, `canvas`, `memory`, `policy`, `prompt`, `react`, `research`, `runs`, `starter`)
  - Require `activeEditor` on `useWorkspaceAiSession` and remove `createSyncServerAgent` and `platejs/ai/blocks`
  - Preserve text of unsupported block types during Markdown import instead of dropping them

  **Migration:** Replace server-side `createSyncServerAgent` calls with an ephemeral `createEditor` + `SyncPlugin` peer over `loopbackTransport` using `createEditorAI`:

  ```ts
  import { createEditor } from 'platejs';
  import { createEditorAI } from 'platejs/ai';
  import { AuthoredPlugin } from 'platejs/authored';
  import { loopbackTransport, SyncPlugin } from 'platejs/sync';

  const peer = createEditor({
    plugins: [
      AuthoredPlugin,
      SyncPlugin.configure({
        room,
        transport: loopbackTransport(server, { token: 'ai-agent' }),
      }),
    ],
    userId: 'ai-agent',
  });
  const ai = createEditorAI(peer, {
    access: 'suggest',
    authorId: 'ai-agent',
    lens: 'allow-all',
  });
  ```

- [`e4be048d168b984a06085add59cf5977330f65a4`](https://github.com/udecode/plate/commit/e4be048d168b984a06085add59cf5977330f65a4) – Replace the global `decorationFacet` callback contract with block-local `decoration(...)` lanes (`block`, `container`, `ranges`, `nodes`, `folds`, `selections`, `overlays`, `observe`), `RangeLayer`, `DOMPart`, `HighlightPart`, `cutRange`, `textsIn`, `reviewing`, `mounted.drawOver`, and `platejs/dom` annotation helpers (`hitTest`, `annotationsAt`, `observeAnnotationHover`, `listAnnotations`, `nextAnnotation`, `announceAnnotations`, `setReviewAccessibilityMode`, `isReviewAccessibilityMode`) backed by native `CSS.highlights` and a dense canvas underlay.

  Paint comments, find matches, lint findings, and diagnostics through native `CSS.highlights` without splitting live DOM text nodes, add `commentsSetHovered` / `commentsHoveredIds` / `commentsSubscribeHovered` / `useHoveredCommentIds`, and harden multi-root, inline-void (`\uFFFC`), stale-fix, write-guard, and per-block async settlement semantics in `platejs/labs/lint` and `FindPlugin`.

  Remove `CodeHighlightPlugin` and `CodeHighlightOptions` from `platejs/react`. `CodeHighlightPlugin` from `platejs` now keeps the last 512 highlighted code chunks and colors code with inline elements at the correct offsets.

  **Migration:** Change the `CodeHighlightPlugin` import path:

  ```tsx
  import { CodeHighlightPlugin } from 'platejs';
  ```

- [`c88da1b521cf15cdb839f3334a3e2ea74bff6681`](https://github.com/udecode/plate/commit/c88da1b521cf15cdb839f3334a3e2ea74bff6681) – Eliminate O(N) record-bucket scans, table-export walks, and repeated value reads on large documents

- [`d18e720a1dfe10733408cafb368e89f04433e320`](https://github.com/udecode/plate/commit/d18e720a1dfe10733408cafb368e89f04433e320) – Reduce the size of `HtmlPlugin`. Preserve formatting and word spacing when pasting HTML, and use `WordPastePlugin` for Word, Excel, Google Docs, Sheets and Notion clipboard data.

- [`2d3b990d44062044fef290173326e24fad7e2bc2`](https://github.com/udecode/plate/commit/2d3b990d44062044fef290173326e24fad7e2bc2) –

  - Add `serializeJson` to `platejs/serialize`. It returns the same text as `JSON.stringify(valueOf(editor))` and keeps the text of unchanged parts of the document, so an autosave after a small edit costs less. Pass `'children'` for the children only:

    ```ts
    import { serializeJson } from 'platejs/serialize';

    const body = serializeJson(editor);
    ```

  - Speed up marks over many blocks, undo and redo of them, edits of columns in large, merged and uneven tables, and `valueOf` after an edit in a long document.
  - Draw every column of a table with stored widths in the default renderer, also when the first row is short, a cell has a lowercase `colspan`, or `columnWidths` has missing or invalid entries. Such a table now scrolls sideways when it is wider than its container.
  - Give each table row a stacking context, so a large table takes less time to paint. A row that you make sticky yourself needs a `z-index`, and a popup inside a cell shows over the rows below it while its row has the pointer or the focus. Put other popups in a portal.
  - Fix the sticky header of registry tables, which scrolled away with the rows.
  - Fix `tableDuplicateRow`, `tableMoveColumn` and `tableRemoveRow` in a table that has another table in its last cell.
  - Fix `tableRemoveRow` losing a merged cell that reaches below the removed row.
  - Fix pasting cells into a table with a span that reaches past its edge.
  - Fix `tableResize` with `rowIndex`, which did nothing.
  - Fix `tableSplit` leaving holes when it divides a merged cell, and refuse it with `'locked'` in a locked row.
  - Return `false` from `tableMoveRow` and `tableMoveColumn` when a merged cell holds the row or column in place, and from `tableCanSortColumn` for a column that does not exist.
  - Remove `cellNode`, `cellPhysCols`, `cellRectOf`, `expandCellPair`, `forEachCellInRect`, `ordinalAtPhysical`, `rowStartOrds` and the static `compute` from `TableMap`. **Migration:** Use `TableMap.get` in place of `TableMap.compute`, and read cells from the grid:
    ```ts
    const grid = openTableGrid(editor, tableKey);
    const cell = grid?.cell(row, column);
    ```

- [`218d4035df900fa1df743ebff18e46b86ea65a6d`](https://github.com/udecode/plate/commit/218d4035df900fa1df743ebff18e46b86ea65a6d) – Fix virtualized paged editing past page 1, zoom measurement drift, scroll anchoring, and mounted-to-virtualized margin parity. Improve long-document pagination speed with uniform line-grid probing, DOM-free split caches, and synchronous exclusion re-projection on slot mount. Fix split table row inflation, multi-paragraph cell splits, footnote-overlap checks in tables and multi-column layouts, section header/footer inheritance, and DOCX list import after consecutive page breaks.

- [`39d45b259f20c6f24f2c8107329f9673bd9944d2`](https://github.com/udecode/plate/commit/39d45b259f20c6f24f2c8107329f9673bd9944d2) – Expose contribution facet hooks for authored review guards, active comment overlays, table cell selection, and plugin slash actions so copied editor hosts avoid eager cross-domain imports

- [`63b47c251c57acacdc487baf912228cc376f5605`](https://github.com/udecode/plate/commit/63b47c251c57acacdc487baf912228cc376f5605) –

  - Add `useEditorView` for selectors that track the nodes and plugin state they read.
  - Add `createCommandRegistry` for menus, toolbars and MCP tools with shared command availability.
  - Add spatial drop targets, pointer dragging and external file drops to `platejs/dnd/react`.
  - Limit selector, document count, list numbering and lock checks to changed content on ordinary text edits.

- [`baeea7c5c567e238cc3a046fc4d32a062db3acd6`](https://github.com/udecode/plate/commit/baeea7c5c567e238cc3a046fc4d32a062db3acd6) –

  - Replace the table hooks of `platejs/table/react` with `useTableSurface()`, which takes no arguments and gives the handles, insert buttons, resizing and menus of one table at a time. Remove `useTableControls`, `useTableResize`, `useTableActiveOverlay`, `useTableSplitCell`, `useTableToolbarDismissal`, `useHasTables`, `schedulePassiveTableSync`, the `useSurface*` hooks and their types **Migration:** Reinstall `@plate/table` and `@plate/table-toolbar-button`. In controls of your own, spread the props for each axis and place them with the styles:

    ```tsx
    const { controls, resize } = useTableSurface();

    return (
      <div {...controls.column.resize} style={resize.column ?? undefined} />
    );
    ```

  - Pass the table and the number of selected cells to `useTableFloatingToolbar(table, cellCount)`, which also dismisses the toolbar
  - Resize columns without a render or an edit until the pointer lets go, as one undo step
  - Fix the drag of rows and columns in a table with merged cells, which did nothing or moved another column. Rows and columns that a merged cell holds together now move as one
  - Fix the copy of some cells of a table, which put the whole table on the clipboard
  - Move the header rows into the `<thead>` when you turn on "Repeat header on pages" in an open document
  - Fix cut and paste in a read-only `PlateView`, which changed the selected cells of an editable view of the same document
  - Fix the first resize of a table with only some column widths, which replaced the widths it had
  - Fix the line of a column resize in a table with `layout: 'wide'`, which was away from the pointer
  - Hide the handles and insert buttons of rows and columns that `LockPlugin` keeps from that edit, and all controls in a preview of suggested changes

- [`17f89b15202a7c80379148398ee3358e0104bb7e`](https://github.com/udecode/plate/commit/17f89b15202a7c80379148398ee3358e0104bb7e) – Replay and fold legacy v4 Durable Object SQLite log entries during room hydration in `platejs/sync/cloudflare`

- [`a6213d57d77471ee806e4b1c0585a2445dfaee39`](https://github.com/udecode/plate/commit/a6213d57d77471ee806e4b1c0585a2445dfaee39) – Normalize `sqliteStorage.entries()` in `platejs/sync/cloudflare` with `canonicalAuditChange` so audit reconciliation and compaction digests match `onAdmit` across Durable Object cold restarts

- [`ffc1ef0e2d647654ff23e71072cb26dfba6556f4`](https://github.com/udecode/plate/commit/ffc1ef0e2d647654ff23e71072cb26dfba6556f4) – Keep `historySnapshot(editor).pending` reference stable across reads in linear, sync, and bare editors.

- [`9628d69ce31a241efeb765554b510be413f4ef09`](https://github.com/udecode/plate/commit/9628d69ce31a241efeb765554b510be413f4ef09) – Keep `computeStreamedWordDiff` equal and deleted spans fixed while streaming rewrites so words never un-strike or rearrange mid-stream.

- [`d024bc3036419b36cdd9b44b1d6e8e1de45d58f9`](https://github.com/udecode/plate/commit/d024bc3036419b36cdd9b44b1d6e8e1de45d58f9) – Add optional `traces` and `turn` metadata fields (`StarterChatTraceEntry`, `StarterChatTurnMeta`) to `StarterChatMessage` in `platejs/agent/starter` so chat threads can persist tool traces and artifact edit bindings across reloads.

- [`b8b423e0fdacdf5d1aa3fbea173665db458a7e86`](https://github.com/udecode/plate/commit/b8b423e0fdacdf5d1aa3fbea173665db458a7e86) – Add incremental `useDocumentStats` in `platejs/react`, `usePaginationZoom` and `useVisiblePageNumber` in `platejs/pagination/react`, and `useMarkdownSpanSession` in `platejs/markdown/react`

- [`bc7158e6f160fbd177dc13250c974cd92e58ad32`](https://github.com/udecode/plate/commit/bc7158e6f160fbd177dc13250c974cd92e58ad32) – Derive starter image attachment `mediaType` from verified `data:image/*` prefixes instead of client-supplied MIME strings

- [`becb3fe174fd2cab02ca5c88a94490ffa5403bb2`](https://github.com/udecode/plate/commit/becb3fe174fd2cab02ca5c88a94490ffa5403bb2) –

  - Remove unused `defineFacetSlot`, `FacetSlot`, `FacetPrecedence`, `EditorStateRecordsApi`, `EditorTransactionRecordsApi`, and `EditorTransactionSpecBuilder` exports from `platejs` and `platejs/core` (use `defineFacet` and `definePluginCompartment`).
  - Forward `policy` (`history`, `tags`, `origin`) and preserve selection in `useSetStateField`, and scope `useStateFieldValue` per field key via `commit.dirtyStateKeys` (covering shared, local persisted, and local runtime state fields).
  - Enforce `tx.setField` no-op suppression, mutable value clone isolation, `history: 'ignore'` filtering, `persist.version` validation, and `defineLens({ stateFields })` confinement across `shared-state` and local runtime state fields.

- [`47bfde0f9c96ce16be0a8bdd2d152e3a6bac2fb8`](https://github.com/udecode/plate/commit/47bfde0f9c96ce16be0a8bdd2d152e3a6bac2fb8) – Add detached `renderStaticHtml(document, { plugins, schema? })` overload to `platejs/static` so server and worker callers can render static HTML without constructing an activated editor.

- [`3d0ea0cdf7366345c45f5b6241045cf6d61be750`](https://github.com/udecode/plate/commit/3d0ea0cdf7366345c45f5b6241045cf6d61be750) – Place `data-editor-string="true"` directly on static `code`, `sub`, `sup`, `mark`, and `kbd` leaves instead of wrapping text in an extra `<span>`

- [`e18028f246b6c57fa11f9f1ed13e5ae4e8175817`](https://github.com/udecode/plate/commit/e18028f246b6c57fa11f9f1ed13e5ae4e8175817) – Strip browser-serialized computed default text colors, white canvas backgrounds, default `medium` font size, UA default serif font family, and `start` text alignment on HTML clipboard paste while preserving intentional author colors, highlights, shaded cells, and direct HTML parsing.

- [`be2786b0fbd6d6136801cdede4f35c8be4f5540e`](https://github.com/udecode/plate/commit/be2786b0fbd6d6136801cdede4f35c8be4f5540e) – Strip default black/white text colors and transparent/white backgrounds on HTML clipboard paste across all browsers while preserving highlights, shaded blocks/cells, and `parseHtml` round-trips

- [`be46b10f960713da8ab3ac6b1c403fdab1216092`](https://github.com/udecode/plate/commit/be46b10f960713da8ab3ac6b1c403fdab1216092) –

  - Unify text, node, and grid mark mutations through `tx.marks`, fix collapsed-caret sole-mark clearing on both writers and readers, and make `BaseScriptPlugin` updates atomic in one transaction
  - Delegate `BaseFormatPainterPlugin` capture and apply to `BaseFormattingPlugin` with view-local store isolation, lock/read-only confinement, and paragraph border/shading transfer
  - Sanitize `BaseParagraphShadingPlugin` CSS values with `isSafeStyleValue`, accept target `opts` on `set`, preserve `'double'` in `BaseParagraphBorderPlugin`, validate `BaseTextAlignPlugin` values in `transformProps`, and scope `BaseLineHeightPlugin` spacing injection to target plugins
  - Enforce lock confinement and single-root targeting in `BasePageFlowPlugin`, expose `pageBreakAfter` on `read`, and skip redundant `BaseBookmarkPlugin` dedupe walks on plain text edits
  - Remove 17 legacy command aliases (`setColor`/`clearColor`, `setBackgroundColor`/`clearBackgroundColor`, `setFontFamily`/`clearFontFamily`, `setFontSize`/`clearFontSize`, `toggleSubscript`/`toggleSuperscript`, `setLineHeight`, `setBorder`/`clearBorder`, `setShading`/`clearShading`, `setAlign`, `clearFormatting`); use canonical `set`, `clear`, and `toggle` (`BaseScriptPlugin.update.toggle('sub')` / `toggle('sup')` writes `script: 'sub' | 'sup'` instead of legacy `subscript`/`superscript` booleans)

- [`273e6c76e3eb340d02048fcf2d6bf909c8b763d8`](https://github.com/udecode/plate/commit/273e6c76e3eb340d02048fcf2d6bf909c8b763d8) –

  - Enforce `access: 'none'` grants in `syncDecide` and prevent `suggest` actions from overwriting document prose via `previewDocuments` when step replay is unavailable.
  - Refresh stampless external-store snapshots on subscribe attachment, subscribe `usePageBox({ pageIndex: 'active' })` to selection changes, ignore unrelated sibling scroll events in `usePageBox`, preserve existing `EditorRoot` presentation bindings across sibling roots, and guard `useWorkspaceQuery` against stale async responses and circular or `BigInt` query specs.

- [`c248280babe860ceb5f48c39310345a51df70bef`](https://github.com/udecode/plate/commit/c248280babe860ceb5f48c39310345a51df70bef) – Preserve delegating `principal` on `SyncServer` delegated-actor `onAdmit` hooks

- [`52c7bfc62b2ed856d7d8d45e29f108ae2a0f7464`](https://github.com/udecode/plate/commit/52c7bfc62b2ed856d7d8d45e29f108ae2a0f7464) –

  - Close `suggest` connections, and `edit` connections with `decide: false`, with the reason `redacted` while `projectRead` leaves out anything in the document or in the edits since the last checkpoint
  - Refuse an edit from such a connection with the code `redacted` when `projectRead` leaves out something in it
  - Blank the text that was deleted before the last checkpoint when such a connection loads the document
  - Give `comment` connections the `projectRead` projection instead of the document
  - Send `read` and `comment` connections their projection again after a Durable Object wakes up
  - Send presence only among connections that have the same document, and give each projection a random epoch that does not contain its key
  - Hide the carets and selections of clients on an older version, which do not say which document they are in
  - Give a document that `migrate` rewrites a new epoch, also when `epoch` is set
  - Fix `doc.locate` finding text for an anchor from another room epoch; anchors saved in a synced room before this release return `wrong-session`, so find them again by their quote
  - Keep saved anchors valid when plugins are added or removed without a migration
  - Apply `allow` to the edits that `createRoom({ isCopy: true })` replays

- [`cc20956fd5f1f47f0fe31b63dcf1443562450897`](https://github.com/udecode/plate/commit/cc20956fd5f1f47f0fe31b63dcf1443562450897) – Forward server close codes and reasons in `SyncRoomHost`, defer idle `webSocketTransport` reconnects and token refreshes in hidden tabs, and apply bounded exponential backoff on rate-limit and service-unavailable retries

- [`eb632fdb4f7fff415a8eb1ca272168377d56c758`](https://github.com/udecode/plate/commit/eb632fdb4f7fff415a8eb1ca272168377d56c758) – Mark `platejs/sync/local` top-level plugin, port, and crypto initializers pure so importing `indexedDbStorageAdapter` or `memoryStorageAdapter` tree-shakes `LocalSyncPlugin`, E2EE crypto, and core editor modules.

- [`d9000cbe223e4bd03a66d59d31a68bf8a7e8a6e5`](https://github.com/udecode/plate/commit/d9000cbe223e4bd03a66d59d31a68bf8a7e8a6e5) – Preserve block identity on single-block rich-text `editor_edit` replacements, project multi-leaf block-stream AI presence offsets on the sync server, and restore both peers' remote cursors when an offline peer reconnects.

- [`b305e1bbef21f644f918ddaf390fb77c39e4819a`](https://github.com/udecode/plate/commit/b305e1bbef21f644f918ddaf390fb77c39e4819a) – Fix `SyncPlugin` `isReadOnly()` and `beforeCommit` to enforce live `access: 'read' | 'none'` grants and allow selection-only commits when read-only.

- [`5ca22b4d6f0b9a551a7433f68d7d12fd1b4cc4b4`](https://github.com/udecode/plate/commit/5ca22b4d6f0b9a551a7433f68d7d12fd1b4cc4b4) – Scope `SyncReactPlugin` remote selection decorations to their active root and affected blocks, and skip redundant full-document DOM refreshes for mark-only runtime decorators on mount and collapsed cursor updates.

- [`4f71893195d40fd22fb85ce3e36a669f8b4aba41`](https://github.com/udecode/plate/commit/4f71893195d40fd22fb85ce3e36a669f8b4aba41) – Fix `SyncPlugin` staging function `initialValue` initialization as a local outbound edit

- [`d6dc96aeedff7b53ce032b2fbbcbca5ee8b2710c`](https://github.com/udecode/plate/commit/d6dc96aeedff7b53ce032b2fbbcbca5ee8b2710c) – Refresh short-lived sync tokens proactively before `expiresAt` and recover once from expired-grant WebSocket auth closes (`4001`, `4003`, `4401`, `4403`) in `webSocketTransport` without dropping pending edits

- [`218d65af87ddff58635958062241bbcacdd6905f`](https://github.com/udecode/plate/commit/218d65af87ddff58635958062241bbcacdd6905f) – Clamp extreme and staircase raw `rowSpan`/`colSpan` overflow during table paste, ignore `cut` in read-only and authored-preview table views, preserve IME composition during table arrow and select-all keys, return `false` from `useTableResize` on grid-locked or authored-preview tables, and guard column-handle drag start and click-suppression timers in `useTableControls`.

- [`bd2e1befadc9af6b814314cef82f08fec93b1fd0`](https://github.com/udecode/plate/commit/bd2e1befadc9af6b814314cef82f08fec93b1fd0) –

  - Extend `BaseTablePlugin` `read.canSplit` and `update.split` (`TableSplitOptions`) to batch-unmerge all merged cells in multi-cell selections and subdivide an unmerged 1x1 cell into `rows` and `columns` while updating sibling spans and column widths.
  - Keep body rows as `<td>` cells when unmerging a merged cell that spanned a header row and body rows.

- [`92c67189b405aca548e8e8cc18ffe27e10e19990`](https://github.com/udecode/plate/commit/92c67189b405aca548e8e8cc18ffe27e10e19990) –

  - Move the `columnWidths` of a table together with its columns, and align `canMoveTableColumn` with `tableMoveColumn` so moves past `colSpan > 1` spans succeed cleanly.
  - Route table row menu moves and drag drops through `tableMoveRow` / `tableCanMoveRow` so rows containing `rowSpan > 1` merges cannot be corrupted.

- [`6202bcf1ebf9fe06bc1c1dc1804cd06e15945c45`](https://github.com/udecode/plate/commit/6202bcf1ebf9fe06bc1c1dc1804cd06e15945c45) – Keep table controls visible briefly after the pointer leaves the table, and mark the wrapper with `data-table-hovered` meanwhile

- [`0e53d17736cbe7302d1dc7fd5fe3970ff231d141`](https://github.com/udecode/plate/commit/0e53d17736cbe7302d1dc7fd5fe3970ff231d141) – Delete an empty paragraph adjacent to a table on Backspace or Delete and move the caret into the facing cell, while preserving a sole `TrailingBlockPlugin` trailing paragraph without extra undo or suggestion churn.

- [`6cb13880c9adc604448c7dd58cc8b6338bc306aa`](https://github.com/udecode/plate/commit/6cb13880c9adc604448c7dd58cc8b6338bc306aa) –

  - Fix table cell-rectangle paste at a caret to emit `semantic-command` alongside `paste` and preserve grid selection.
  - Fix table resize handles, column/row overlays, and pointer deltas drifting inside CSS-scaled paged tables.

- [`e7096b50b267b805b6dc1aa889a89e4da4ac67b0`](https://github.com/udecode/plate/commit/e7096b50b267b805b6dc1aa889a89e4da4ac67b0) – Report lossy diagnostics through `onPasteResult` when HTML, Markdown, or exact table pastes crop onto a smaller multi-cell selection, and trim ragged pasted tables to the selection bounds before padding.

- [`f210f06649af959ab4777c35e2ffd4ae5a9c2855`](https://github.com/udecode/plate/commit/f210f06649af959ab4777c35e2ffd4ae5a9c2855) – Preserve column widths when splitting a 1x1 table cell into columns on tables without explicit `columnWidths`

- [`6759f07cfc04bd8c5b117a42dc778becb911db22`](https://github.com/udecode/plate/commit/6759f07cfc04bd8c5b117a42dc778becb911db22) – Avoid per-cell table row scans in `readTableCellInfo` and `countTableLeadingHeaderRows` so static table rendering scales linearly with row count.

- [`b8a089def1152f92dccf2dd0c096fde0b8669f60`](https://github.com/udecode/plate/commit/b8a089def1152f92dccf2dd0c096fde0b8669f60) – Add table presentation properties (`borderStyle`, `density`, `layout`, `striped`, `stickyHeader`, `stickyColumn`, cell `verticalAlign`), headless column sorting (`read.canSortColumn`, `update.sortColumn`), tabular serialization (`read.serialize` for CSV, Markdown, and TSV), and `useTableControls` double-click column auto-fit plus between-axis `+` insert buttons (`getInsertButtonProps`).

- [`53fe7fc63b865e6558edd41ddc4ae542ed5043f5`](https://github.com/udecode/plate/commit/53fe7fc63b865e6558edd41ddc4ae542ed5043f5) – Add headless table lock-state (`read.lockState`), leading header-row count (`countTableLeadingHeaderRows`), and React table view-controller hooks (`useHasTables`, `useTableActiveOverlay`, `bindPassiveTableElement`, `schedulePassiveTableSync`, `useTableSurface`, `useTableToolbarDismissal`, `useTableFloatingToolbar`, `useTableToolbarState`, `useTableSplitCell`), and default `useTableControls` axis lock checks to installed `BaseLockPlugin`.

- [`a914cdd69d6db115c73098542caad41546649290`](https://github.com/udecode/plate/commit/a914cdd69d6db115c73098542caad41546649290) – Add synchronous in-engine physics checks, event-driven `waitForIdle`, and a 64-event zero-PII `CrashCapsuleV1` exporter to `platejs/testing` `browserHandle`.

- [`7a7d861bb697371de31754085feb455663c0b290`](https://github.com/udecode/plate/commit/7a7d861bb697371de31754085feb455663c0b290) – Skip struck-deleted headings, struck-deleted heading text, inline void text, and whitespace-only headings in `readTocHeadings` and `BaseTocPlugin` `read.headings()`.

- [`a810c335a0bcfbe8b49fd35959b44b68ae95c5d9`](https://github.com/udecode/plate/commit/a810c335a0bcfbe8b49fd35959b44b68ae95c5d9) – Fix hoisting a TOC section under `React.StrictMode` triggering a `Maximum update depth exceeded` loop and preserve folded sibling sections across unhoist.

- [`825dc8458acb2bff80a7ac37d1e573d5fe2ca485`](https://github.com/udecode/plate/commit/825dc8458acb2bff80a7ac37d1e573d5fe2ca485) –

  - Land the caret in an editable block after inserting or upserting a table of contents with `{ select: true }`, keeping the TOC selected when no writable block can follow.

- [`13ebedebaca91279d93a828a73858a7dea0fdb5b`](https://github.com/udecode/plate/commit/13ebedebaca91279d93a828a73858a7dea0fdb5b) – Add pagination `LayoutIntrospector.getPageOfBlock` support to `BaseTocPlugin` (`read.pageOfHeading`, `read.blockKey`, `readTocHeadings({ introspector })`, `tocPageFlowIndex`) and `TocPlugin` (`useTocHeadingPage`) for live and static TOC page numbers.

- [`6b1d51928bc431c185447a82ebf424cdb508e81d`](https://github.com/udecode/plate/commit/6b1d51928bc431c185447a82ebf424cdb508e81d) – Keep text selected when a formatting menu closes and focus returns to the editor.

- [`2947859c3f077975b218a280b99aa7404a456e74`](https://github.com/udecode/plate/commit/2947859c3f077975b218a280b99aa7404a456e74) – Fix typing in a paragraph with no-break spaces, which replaced the text up to the next one and moved the caret there

- [`7ccd96cd4c5565375d9c6c94b164f85bb8f8f496`](https://github.com/udecode/plate/commit/7ccd96cd4c5565375d9c6c94b164f85bb8f8f496) – Unify DOM clip-chain, Shadow DOM flat-tree, cross-realm observer pooling, and single-frame read caching across `platejs/react`, `platejs/sync/react`, `platejs/ai/react`, `platejs/pagination/react`, and `platejs/ink/react`

- [`70715baca4c9c07096983e5559c3887aad3d2765`](https://github.com/udecode/plate/commit/70715baca4c9c07096983e5559c3887aad3d2765) – Clear held `node` and `grid` selections when clicking into another text block, clamp DOM selection offsets and recover removed composing blocks during Safari IME replacement, and preserve editor-level `placeholder` text over `BlockPlaceholderPlugin` on an empty single-paragraph document.

- [`f3b47092f608c1db64386297d5f18b0be8dc66c9`](https://github.com/udecode/plate/commit/f3b47092f608c1db64386297d5f18b0be8dc66c9) – Reuse the root lifecycle record on main-root editor views for function-form `.extend()` plugins without view-local state so commit reconciliation, decorator refreshes, and plugin state stay synchronized across views.

- [`bf945d8ed89ee06c1a3b975407062b68529e5ac1`](https://github.com/udecode/plate/commit/bf945d8ed89ee06c1a3b975407062b68529e5ac1) –

  - Pass `virtual()` from `platejs/dom` to the `virtual` prop of `PlateView` and `mountEditor`, so apps without it no longer bundle the virtualizer

    **Migration:** Wrap the policy:

    ```tsx
    import { virtual } from 'platejs/dom';

    <PlateView virtual={virtual({ estimate: 32, overscan: 4 })} />;
    ```

  - Add `nativeFind`, `deepLinks`, `dragScroll`, `itemPositions`, `gridPositions`, `headingOutline`, and `announceViewportJump` to `platejs/dom` for blocks that a virtual view keeps off the page
  - Add `multiCursor` to `platejs/dom` for `Alt` + click carets with an edit, a copy, and a paste at each one
  - Keep the scroll position of a virtual view when it prints

- [`09cfd32585e60b5c1f99f40b867483cdee702b1b`](https://github.com/udecode/plate/commit/09cfd32585e60b5c1f99f40b867483cdee702b1b) – Require a `Span` in `visitBlocks`, instead of a root name or `undefined`

  **Migration:** Pass the range that changed. To visit a whole root, say so:

  ```ts
  visitBlocks(editor, span(0, editor.doc.size(root), root), fn);
  ```

- [`04f3d8b28500b130851b347b97fd5800f3261456`](https://github.com/udecode/plate/commit/04f3d8b28500b130851b347b97fd5800f3261456) – Cache compiled plugin blueprints, schema declarations, and runtime validation bindings across editor instances, replace Proxy-wrapped frozen collections with native Map/Set subclasses, lazy-initialize plugin stores, and slim table row drag handle rendering.

- [`9b84045fe55d05ebeb8447bf89fcbc37ab61396f`](https://github.com/udecode/plate/commit/9b84045fe55d05ebeb8447bf89fcbc37ab61396f) –

  - Let authors withdraw their own suggestions after a checkpoint without permission to accept or reject. Pass a change to `authoredWithdraw` to refuse withdrawal if its edits have changed.
  - Report `withdrawn` separately from `rejected` in the review ledger. Reusing a closed label starts a new suggestion. Pass the revision returned by the ledger when deciding a suggestion. It stays valid when an unrelated edit is confirmed first.
  - Sync peers and stored review logs must use the same protocol. Proposal IDs in the log now include the creating operation.
  - Preserve the document and its block structure when undo crosses a checkpoint and the room reopens. Read checkpoint progress and the last stall reason from `Authority.health`.
  - Unexpected kernel admission errors return `internal` and reach `onError`. A temporary failure in a host's edit authorization check lets the client retry.

- [`cb02abc1f74d89b0ee32f029153c6eecffa83696`](https://github.com/udecode/plate/commit/cb02abc1f74d89b0ee32f029153c6eecffa83696) – Add headless Workspace AI session runtime (`createWorkspaceAiSessionRuntime`) to `platejs/agent/runs`, `useWorkspaceAiSession` to `platejs/agent/react`, and notification inbox triage helpers (`createWorkspaceInboxController` and `useWorkspaceInbox`) to `platejs/labs/workspace` and `platejs/labs/workspace/react`.

- [`4694a893cb1714b914f4d739283b0e2f7e5c2eeb`](https://github.com/udecode/plate/commit/4694a893cb1714b914f4d739283b0e2f7e5c2eeb) – Add headless workspace action-menu resolution, filtering, dispatch, and read-only preview export-guard helpers to `platejs/workspace` and `platejs/workspace/react`

- [`4bd9a8311cb05d562da51b31f2f88aed8210db85`](https://github.com/udecode/plate/commit/4bd9a8311cb05d562da51b31f2f88aed8210db85) –

  - Add `DocSource`, `DocCatalog` and `readDocGraph` to `platejs/labs/workspace`, so an app describes its open documents and reads their links, backlinks and cycles
  - Take a `DocCatalog` in `createWorkspaceTransclusion`, a `DocSource` in `WorkspaceProvider`, and `{ importCold, readDocument }` in `openWorkspaceFilesystemBridge`
  - Remove `createWorkspace`, `openWorkspace`, `createWorkspaceBranch`, `createWorkspaceUndoManager`, `createWorkspaceCheckpoints`, `createLocalWorkspaceStore` and `createMultiBuffer` from `platejs/labs/workspace`, and `useWorkspace` and `useMultiBuffer` from `platejs/labs/workspace/react`
  - Remove the app-shell controllers and hooks from both entry points: document store, save queue, session, home, inbox, sidebar, panels, template gallery, export and version history
  - Remove `createServerWorkspace` from `platejs/labs/workspace/server`, and `searchWorkspace` from `platejs/labs/workspace/query`

  **Migration:** Pass the open documents of your app in place of a `Workspace`. Use `createHistoryCoordinator` from `platejs/history` for undo across documents:

  ```tsx
  import {
    createWorkspaceTransclusion,
    type DocCatalog,
  } from 'platejs/labs/workspace';
  import { WorkspaceProvider } from 'platejs/labs/workspace/react';

  const documents: DocCatalog = {
    editor: (id) => openEditors.get(id) ?? null,
    list: () => summaries,
    subscribe: (listener) => onDocumentChange(listener),
  };
  const transclusions = createWorkspaceTransclusion(documents);

  <WorkspaceProvider source={documents}>{children}</WorkspaceProvider>;
  ```

- [`99b56db33230d5ee982b29a22e6c543a55b80ab8`](https://github.com/udecode/plate/commit/99b56db33230d5ee982b29a22e6c543a55b80ab8) –

  - Isolate `platejs/workspace` and `platejs/workspace/react` default-template helpers from document-transforming template-gallery modules so app shells importing `useWorkspaceDefaultTemplate` or `isWorkspaceDefaultTemplate` do not pull core editor modules into initial route bundles.

- [`9d104a218cdca06d6b81af062781b865581312bf`](https://github.com/udecode/plate/commit/9d104a218cdca06d6b81af062781b865581312bf) – Add headless workspace home-hub and template-gallery controllers (`platejs/workspace` and `platejs/workspace/react`)

- [`2bf8be9dec4ee54441ad5f144b19bc2783db9d47`](https://github.com/udecode/plate/commit/2bf8be9dec4ee54441ad5f144b19bc2783db9d47) – Flush pending `useWorkspaceLocalSave` saves on `pagehide` and `visibilitychange` with an optional `onBeforeUnload` hook, and add `mutateWithStatus` to `createLocalWorkspaceStore` to report persistence outcomes.

- [`50cc3c98d63db930c1aac835586bec25cd0a19fc`](https://github.com/udecode/plate/commit/50cc3c98d63db930c1aac835586bec25cd0a19fc) – Re-export live multi-document `MultiBuffer` excerpt primitives (`createMultiBuffer`, `WORKSPACE_MULTIBUFFER_ORIGIN`, `useMultiBuffer`, `createMultiBufferDecorationSource`, `resolveMultiBufferAnchorTarget`, `useMultiBufferAnchorGeometry`) and `WorkspaceUndoManagerOptions.mergeWindowMs` from `platejs/workspace` and `platejs/workspace/react`.

- [`3d0bf0d334facdc540b844f91e9e07261c872bca`](https://github.com/udecode/plate/commit/3d0bf0d334facdc540b844f91e9e07261c872bca) – Add transactional optimistic document collection store (`createWorkspaceDocumentStore`, `createCoalescingWriteQueue`, `mergeDefinedFields`, `headerPatchMergeKey`, `buildWorkspaceBreadcrumbs`, `filterWorkspaceLinkSuggestions`, `resolveWorkspaceDocumentAccess`) to `platejs/workspace` and unified editor-bridge shells (`WorkspaceEditorShell`, `WorkspacePlaceholderPlate`, `WorkspaceReadOnlyPlate`, `WorkspaceAuthoredAccessSync`, `WorkspaceRoomEventsBridge`, `useWorkspaceRemoteHydration`, `WORKSPACE_LOADING_EDITOR_ID`) to `platejs/workspace/react`.

- [`f32b774ecfce1d8b9bb90c59cc03b1e3a52c5387`](https://github.com/udecode/plate/commit/f32b774ecfce1d8b9bb90c59cc03b1e3a52c5387) – Re-export widened `WorkspaceCreateEditorContext.initialValue` (`EditorDocumentValue | PersistedDocument`) and fail-closed `WorkspaceErrorCode` (`'corrupt-storage'`, `'schema-mismatch'`) from `platejs/workspace` so `openWorkspace({ storage })` composes directly with `migrateDocument(..., { source: 'current' })`.

- [`ebf96bae30c2a2833b5472a52ec1e3035e6a99fa`](https://github.com/udecode/plate/commit/ebf96bae30c2a2833b5472a52ec1e3035e6a99fa) –

  - Clear stored records in `createWorkspaceQueryStore` when `ingest` receives a full document snapshot with `recordSync: true` and no `records`, while keeping metadata-only updates without `document` unchanged

- [`88231957703b2dafc7e90e3455a8e8328fd8cdc8`](https://github.com/udecode/plate/commit/88231957703b2dafc7e90e3455a8e8328fd8cdc8) – Add transport-agnostic document save-queue (`createWorkspaceSaveQueue`, `retryWorkspaceSaveUntilDecided`), zero-runtime-dependency lazy history coordinator (`platejs/history/lazy`), and neutral version-history grouping, selection, and restore-replay primitives (`groupWorkspaceVersionEntries`, `resolveWorkspaceVersionSelection`, `createWorkspaceVersionRestoreHistoryAction`) to `platejs/workspace`

- [`7acc05a1ecf4acba9b5a15f1fe8dc27ef68a8eaa`](https://github.com/udecode/plate/commit/7acc05a1ecf4acba9b5a15f1fe8dc27ef68a8eaa) – Add shared `DocShareClient` transport helpers (`fetchDocShareBundle`, `consumeShareTokenFromHash`, `getOrCreateShareRedemptionId`, `redeemShareToken`, `createDefaultDocSharePolicy`, `createDocShareDialogHandlers`) to `platejs/doc-share` and `buildQrSvgPath` to `platejs/e2ee-vault`

- [`a533187b025b03b935eac52cb2bbf13267f0c612`](https://github.com/udecode/plate/commit/a533187b025b03b935eac52cb2bbf13267f0c612) – Add headless flat-list workspace sidebar tree projection, roving focus, recursive expand/collapse, recents/favorites projection, persisted sidebar store, row interaction, and sortable list DnD controllers to `platejs/workspace` and `platejs/workspace/react`

- [`04f4108bdda2e5e34dde69b914ce4653f0e4d50e`](https://github.com/udecode/plate/commit/04f4108bdda2e5e34dde69b914ce4653f0e4d50e) – Add headless workspace sidebar tree navigation, DnD reparenting/reordering, keyboard traversal, Trash query filtering, and responsive resizable/mobile full-width sheet layout controllers to `platejs/workspace` and `platejs/workspace/react`

- [`5a063396de1d6e3affe1103311d400b27b4ebd4e`](https://github.com/udecode/plate/commit/5a063396de1d6e3affe1103311d400b27b4ebd4e) –

  - Add `createWorkspaceTransclusionHost`, `SyncedRootCache`, and `useWorkspaceTransclusionHost` to `platejs/workspace` and `platejs/workspace/react` for immediate single-tab SPA synced-block cache rehydration and multi-tab transclusion host coordination.

- [`2e27962a5137da40069853d99d0fb6c38a94eba1`](https://github.com/udecode/plate/commit/2e27962a5137da40069853d99d0fb6c38a94eba1) – Re-export `readTransclusionPortal`, `mergeTransclusionHosts`, `stampTransclusionSliceOrigin`, and `normalizeTransclusionPasteSlice` from `platejs/workspace`, and ignore self-origin synced block `docUrl`s in `extractPlateDocProjection`.

- [`0beffb51fad8edda5f933d21d0764383104ad584`](https://github.com/udecode/plate/commit/0beffb51fad8edda5f933d21d0764383104ad584) – Re-export shared-subtree workspace transclusion primitives (`createWorkspaceTransclusion`, `useWorkspaceTransclusion`, `attachTransclusionPortal`, `detachTransclusionPortal`, `flattenTransclusions`, `validateTransclusionGraph`, and document/slice codecs) from `platejs/workspace` and `platejs/workspace/react`.

- [`93e37f39a5ead8abe7803d9363e4c50f973b72a1`](https://github.com/udecode/plate/commit/93e37f39a5ead8abe7803d9363e4c50f973b72a1) –

  - Leave the text alone in `planWorkspaceRefactor` that a locked block owns through `childRoots`, also when those roots own further ones
  - Separate the cells of an HTML table during a migration, so that the content scan finds a secret that fills one cell and marks the document private
  - Remove `javascript:` links during a migration when a space comes before the address, when the link text holds brackets, or when an image is the link text
  - Refuse migration links to every IPv6 link-local address in `fe80::/10`, such as `fe90::1`
  - Refuse a ZIP migration when the local header of an entry names another file than the directory, when an entry is a symbolic link from any system, or when an entry starts on another disk
  - Take secrets out of the frontmatter names and values, the title and the path of a migrated note with `dlpAction: 'redact'` or `'block'`, and out of table column options, `aiEnricher` output and the ledger. A note that still has a match in its final Markdown is reported as `blocked` and not as `redacted`. Attached files keep their content and only become private
  - Find a secret during a migration that follows an escaped line break, such as `"\n"` in a quoted frontmatter value
  - Count the secrets in `aiEnricher` output in `dlpHitCount`, and list them in `quarantine`
  - Mark a private table row with the keys of your `cloudSafePolicy`, as the migration does for other notes
  - Keep the live document and report a conflict when `openWorkspaceFilesystemBridge` runs with `conflictWinner: 'disk'` and cannot serialize that document
  - Stop treating `visibility: public` as public in `platejs/labs/workspace/gitsync` when the YAML header cannot be read, and refuse edits to the fields of such a header with `frontmatter-unsupported`
  - Apply the same two rules to a TOML header that repeats a key or a table. A `[[list]]` can still come more than once
  - Keep `//host?tab=intro` as an external link when document tabs rewrite the links between them
  - Return the same answer from `evaluateRecordFilter` as from `queryRecords` for missing fields, `null` values and numbers that are not finite
  - Ignore the case of A to Z in `contains` also in `evaluateRecordFilter` and in shapes, as `queryRecords` does
  - Match nothing with an incomplete filter, in query stores and in shapes. This covers an unknown `op`, a missing `value`, a number that is not finite, an empty `and` or `or`, more than 32 levels, and a `not` around any of these. An empty `and` matched everything before, so leave `where` out instead
  - Count only the records that the clearance of the store shows in `status().recordCount`
  - Hide the records of a document from `queryRecords`, `aggregateRecords` and `status().recordCount` as soon as the document gets a stricter `sensitivity`, also when `ingest` does not send the records again
  - End `queryRecords` with `nextCursor: null` when `limit` is `0`
  - Refuse an invalid `limit` in `aggregateRecords` also when no record matches
  - Support `ingest` of more than 100 documents without their content on Cloudflare D1 and Durable Objects
  - Accept the writes of a peer whose `access` function returns `admin`, and answer a write with a refusal when that function throws or returns an unknown level
  - Keep the grant from `updateGrant` when an earlier `authorize` call answers later
  - Check a waiting write against the current grant of its peer right before the save, so that `updateGrant` also stops writes in the queue. `onAdmit` runs again when the grant changes while it decides
  - Send later deletes to a subscription that resumes from a cursor on asynchronous storage, also when the delete comes while `shape-subscribe` still waits for the storage
  - Deliver writes to every peer in the order of their `seq`, also when a message handler writes
  - Count subscriptions that still wait for the storage toward `maxPeerSubscriptions`
  - Resume from the cursor of a live update that follows `updateGrant`, instead of a full refetch. A cursor from before the grant changed still needs the refetch
  - Log and broadcast a document from `createDoc` only after asynchronous storage saves it, and refuse `createDoc` after `destroy()`
  - Return `invalid-actor` from `applyVoteMutation` and `validateVotingTableTransition` when `actorId` is missing, instead of an error

- [`51b4391e66070e8f1ebb7a4ee18eed06f023aa89`](https://github.com/udecode/plate/commit/51b4391e66070e8f1ebb7a4ee18eed06f023aa89) – Add `executeWorkspaceVersionRestore` to `platejs/workspace` for settled snapshot restore orchestration with reversible undo/redo history actions.

- [`6c7a48c50b49486215cade9d793d3d6666e7a6f0`](https://github.com/udecode/plate/commit/6c7a48c50b49486215cade9d793d3d6666e7a6f0) –
  - Add `doc.splices(before, root)` structural block diffing, `next(true)` subtree skipping on `doc.nodes`, `Grid.isPlain`, and optional `GridReader.type` cross-cell typing
  - Scope list, indent, table, and AI block normalization rules to dirty nodes, index local history runs, chunk large non-virtualized roots (`>= 1,000` blocks) for layout containment, and reuse unchanged nested view rows and compiled plugin graphs
  - Render headless table grid-selection DOM attributes directly from `TablePlugin`, speed up incremental `FindPlugin` scans and synchronous browser HTML paste, trim `platejs/html` boot payload, and remove `platejs/authored` static dependency from the table registry component

## 54.0.0-beta.221

### Patch Changes

- [`4a8527b`](https://github.com/udecode/plate/commit/4a8527bf8eba33f998cc2400d8a7e02af6be3c8f) by [@zbeyens](https://github.com/zbeyens) – Fix Copilot ghost text, Tab acceptance, and keyboard triggers when the editor is wrapped with `authoredEditor`.

## 54.0.0-beta.220

### Patch Changes

- [`44d856d`](https://github.com/udecode/plate/commit/44d856d330e52152b0891c83fdaadd64cb7ea0dd) by [@zbeyens](https://github.com/zbeyens) – Fix `aiOpen` anchoring on whole-document select-all ranges so the inline AI menu and preview stay anchored to the last selected block

## 54.0.0-beta.219

### Patch Changes

- [`76cb641`](https://github.com/udecode/plate/commit/76cb641740198961c01f3795c47a4da8d9f4cfc0) by [@zbeyens](https://github.com/zbeyens) – Avoid Web Crypto randomness during read-only comment lookups and runtime initialization so editors with `CommentsPlugin` prerender cleanly under Next.js Cache Components

- [`e999a65`](https://github.com/udecode/plate/commit/e999a65efee68370225fd59ae0397f6973dcb927) by [@zbeyens](https://github.com/zbeyens) – Fix AI suggestion overlay caching to record live proposal revisions instead of assuming revision `1`, avoiding redundant full-document replays on subsequent reads.

- [`9b84045`](https://github.com/udecode/plate/commit/9b84045fe55d05ebeb8447bf89fcbc37ab61396f) by [@zbeyens](https://github.com/zbeyens) –
  - Let authors withdraw their own suggestions after a checkpoint without permission to accept or reject. Pass a change to `authoredWithdraw` to refuse withdrawal if its edits have changed.
  - Report `withdrawn` separately from `rejected` in the review ledger. Reusing a closed label starts a new suggestion. Pass the revision returned by the ledger when deciding a suggestion. It stays valid when an unrelated edit is confirmed first.
  - Sync peers and stored review logs must use the same protocol. Proposal IDs in the log now include the creating operation.
  - Preserve the document and its block structure when undo crosses a checkpoint and the room reopens. Read checkpoint progress and the last stall reason from `Authority.health`.
  - Unexpected kernel admission errors return `internal` and reach `onError`. A temporary failure in a host's edit authorization check lets the client retry.

## 54.0.0-beta.218

### Patch Changes

- [`b56e662`](https://github.com/udecode/plate/commit/b56e662f616acce1def5dc247cc2ea99f948bcb5) by [@zbeyens](https://github.com/zbeyens) – Preserve append order for rapid inserts on an empty database when hosts renumber rows with `rankKey`.

## 54.0.0-beta.217

### Patch Changes

- [`3c881e8`](https://github.com/udecode/plate/commit/3c881e87cbabf7282e7f684a49ac1c15cfb7a130) by [@zbeyens](https://github.com/zbeyens) – Anchor `aiOpen` to the first block when no editor selection is active.

- [`b41e336`](https://github.com/udecode/plate/commit/b41e33681b1d5fd6712031604738988562955c9b) by [@zbeyens](https://github.com/zbeyens) – Preserve `createdAt` timestamps when hydrating imported `review-proposals` records into authored changes.

## 54.0.0-beta.216

### Patch Changes

- [`f80c64e`](https://github.com/udecode/plate/commit/f80c64ec5ebe5d6f2fa6678baf047f2afc9fb313) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `renderStaticHtml` and `createBranch` failing with `SyncPlugin needs a room` when `SyncReactPlugin` or another sync-dependent plugin is installed.
  - Fix `dndMenuBlocks` returning an empty list when the caret is inside a nested container block (such as a callout or blockquote).

- [`8fa2c96`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) by [@zbeyens](https://github.com/zbeyens) – Fix features that missed v54 names or properties in a document:

  - Render a table cell with `header: true` as a header cell, and text with `script` as `<sub>` or `<sup>`, in email and RSS from `platejs/labs/emailpress`
  - Read a list item as a list item, and skip a `horizontalRule`, in speech from `platejs/labs/doc-audio`
  - Scan the `latex` of an equation in `platejs/labs/guardrails`
  - Read `<sub>` and `<sup>` as `script` when HTML is parsed without a DOM
  - Migrate v53 lists with `migrateV54` when its plugins include `ListPlugin`, and drop an old property that holds the same value as its v54 name
  - Number lists in email, RSS and plain text from `platejs/labs/emailpress` by `listId`, `listStart` and `listRestart`, as the editor does
  - Keep the table, list, spacing and code properties of a block in `sanitizeBuildingBlockNodes` from `platejs/labs/format-blocks`, and use `textAlign` for its style blueprints
  - Report table content that DOCX export leaves out as `unsupported-content`
  - Leave footnote definitions without a `ref` out of `createPageFootnotesLens`

- [`8fa2c96`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) by [@zbeyens](https://github.com/zbeyens) – Fix `parseMarkdown` with `mode: 'slice'` and `markdownStream().finish()` to repair a block that the schema refuses, such as a column group with one column, instead of failing

- [`8fa2c96`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) by [@zbeyens](https://github.com/zbeyens) – Remove exports and options that duplicate another one or that nothing uses:

  - **`platejs`:** `ColumnElement` (use `ColumnItemElement`), `tocExpandAll`, `tocGetHeadings`, and the `PLUGINS` keys `hr`, `img` and `tableHeader`. Column commands take `columns` instead of `count`, and `listUpsert` takes `type` instead of `listType`. `FootnotePlugin` takes its numbering only in `initialState`.
  - **`platejs/authored`:** `rewriteContent`. Import it from `platejs`.
  - **`platejs/diff`:** `ConflictHunkResolution`. Use `MergeResolution`.
  - **`platejs/field`:** `fieldUpdate`. Use `fieldSet`.
  - **`platejs/migrations`:** the type `MigrateV54Options`.
  - **`platejs/react`:** `StoreEqOption`, `isPluginHandleLike`, the object form of `slotView`, and the element props `contentRoots` and `childRoot`. Use `childRoots`.
  - **`platejs/sync/e2ee`:** the `previousEpoch` option of `rotateKeyEpoch`. Use `previousEpochs`.
  - **`platejs/table`:** the node type names that `createEmptyCell`, `createEmptyRow` and `createTableNode` take.
  - **`platejs/labs/emailpress`:** the `stripLegacyReviewMarks` option.
  - **`platejs/labs/explainer`:** `normalizeLiveBlockSpec` and `LIVE_BLOCK_SPEC_SCHEMA_VERSION`.
  - **`platejs/labs/reference`:** the field `name` of `ReferencePlugin`, which was `'reference'`. Use `key`.
  - **`platejs/labs/template`:** the node type option `tableHeaderCell`.
  - **`platejs/labs/workspace`:** the `spec` field of a shape request and the messages `shape-data` and `shape-control`. Send `shape`, and the server answers with `shape-delta` or `shape-reset`.
  - **DOM:** the attribute `data-editor-foreign-surface`. Use `data-foreign-surface`.

  **Migration:** Pass footnote numbering in `initialState`, and pass `slotView` its place and component:

  ```tsx
  const plugins = [
    FootnotePlugin.configure({ initialState: { numbering: 'document' } }),
    slotView('afterEditable', FootnoteCombobox),
  ];
  ```

- [`8fa2c96`](https://github.com/udecode/plate/commit/8fa2c96046c367612d6a3ec8860caeeb74fd9ec1) by [@zbeyens](https://github.com/zbeyens) – Remove the v53 document names that plugins, codecs and server features read beside the v54 names:

  - **Node types:** `p`, `h1` to `h6`, `hr`, `img`, `code_block`, `column_group`, `table_row`, `table_cell`, `tr`, `td`, `th`, `tableHeader`, `tableHeaderCell`, `inline_equation`, `media_embed`, `footnote` and `footnote_definition`. Use `paragraph`, `heading` with `level`, `horizontalRule`, `image`, `codeBlock`, `columnGroup`, `tableRow`, `tableCell`, `inlineEquation`, `mediaEmbed`, `footnoteReference` and `footnoteDefinition`. A header cell is a `tableCell` with `header: true`.
  - **Table:** `colSizes`, row `size` and cell `background`. Use `columnWidths`, `height` and `backgroundColor`.
  - **List:** `listStyleType`, the types `todo`, `decimal` and `disc`, and the node type `list`. Use `listType` (`bulleted`, `numbered` or `task`) and `listStyle`.
  - **Script:** the marks `subscript` and `superscript`. Use `script: 'sub' | 'sup'`. The shortcut names in `ScriptPlugin` are now `sub` and `sup`.
  - **Equation and footnote:** `texExpression` and `footnoteId`. Use `latex` and `ref`.
  - **Playbook:** clauses made of adjacent blocks with the same `clauseId`. Use a `clause` container.
  - **Live blocks:** the upgrade of a spec with `schemaVersion` below 2.

  **Migration:** Run `migrateV54` on each stored document that still has one of these document names. It renames all node types and properties above, moves `footnoteId` to `ref`, and turns a `list` block into flat paragraphs. It throws when an old and a new name hold different values, and when a `list` block has text beside its blocks.

  `migrateV54` does not change clauses or live blocks. Put the blocks of one clause in a `clause` container. An old live block still renders, in the layout that it was saved with.

## 54.0.0-beta.215

### Patch Changes

- [`2b4ac66`](https://github.com/udecode/plate/commit/2b4ac66b363135430f033262298cfc6f101526b5) by [@zbeyens](https://github.com/zbeyens) –

  - Add `unknown: 'preserve'` schema support and `SyncOptions.onContentError({ editor, error, disableSync })` pause-and-quarantine with automatic resume on compatible remote state or plugin upgrades.
  - Add `contentType: 'markdown'` support on `createEditor`/`useCreateEditor` `initialValue` and `setContent` via `MarkdownPlugin`.
  - Add `editor.unmount()` to detach mounted DOM views without destroying document, history, or sync connections, and harden `SyncPlugin` and `<PlateView>` teardown.

- [`958375c`](https://github.com/udecode/plate/commit/958375cc43ff3013cdee3192171385acee61b609) by [@zbeyens](https://github.com/zbeyens) – Fix `LintPlugin` and `DiagnosticsPlugin` lookups and highlight decorations when mounted through `authoredEditor`

- [`19c8eae`](https://github.com/udecode/plate/commit/19c8eaedfa0e75644873e92b7c9a0e8dc9f46391) by [@zbeyens](https://github.com/zbeyens) –

  - Select all on the first `Cmd+A` during macOS IME composition in the DOM view
  - Support React `nativeEvent` and editor composing state in `isComposingKeyEvent`
  - Export `createShiftEnterReplayGuard` from `platejs/dom` to preserve `Shift+Enter` newlines across synthetic iPadOS Safari `Enter` replays
  - Export `isLiveMarkdownInlineCode` from `platejs/markdown` to detect collapsed and ranged selections inside inline code spans

- [`797fded`](https://github.com/udecode/plate/commit/797fded65503bdf6848bd6bd31f8f6f5923c0f43) by [@zbeyens](https://github.com/zbeyens) – Fix live Markdown reference-label rescanning on inline edits and keep U+FEFF BOM content from suppressing unclosed tag repair diagnostics during streaming previews.

- [`713c83e`](https://github.com/udecode/plate/commit/713c83eec21a4b6015e7820fe10dc05ab28f3e3c) by [@zbeyens](https://github.com/zbeyens) – Remove the move of comments out of documents that earlier v54 betas saved: `LegacyCommentsPlugin`, `legacyComments`, `extractLegacyCommentMarks`, `stripLegacyCommentMarks` and the type `LegacyComments` from `platejs/migrations`, and `cutOverRoom` and the types `Retired` and `RoomCutover` from `platejs/sync/server`. `migrateV54` and `extractLegacyCommentRanges` still upgrade v53 documents.

  **Migration:** If a sync room still holds comments in its document, run `cutOverRoom` on `platejs@54.0.0-beta.214` before you update.

## 54.0.0-beta.214

### Patch Changes

- [`db2eff6`](https://github.com/udecode/plate/commit/db2eff68dc5924f739c7ff0a874cdaae0cb36089) by [@zbeyens](https://github.com/zbeyens) –

  - Accept safe inline `link` nodes in `isPlainCommentBody` comment admission.

- [`ffbbfd0`](https://github.com/udecode/plate/commit/ffbbfd0dd4c445904908d5981c468f252530a1eb) by [@zbeyens](https://github.com/zbeyens) – Keep comments in a `CommentStore` outside of the document. Comments stay out of document undo, and people who may only read a document can comment on it.

  - Add `store` and `actorId` to `CommentsPlugin`, with `memoryComments`, `memoryFeed`, `remoteComments` (writes offline and sends each command once) and `createEncryptedCommentStore` (a relay that cannot read them)
  - Add `reduceComment`, `isCommentCommand`, `hashComment` and `advanceCommentContext` to decide about a command on a server without an editor
  - Add `commentsReact`, `commentsUnreact`, `commentsRetarget` and `commentsStore`
  - Add the attachment states `detached` and `waiting`, and `isPartial`, to `commentsAttachment`
  - Add `syncOrder` and the type `RoomStore` to `platejs/sync`, and `cutOverRoom` to `platejs/sync/server`
  - Cover only the letters that a comment was made on. Text typed at its edge or in the middle stays out of it, and undo brings back a comment whose text was deleted
  - Move a comment with text that is cut and pasted in the same editor
  - Write Word comment reactions in the format that Word specifies, and read them into `message.reactions`. Two people with one name stay two people
  - Keep a Word comment on a place without text where it is
  - Remove `mutate`, `storage`, `history` and `initialState` from `CommentsPlugin`, and `commentsApplyRemote`, `commentsDiscardOrphan`, `parseCommentCommand`, `decideCommentCommand`, `bindSyncCommentUpdates`, `broadcastCommentUpdate` and `parseCommentSyncPayload`
  - Remove `authoredThreads`, `authoredThread`, `authoredThreadRange`, `authoredComment`, `authoredReply`, `authoredEditComment`, `authoredDeleteComment`, `authoredResolve` and `useAuthoredThreads`. Use `platejs/comments` with a `{ type: 'change', id }` target for a comment on a suggestion

  **Migration:** Pass saved comments as an option, and replace `mutate` and `commentsApplyRemote` with a `store`:

  ```tsx
  CommentsPlugin.configure({ initialComments: { anchors, threads } });
  CommentsPlugin.configure({
    actorId: principal.actor,
    store: remoteComments(server, principal),
  });
  ```

  Read the ID of a new thread from the result of `commentsCreateThread`, which takes no `id`. Read reactions from `message.reactions` and not from `message.data.reactions`. Name another author with `userId` on the action, as in `commentsReply(editor, threadId, body, { userId: 'ai' })`.

  A sync room that holds comments in its document opens as before with `LegacyCommentsPlugin` from `platejs/migrations` beside `CommentsPlugin`. Move them out once, and then remove that plugin:

  ```ts
  await cutOverRoom({ plugins, retired: legacyComments, room, save, store });
  ```

## 54.0.0-beta.213

### Patch Changes

- [`70715ba`](https://github.com/udecode/plate/commit/70715baca4c9c07096983e5559c3887aad3d2765) by [@zbeyens](https://github.com/zbeyens) – Clear held `node` and `grid` selections when clicking into another text block, clamp DOM selection offsets and recover removed composing blocks during Safari IME replacement, and preserve editor-level `placeholder` text over `BlockPlaceholderPlugin` on an empty single-paragraph document.

## 54.0.0-beta.212

### Patch Changes

- [`88d0e6f`](https://github.com/udecode/plate/commit/88d0e6f5af57b4841622e55b6643529eeb26159d) by [@zbeyens](https://github.com/zbeyens) –
  - Mount, edit, undo and scroll without forced layout while a view has no highlight or overlay to draw, also with `FindPlugin` and `LintPlugin` installed
  - Add optional `isActive(editor)` to `DecorationSource` with `isPaint: true`, so that a source with nothing to highlight costs a view nothing
  - Speed up inserting and deleting columns in long tables, and undo and redo of both
  - Reduce the download size of `platejs`, `platejs/html`, and `platejs/table`
  - Fix marks chosen for the next letter in one root that stayed on when the caret went to the same position in another root

## 54.0.0-beta.211

### Patch Changes

- [`09cfd32`](https://github.com/udecode/plate/commit/09cfd32585e60b5c1f99f40b867483cdee702b1b) by [@zbeyens](https://github.com/zbeyens) –

  - Check only the changed elements in `MediaGuardPlugin`, so a document that came with a refused URL can be edited
  - Write Markdown once for all the edits before the next queued microtask in an uncontrolled `useMarkdownSpanSession`. Its `onChange` runs in that microtask, or sooner when the hook renders, unmounts or gets `setMarkdown`. With `value`, `onChange` still runs inside each edit

- [`e89601a`](https://github.com/udecode/plate/commit/e89601ae21c471263244198988c97f10e014a53d) by [@zbeyens](https://github.com/zbeyens) – Open and draw documents faster, and share page listeners between editors

  - Draw top-level blocks as direct children of the editable element, and remove the `data-editor-chunk` wrappers around them. Nested blocks stay inside their parents.
  - Remove `data-editor-node-key` from the elements that a view draws. Elements of React components keep it, and static HTML keeps it when editor attributes are enabled and a key resolves.
  - In an editor with schema plugins, refuse a document whose element has a string or a number as its `children` with a clear error instead of a `TypeError`.
  - Fix undo after blocks are replaced by blocks with the same ids. `doc.byId` finds each restored block again, and finds nothing once no block has the id.
  - Keep pasted text that is part of a line inside its line in an editor that has only paragraphs and marks, where it became a paragraph of its own.
  - Fix a virtual editor that leaves its spacers on the page after it unmounts.
  - Fix line breaks that disappear when a second editor mounts in the same element.

  **Migration:** Ask the view that shows an element instead of reading the attribute. An editor can have nested views, so match the nearest editor host:

  ```ts
  import { mountsOf } from 'platejs/dom';

  const host = element.closest('[data-editor]');
  const mounted = [...mountsOf(editor)].find((view) => view.host === host);
  // The innermost node around the element, with the element that shows it.
  const [key, block] = mounted?.closest(element) ?? [];
  // The element that shows a node in this view.
  const shown = key && mounted?.view.elementOf(key);
  ```

- [`2678cdb`](https://github.com/udecode/plate/commit/2678cdbe6ad375d21490dc479709aa7f90eb6996) by [@zbeyens](https://github.com/zbeyens) – Fix `useEditorSelector` snapshot caching when a selector lazily initializes `editor.state` during its first read

- [`82df938`](https://github.com/udecode/plate/commit/82df938c02e89efcd6f16c71d1053ab15762674e) by [@zbeyens](https://github.com/zbeyens) – Remove `allBlocks` from `platejs` and `platejs/core`

  **Migration:** Read only the range you need with `firstBlock`, `lastBlock`, `blocksIn(editor, range)`, or `visitBlocks(editor, range, fn)`. For an explicit whole-root read, pass `span(0, editor.doc.size(root), root)`.

- [`09cfd32`](https://github.com/udecode/plate/commit/09cfd32585e60b5c1f99f40b867483cdee702b1b) by [@zbeyens](https://github.com/zbeyens) – Require a `Span` in `visitBlocks`, instead of a root name or `undefined`

  **Migration:** Pass the range that changed. To visit a whole root, say so:

  ```ts
  visitBlocks(editor, span(0, editor.doc.size(root), root), fn);
  ```

## 54.0.0-beta.210

### Patch Changes

- [`e4be048`](https://github.com/udecode/plate/commit/e4be048d168b984a06085add59cf5977330f65a4) by [@zbeyens](https://github.com/zbeyens) – Replace the global `decorationFacet` callback contract with block-local `decoration(...)` lanes (`block`, `container`, `ranges`, `nodes`, `folds`, `selections`, `overlays`, `observe`), `RangeLayer`, `DOMPart`, `HighlightPart`, `cutRange`, `textsIn`, `reviewing`, `mounted.drawOver`, and `platejs/dom` annotation helpers (`hitTest`, `annotationsAt`, `observeAnnotationHover`, `listAnnotations`, `nextAnnotation`, `announceAnnotations`, `setReviewAccessibilityMode`, `isReviewAccessibilityMode`) backed by native `CSS.highlights` and a dense canvas underlay.

  Paint comments, find matches, lint findings, and diagnostics through native `CSS.highlights` without splitting live DOM text nodes, add `commentsSetHovered` / `commentsHoveredIds` / `commentsSubscribeHovered` / `useHoveredCommentIds`, and harden multi-root, inline-void (`\uFFFC`), stale-fix, write-guard, and per-block async settlement semantics in `platejs/labs/lint` and `FindPlugin`.

  Remove `CodeHighlightPlugin` and `CodeHighlightOptions` from `platejs/react`. `CodeHighlightPlugin` from `platejs` now keeps the last 512 highlighted code chunks and colors code with inline elements at the correct offsets.

  **Migration:** Change the `CodeHighlightPlugin` import path:

  ```tsx
  import { CodeHighlightPlugin } from 'platejs';
  ```

## 54.0.0-beta.209

### Patch Changes

- [`7ebb416`](https://github.com/udecode/plate/commit/7ebb416687543ec41a2468d930c65cfb401d735b) by [@zbeyens](https://github.com/zbeyens) –
  - Import diagnostics from `platejs/labs/lint` alongside lint rules and fixes.
  - Import schema compilation tools from `@platejs/cli/compiler`. Generated editor types work without a CLI import.

## 54.0.0-beta.208

### Patch Changes

- [`ebf96ba`](https://github.com/udecode/plate/commit/ebf96bae30c2a2833b5472a52ec1e3035e6a99fa) by [@zbeyens](https://github.com/zbeyens) –
  - Clear stored records in `createWorkspaceQueryStore` when `ingest` receives a full document snapshot with `recordSync: true` and no `records`, while keeping metadata-only updates without `document` unchanged

## 54.0.0-beta.207

### Patch Changes

- [`93e37f3`](https://github.com/udecode/plate/commit/93e37f39a5ead8abe7803d9363e4c50f973b72a1) by [@zbeyens](https://github.com/zbeyens) –
  - Leave the text alone in `planWorkspaceRefactor` that a locked block owns through `childRoots`, also when those roots own further ones
  - Separate the cells of an HTML table during a migration, so that the content scan finds a secret that fills one cell and marks the document private
  - Remove `javascript:` links during a migration when a space comes before the address, when the link text holds brackets, or when an image is the link text
  - Refuse migration links to every IPv6 link-local address in `fe80::/10`, such as `fe90::1`
  - Refuse a ZIP migration when the local header of an entry names another file than the directory, when an entry is a symbolic link from any system, or when an entry starts on another disk
  - Take secrets out of the frontmatter names and values, the title and the path of a migrated note with `dlpAction: 'redact'` or `'block'`, and out of table column options, `aiEnricher` output and the ledger. A note that still has a match in its final Markdown is reported as `blocked` and not as `redacted`. Attached files keep their content and only become private
  - Find a secret during a migration that follows an escaped line break, such as `"\n"` in a quoted frontmatter value
  - Count the secrets in `aiEnricher` output in `dlpHitCount`, and list them in `quarantine`
  - Mark a private table row with the keys of your `cloudSafePolicy`, as the migration does for other notes
  - Keep the live document and report a conflict when `openWorkspaceFilesystemBridge` runs with `conflictWinner: 'disk'` and cannot serialize that document
  - Stop treating `visibility: public` as public in `platejs/labs/workspace/gitsync` when the YAML header cannot be read, and refuse edits to the fields of such a header with `frontmatter-unsupported`
  - Apply the same two rules to a TOML header that repeats a key or a table. A `[[list]]` can still come more than once
  - Keep `//host?tab=intro` as an external link when document tabs rewrite the links between them
  - Return the same answer from `evaluateRecordFilter` as from `queryRecords` for missing fields, `null` values and numbers that are not finite
  - Ignore the case of A to Z in `contains` also in `evaluateRecordFilter` and in shapes, as `queryRecords` does
  - Match nothing with an incomplete filter, in query stores and in shapes. This covers an unknown `op`, a missing `value`, a number that is not finite, an empty `and` or `or`, more than 32 levels, and a `not` around any of these. An empty `and` matched everything before, so leave `where` out instead
  - Count only the records that the clearance of the store shows in `status().recordCount`
  - Hide the records of a document from `queryRecords`, `aggregateRecords` and `status().recordCount` as soon as the document gets a stricter `sensitivity`, also when `ingest` does not send the records again
  - End `queryRecords` with `nextCursor: null` when `limit` is `0`
  - Refuse an invalid `limit` in `aggregateRecords` also when no record matches
  - Support `ingest` of more than 100 documents without their content on Cloudflare D1 and Durable Objects
  - Accept the writes of a peer whose `access` function returns `admin`, and answer a write with a refusal when that function throws or returns an unknown level
  - Keep the grant from `updateGrant` when an earlier `authorize` call answers later
  - Check a waiting write against the current grant of its peer right before the save, so that `updateGrant` also stops writes in the queue. `onAdmit` runs again when the grant changes while it decides
  - Send later deletes to a subscription that resumes from a cursor on asynchronous storage, also when the delete comes while `shape-subscribe` still waits for the storage
  - Deliver writes to every peer in the order of their `seq`, also when a message handler writes
  - Count subscriptions that still wait for the storage toward `maxPeerSubscriptions`
  - Resume from the cursor of a live update that follows `updateGrant`, instead of a full refetch. A cursor from before the grant changed still needs the refetch
  - Log and broadcast a document from `createDoc` only after asynchronous storage saves it, and refuse `createDoc` after `destroy()`
  - Return `invalid-actor` from `applyVoteMutation` and `validateVotingTableTransition` when `actorId` is missing, instead of an error

## 54.0.0-beta.206

### Patch Changes

- [`388a1b8`](https://github.com/udecode/plate/commit/388a1b86cbf4d177e465ad3246ecdde8e5f16f56) by [@zbeyens](https://github.com/zbeyens) – Promote `platejs/board`, `platejs/board/react`, `platejs/ink`, and `platejs/ink/react` out of `labs`, split `platejs/board/export` (`BoardExportPlugin`), `platejs/ink/export` (`InkExportPlugin`), and `platejs/ink/ai` (`InkAIPlugin`), add `includeInk` to `DocxExportOptions`, require export plugins when `includeInk: true` is passed to static HTML or DOCX export, and remove `inkStrokeText`, `inkAddAnchoredMark`, `inkMeasureAnchor`, and the timeline re-export from `platejs/ink`.

  - Add `foldInkPlaces` to `platejs/ink` for documents that you send to people who can only read
  - Add `digitize` to `SyncGrant` so a server-side agent with `suggest` access can mark ink as dealt with
  - Add `projectDocxDocument` to `platejs/docx` to rearrange the projected document and its comments before `exportDocx`
  - Keep ink on its words in `projectAuthoredDocument`, static HTML of named roots, DOCX headers and footers, and print

## 54.0.0-beta.205

### Patch Changes

- [`74f36c1`](https://github.com/udecode/plate/commit/74f36c106a25cf02da959e609e790326eb041670) by [@zbeyens](https://github.com/zbeyens) –

  - Compute the formulas of `platejs/labs/workspace/supertags` in exact decimals: `0.1 + 0.2` is `0.3`, `round(1.005, 2)` is `1.01`, and `round(-2.5, 0)` is `-3`, because ties round away from zero. `formatted` keeps every digit. `value` and the numbers of supertag front matter stay JavaScript numbers, which round whole numbers above 2^53
  - Allow deeper parentheses and function calls in supertag formulas, join text with `+`, and count numeric text and `true` as numbers in function arguments, so `sum(4, "2", true)` is `7`. An aggregate over a supertag, such as `sum(#deal.amount)`, still adds only the values that are numbers
  - Return `#BUDGET!` from record formulas, and `limit-exceeded` from supertag formulas, when a result reaches 10^26
  - Refuse XLSX export with `tableio-budget-exceeded` when a relational workspace is over budget or any evaluated cell holds `#BUDGET!`, while keeping single-cell decimal overflows local so other portal rows stay visible
  - Read folded `>` text, lists over several lines and nested lists in the front matter of `platejs/database/records`, and keep an indented `---` or `...` as a part of its text
  - Keep `#deal` as text in the front matter of `platejs/database/records` wherever a value or a list item starts with it
  - Stop counting a front matter map such as `{kind: decimal, value: "12"}` as a number in `platejs/database/records`
  - Read supertag front matter and `.base` views as YAML 1.2, with trailing comments and with `|` and `>` text

    **Migration:** Put a space after each colon, and put quotes around digits that are text:

    ```yaml
    tags: [#deal]
    amount: 12 # net
    code: "007"
    ```

  - Refuse supertag front matter that puts several tags in one text, such as `tags: task, #deal` or `tags: task, deal`, so that the restricted fields of a tag cannot show. `platejs/database/records` still reads such a text as a plain property, without any tag

    **Migration:** Write the tags as a list:

    ```yaml
    tags: [task, deal]
    ```

  - Keep every column of a CSV or XLSX file when a repeated header gets the name of another one: `Price,Price,Price (2)` is read as `Price`, `Price (3)` and `Price (2)`
  - Keep the non-public fields of an invalid supertag schema out of search text
  - Stop a chain of row automations with `rule-cycle-detected` as soon as a rule comes back, also through another row
  - Keep `lastEditedBy` when a system actor answers an update request

- [`294718f`](https://github.com/udecode/plate/commit/294718f2e442cf89a9137ab81e293e69ea896ed4) by [@zbeyens](https://github.com/zbeyens) – Fix HTML element decoding when another plugin declares an element property with the same name as a node type

- [`2d3b990`](https://github.com/udecode/plate/commit/2d3b990d44062044fef290173326e24fad7e2bc2) by [@zbeyens](https://github.com/zbeyens) –

  - Add `serializeJson` to `platejs/serialize`. It returns the same text as `JSON.stringify(valueOf(editor))` and keeps the text of unchanged parts of the document, so an autosave after a small edit costs less. Pass `'children'` for the children only:

    ```ts
    import { serializeJson } from 'platejs/serialize';

    const body = serializeJson(editor);
    ```

  - Speed up marks over many blocks, undo and redo of them, edits of columns in large, merged and uneven tables, and `valueOf` after an edit in a long document.
  - Draw every column of a table with stored widths in the default renderer, also when the first row is short, a cell has a lowercase `colspan`, or `columnWidths` has missing or invalid entries. Such a table now scrolls sideways when it is wider than its container.
  - Give each table row a stacking context, so a large table takes less time to paint. A row that you make sticky yourself needs a `z-index`, and a popup inside a cell shows over the rows below it while its row has the pointer or the focus. Put other popups in a portal.
  - Fix the sticky header of registry tables, which scrolled away with the rows.
  - Fix `tableDuplicateRow`, `tableMoveColumn` and `tableRemoveRow` in a table that has another table in its last cell.
  - Fix `tableRemoveRow` losing a merged cell that reaches below the removed row.
  - Fix pasting cells into a table with a span that reaches past its edge.
  - Fix `tableResize` with `rowIndex`, which did nothing.
  - Fix `tableSplit` leaving holes when it divides a merged cell, and refuse it with `'locked'` in a locked row.
  - Return `false` from `tableMoveRow` and `tableMoveColumn` when a merged cell holds the row or column in place, and from `tableCanSortColumn` for a column that does not exist.
  - Remove `cellNode`, `cellPhysCols`, `cellRectOf`, `expandCellPair`, `forEachCellInRect`, `ordinalAtPhysical`, `rowStartOrds` and the static `compute` from `TableMap`. **Migration:** Use `TableMap.get` in place of `TableMap.compute`, and read cells from the grid:
    ```ts
    const grid = openTableGrid(editor, tableKey);
    const cell = grid?.cell(row, column);
    ```

- [`baeea7c`](https://github.com/udecode/plate/commit/baeea7c5c567e238cc3a046fc4d32a062db3acd6) by [@zbeyens](https://github.com/zbeyens) –

  - Replace the table hooks of `platejs/table/react` with `useTableSurface()`, which takes no arguments and gives the handles, insert buttons, resizing and menus of one table at a time. Remove `useTableControls`, `useTableResize`, `useTableActiveOverlay`, `useTableSplitCell`, `useTableToolbarDismissal`, `useHasTables`, `schedulePassiveTableSync`, the `useSurface*` hooks and their types **Migration:** Reinstall `@plate/table` and `@plate/table-toolbar-button`. In controls of your own, spread the props for each axis and place them with the styles:

    ```tsx
    const { controls, resize } = useTableSurface();

    return (
      <div {...controls.column.resize} style={resize.column ?? undefined} />
    );
    ```

  - Pass the table and the number of selected cells to `useTableFloatingToolbar(table, cellCount)`, which also dismisses the toolbar
  - Resize columns without a render or an edit until the pointer lets go, as one undo step
  - Fix the drag of rows and columns in a table with merged cells, which did nothing or moved another column. Rows and columns that a merged cell holds together now move as one
  - Fix the copy of some cells of a table, which put the whole table on the clipboard
  - Move the header rows into the `<thead>` when you turn on "Repeat header on pages" in an open document
  - Fix cut and paste in a read-only `PlateView`, which changed the selected cells of an editable view of the same document
  - Fix the first resize of a table with only some column widths, which replaced the widths it had
  - Fix the line of a column resize in a table with `layout: 'wide'`, which was away from the pointer
  - Hide the handles and insert buttons of rows and columns that `LockPlugin` keeps from that edit, and all controls in a preview of suggested changes

- [`2947859`](https://github.com/udecode/plate/commit/2947859c3f077975b218a280b99aa7404a456e74) by [@zbeyens](https://github.com/zbeyens) – Fix typing in a paragraph with no-break spaces, which replaced the text up to the next one and moved the caret there

## 54.0.0-beta.204

### Patch Changes

- [`d18e720`](https://github.com/udecode/plate/commit/d18e720a1dfe10733408cafb368e89f04433e320) by [@zbeyens](https://github.com/zbeyens) – Reduce the size of `HtmlPlugin`. Preserve formatting and word spacing when pasting HTML, and use `WordPastePlugin` for Word, Excel, Google Docs, Sheets and Notion clipboard data.

## 54.0.0-beta.203

### Patch Changes

- [`4bd9a83`](https://github.com/udecode/plate/commit/4bd9a8311cb05d562da51b31f2f88aed8210db85) by [@zbeyens](https://github.com/zbeyens) –

  - Add `DocSource`, `DocCatalog` and `readDocGraph` to `platejs/labs/workspace`, so an app describes its open documents and reads their links, backlinks and cycles
  - Take a `DocCatalog` in `createWorkspaceTransclusion`, a `DocSource` in `WorkspaceProvider`, and `{ importCold, readDocument }` in `openWorkspaceFilesystemBridge`
  - Remove `createWorkspace`, `openWorkspace`, `createWorkspaceBranch`, `createWorkspaceUndoManager`, `createWorkspaceCheckpoints`, `createLocalWorkspaceStore` and `createMultiBuffer` from `platejs/labs/workspace`, and `useWorkspace` and `useMultiBuffer` from `platejs/labs/workspace/react`
  - Remove the app-shell controllers and hooks from both entry points: document store, save queue, session, home, inbox, sidebar, panels, template gallery, export and version history
  - Remove `createServerWorkspace` from `platejs/labs/workspace/server`, and `searchWorkspace` from `platejs/labs/workspace/query`

  **Migration:** Pass the open documents of your app in place of a `Workspace`. Use `createHistoryCoordinator` from `platejs/history` for undo across documents:

  ```tsx
  import {
    createWorkspaceTransclusion,
    type DocCatalog,
  } from 'platejs/labs/workspace';
  import { WorkspaceProvider } from 'platejs/labs/workspace/react';

  const documents: DocCatalog = {
    editor: (id) => openEditors.get(id) ?? null,
    list: () => summaries,
    subscribe: (listener) => onDocumentChange(listener),
  };
  const transclusions = createWorkspaceTransclusion(documents);

  <WorkspaceProvider source={documents}>{children}</WorkspaceProvider>;
  ```

## 54.0.0-beta.202

### Patch Changes

- [`d25091c`](https://github.com/udecode/plate/commit/d25091c784ecfa840eeea09903d55af8ed32891c) by [@zbeyens](https://github.com/zbeyens) –

  - Keep paragraphs, list items, and table rows whole in the DOM when a page ends inside them, so typing, input methods, selection, find, and copy work across page ends
  - Add `pagedPrint` to `platejs/pagination/react`, which prints the pages of the screen with the same breaks, headers, footers, and footnotes

    **Migration:** Add it next to `PaginationPlugin`. Without it the browser prints the text without page furniture, on paper of the same size.

    ```tsx
    import { pagedPrint, PaginationPlugin } from 'platejs/pagination/react';

    const plugins = [PaginationPlugin, pagedPrint()];
    ```

  - Clip Copilot suggestions to the page that the caret is on
  - Add `pagedRows` for the `virtual` prop, `usePageOfPoint`, the `spread` prop of `PaginationContent`, and `spreadKeys` for Up and Down between pages side by side to `platejs/pagination/react`, and `pageOfPoint` and `rectOf` to the page layout
  - Add `host`, the element of the view, to what `decorate` gets in `decorationFacet`
  - Add `meta()` to the document of an editor state, which reads the `meta` of the document without building its JSON
  - Move page chrome to `platejs/page-chrome`

    **Migration:** Import watermarks, line numbers, captions, cross-references, section breaks, and `compilePageChromeBrowserPrintCss` from there:

    ```tsx
    import { indexPageChromeDocument } from 'platejs/page-chrome';
    import { pageSettingsCodec } from 'platejs/pagination';
    ```

  - Mark a table row that starts a page with `data-page-top` and `--page-space`, in place of the spacer rows with `data-editor-page-gap-row` and `data-editor-page-break-start`

    **Migration:** Start the borders and fills of your own cells below the space:

    ```tsx
    <td className="relative group-data-page-top/row:[--page-space:inherit] before:absolute before:top-(--page-space)" />
    ```

  - Remove `PaginationSurface`, `useRunningMarker`, `paginationEnsureSettled`, `paginationGetPageGap`, and `useResolvedEditableRef`, the `flow`, `budget`, and `renderFootnotes` props of `PaginationContent`, and the `editableRef` argument of the page hooks

    **Migration:** Use `PaginationContent`. Read running markers with `useLayoutIntrospector()?.getRunningMarker(pageIndex, kind)`. The page hooks follow the pages around them, or the editor in the nearest `EditorRoot`.

  - Remove `compilePageChromePrintHtml`, `compilePageChromeToTypst`, `computeStructuralLineNumberSeal`, `resolveEffectivePageSections`, and the `includeSuppressed` option of `extractVisiblePlainText`

    **Migration:** Print the pages of the editor with the browser.

  - Fix page margins above 400px printing as 400px
  - Remove the page solver, the block height estimates, and the footnote host registry from `platejs/pagination` and `platejs/footnote`; pages measure the text, and `FootnotePlugin` places its notes by itself
  - Replace the flow index of `paginationFlowSource` with rules that read one node: `cites`, `holds`, `keepWithNext`, and `markers`

## 54.0.0-beta.201

### Patch Changes

- [`1b4a57a`](https://github.com/udecode/plate/commit/1b4a57a033833162bc66e04a8449c1c2a89b697d) by [@zbeyens](https://github.com/zbeyens) –

  - Unify `platejs/database` onto one `RecordSource` core (`createDocRecordSource`, `createExternalRecordSource`, `createMemoryRecordSource`), one `DatabasePlugin` (removing the duplicate `platejs/database/react` plugin override), columnar `createViews` / `useDatabaseView`, exact decimal aggregates, and per-row `orderToken` move safety
  - Add pending-action reservations (`reserve`) to `createHistoryCoordinator` in `platejs/history`, replacing `databaseHistory`
  - Enforce non-empty branded `DatabaseId` in `databaseInsert` and transaction record budgets via `DatabasePlugin`

  **Migration:** Import `DatabasePlugin` from `platejs/database` and wrap database views in `<DatabaseProvider host={host}>` from `platejs/database/react`:

  ```tsx
  import { DatabasePlugin } from 'platejs/database';
  import { DatabaseProvider } from 'platejs/database/react';
  ```

- [`c88da1b`](https://github.com/udecode/plate/commit/c88da1b521cf15cdb839f3334a3e2ea74bff6681) by [@zbeyens](https://github.com/zbeyens) – Eliminate O(N) record-bucket scans, table-export walks, and repeated value reads on large documents

## 54.0.0-beta.200

### Patch Changes

- [`8bf84f3`](https://github.com/udecode/plate/commit/8bf84f324d9cb97b4effa533bcac6008343f2234) by [@zbeyens](https://github.com/zbeyens) – Validate media and link `url` properties against their role policies in plugin schemas and reject foreign non-image `blob:` and `data:image/` URLs when parsing untrusted clipboard slices.

- [`52c7bfc`](https://github.com/udecode/plate/commit/52c7bfc62b2ed856d7d8d45e29f108ae2a0f7464) by [@zbeyens](https://github.com/zbeyens) –
  - Close `suggest` connections, and `edit` connections with `decide: false`, with the reason `redacted` while `projectRead` leaves out anything in the document or in the edits since the last checkpoint
  - Refuse an edit from such a connection with the code `redacted` when `projectRead` leaves out something in it
  - Blank the text that was deleted before the last checkpoint when such a connection loads the document
  - Give `comment` connections the `projectRead` projection instead of the document
  - Send `read` and `comment` connections their projection again after a Durable Object wakes up
  - Send presence only among connections that have the same document, and give each projection a random epoch that does not contain its key
  - Hide the carets and selections of clients on an older version, which do not say which document they are in
  - Give a document that `migrate` rewrites a new epoch, also when `epoch` is set
  - Fix `doc.locate` finding text for an anchor from another room epoch; anchors saved in a synced room before this release return `wrong-session`, so find them again by their quote
  - Keep saved anchors valid when plugins are added or removed without a migration
  - Apply `allow` to the edits that `createRoom({ isCopy: true })` replays

## 54.0.0-beta.199

### Patch Changes

- [`1c6a55d`](https://github.com/udecode/plate/commit/1c6a55d1d1fc758de42a565af882e644e1d83317) by [@zbeyens](https://github.com/zbeyens) – Remove optional `fractional-indexing` peer dependency from `platejs/labs/board`

- [`63b47c2`](https://github.com/udecode/plate/commit/63b47c251c57acacdc487baf912228cc376f5605) by [@zbeyens](https://github.com/zbeyens) –
  - Add `useEditorView` for selectors that track the nodes and plugin state they read.
  - Add `createCommandRegistry` for menus, toolbars and MCP tools with shared command availability.
  - Add spatial drop targets, pointer dragging and external file drops to `platejs/dnd/react`.
  - Limit selector, document count, list numbering and lock checks to changed content on ordinary text edits.

## 54.0.0-beta.198

### Patch Changes

- [`0bc9c9e`](https://github.com/udecode/plate/commit/0bc9c9e48bee9911c18c3e6a43b71ad040fa9496) by [@zbeyens](https://github.com/zbeyens) –
  - Speed up mounting of large documents and tables, and of pages with many editors
  - Add `doc.blocks(range)` to read top-level blocks with their key, position, size and nested nodes
  - Add the `drawn` option to `mountEditor`: the element types that `portal` is called for (all of them by default)
  - Fix inserting text that has a mark named `open` or `close`

## 54.0.0-beta.197

### Patch Changes

- [`e24217f`](https://github.com/udecode/plate/commit/e24217f53630898b84398b7c25a056a8923c01b7) by [@zbeyens](https://github.com/zbeyens) –

  - Default `Rule.scope` to `'dirty'` so correction rules skip clean updates; pass `scope: 'document'` on rules that scan the whole document
  - Add `firstBlock`, `lastBlock`, `visitBlocks`, and `doc.records(collection)`, freeze plugin options and refuse getters in them, and drop `Session.subscribe(_, since)`
  - Paint non-active `FindPlugin` matches via `CSS.highlights` (`::highlight(editor-search)`), keep `data-find-match` / `data-find-active` on the active match and `<mark>` fallbacks, and bound local undo/keystroke memory growth

- [`39d45b2`](https://github.com/udecode/plate/commit/39d45b259f20c6f24f2c8107329f9673bd9944d2) by [@zbeyens](https://github.com/zbeyens) – Expose contribution facet hooks for authored review guards, active comment overlays, table cell selection, and plugin slash actions so copied editor hosts avoid eager cross-domain imports

- [`bf945d8`](https://github.com/udecode/plate/commit/bf945d8ed89ee06c1a3b975407062b68529e5ac1) by [@zbeyens](https://github.com/zbeyens) –

  - Pass `virtual()` from `platejs/dom` to the `virtual` prop of `PlateView` and `mountEditor`, so apps without it no longer bundle the virtualizer

    **Migration:** Wrap the policy:

    ```tsx
    import { virtual } from 'platejs/dom';

    <PlateView virtual={virtual({ estimate: 32, overscan: 4 })} />;
    ```

  - Add `nativeFind`, `deepLinks`, `dragScroll`, `itemPositions`, `gridPositions`, `headingOutline`, and `announceViewportJump` to `platejs/dom` for blocks that a virtual view keeps off the page
  - Add `multiCursor` to `platejs/dom` for `Alt` + click carets with an edit, a copy, and a paste at each one
  - Keep the scroll position of a virtual view when it prints

## 54.0.0-beta.196

### Patch Changes

- [`3e4f8ff`](https://github.com/udecode/plate/commit/3e4f8ff6f19ee1b6c359cba983a5ed9d2e19f4be) by [@zbeyens](https://github.com/zbeyens) – Fix `serializeMarkdownPreservingSpans` returning stale span fidelity and offsets when an adjacent edit changes how an untouched neighbor block parses.

## 54.0.0-beta.195

### Patch Changes

- [`cc35a2f`](https://github.com/udecode/plate/commit/cc35a2fb672660c53e18c53147a51d334c5dd5ec) by [@felixfeng33](https://github.com/felixfeng33) –

  - Add `insertTrigger` option to `openComboboxTrigger` so button-triggered menus open without inserting literal trigger text
  - Hide empty block placeholders while an active combobox is open on the focused empty block

- [`7fa57ca`](https://github.com/udecode/plate/commit/7fa57ca61d44d9fcb7009e824d84b0557aebd779) by [@zbeyens](https://github.com/zbeyens) –

  - Keep native browser typing and combobox triggers active through DOM commit ticks so slash menus and input rules fire reliably
  - Hydrate `AuthoredPlugin.configure({ saved })` before `mount()` when `authoredEditor(editor)` reads during React render
  - Preserve marks and visible link text when `LinkRules.autolink` wraps typed URLs
  - Resolve nested draggable blocks in keyboard move commands instead of assuming top-level depth
  - Accept an optional `viewEditor` prop on `WorkspaceEditorShell` so hosted workspaces can pass `authoredEditor(editor)` to `EditorRoot` while keeping sync and save hooks on the base editor

- [`7dffa35`](https://github.com/udecode/plate/commit/7dffa35c823dec62763f17c94b5d52b9c81560d6) by [@zbeyens](https://github.com/zbeyens) – Fix astral Unicode symbol flanking in Markdown serialization on Node 26, accept lazy `children` getters in `migrateDocument`, and decouple `openEditor` from `platejs/sync`.

- [`6ca218b`](https://github.com/udecode/plate/commit/6ca218b80147eb6ef6441f84a67f038308b06b79) by [@zbeyens](https://github.com/zbeyens) – Resolve `GridSelection` endpoints from `anchorCellPath` and `focusCellPath` in table transactions so merges and axis edits under `rowSpan` cells use the logical grid rectangle.

- [`ece7ea4`](https://github.com/udecode/plate/commit/ece7ea4c956b8d596e3197b467e87e1bc775ff1f) by [@zbeyens](https://github.com/zbeyens) – Deduplicate overlapping same-rule guardrail phrase matches so longest match wins cleanly

- [`a3d5a66`](https://github.com/udecode/plate/commit/a3d5a6612bf34ccb9b4a1eef5ff28d06b6d45403) by [@zbeyens](https://github.com/zbeyens) – Reject trailing-dot hostnames in `evaluateUntrustedEgressUrl`, enforce tenant-scoped policies when tenant inputs are omitted in `doc-share`, and parse quoted, numeric, and standard privacy frontmatter keys in `inspectDocAudioMetaCloudSafe`.

- [`0d3d25a`](https://github.com/udecode/plate/commit/0d3d25aa717da8443d2a63d1da16cc0ca68bdb3a) by [@felixfeng33](https://github.com/felixfeng33) –

  - Add `PageBreakPlugin` and `pageBreakInsert` to `platejs/pagination` (and `platejs/pagination/react`) with `Mod+Enter`, single-press Backspace/Delete removal, HTML `break-after: page` round-trip, DOCX `<w:br w:type="page"/>` export/import round-trip, and zero-height paged solver placement without phantom blank pages
  - Add `columnGroupBreak` to `ColumnGroupPlugin` (`platejs`) and `columnBreakBefore` helpers (`pageFlowSetColumnBreakBefore`, `pageFlowColumnBreakBefore`) to `PageFlowPlugin`
  - Emit live `@media print` `@page` rules from standalone `PaginationPlugin` (`formatCssPageSize`, `formatPaginationPrintCss`, `printPageRule` prop on `PaginationContent`/`PaginationSurface`) across all 11 presets, orientation, and custom page dimensions
  - Fix `LockPlugin` edge-Enter escape inside locked table rows to hydrate a valid editable cell before setting selection

- [`3eeaf3f`](https://github.com/udecode/plate/commit/3eeaf3fa4da5814c8d11e2c2825c2739e21a7177) by [@felixfeng33](https://github.com/felixfeng33) – Suppress browser default print headers and footers in `compilePageChromeBrowserPrintCss` via empty `@page` margin-box rules, break split table rows before print page footnotes, and keep headings with following content in `@media print`.

- [`35f4b08`](https://github.com/udecode/plate/commit/35f4b0861f3088d6ffbd9096ffdbcd9ade07a6b1) by [@zbeyens](https://github.com/zbeyens) – Fix pagination split-block residual oscillation, cumulative multi-page drift, and one-frame line-wrap reflow shifts.

- [`3e9f5f0`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) by [@zbeyens](https://github.com/zbeyens) –

  - Check a pasted Plate slice against the schema, and read the HTML or text beside it when the slice does not fit
  - Drop script addresses, MDX source code, and review marks from a slice that another page wrote
  - Report what a slice loses as `ClipboardDiagnostic` in `readClipboardSlice` and `onPasteResult`

- [`3e9f5f0`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) by [@zbeyens](https://github.com/zbeyens) –

  - Read HTML by the same rules in the browser, on a server, and from the clipboard
  - Leave out a property that the schema does not allow on its block, such as an indent on a quote, with a warning, so that parsed content loads
  - Return an error for a mark without an HTML mapping under `lossPolicy: 'reject'`; pass `{ lossPolicy: 'allow' }` to drop it with a warning
  - Keep tables and other content as they are when the page also holds a formula
  - Keep spaces and line endings under `white-space: break-spaces` and `white-space-collapse: preserve`
  - Read each line of a code block that the page shows as a table with line numbers
  - Fix the extra space after a word copied from an app on Windows
  - Fix elements with a content root, whose blocks appeared again in the text of the element
  - Keep the `title` of images, and the color of a table cell on the cell
  - Pass `has` and `report` to `prepareDocument` in HTML mappings
  - Report half of a UTF-16 surrogate pair as `html-malformed-text`, and remove the unused code `html-schema-repair`

- [`f4107dd`](https://github.com/udecode/plate/commit/f4107dd8bbfcf7ccb79e9999a2e047c2cf8c5841) by [@felixfeng33](https://github.com/felixfeng33) – Clear stale editable activeElement on iOS window blur so tapping the editor after dismissing the software keyboard reopens it on the first tap

- [`3e9f5f0`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) by [@zbeyens](https://github.com/zbeyens) – Fix documents that did not load again because a paste into a list, or a collapsible section that became a list item, gave an indent to a block that cannot have one

- [`ad8afca`](https://github.com/udecode/plate/commit/ad8afca493a6801591a53db8976a1d9f0f691598) by [@felixfeng33](https://github.com/felixfeng33) – Restore default mark selection affinity rules (`hard` on `CodePlugin` and `KbdPlugin`; `directional` on `StrikethroughPlugin`, `HighlightPlugin`, and `ScriptPlugin`) and wire affinity arrow navigation, boundary pinning, and edit guards through the DOM input engine.

- [`3e9f5f0`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) by [@zbeyens](https://github.com/zbeyens) –

  - Read and write Markdown without `unified`, `remark-parse`, `remark-stringify`, or another remark package
  - Add `syntax` to `MarkdownPlugin` to turn on GFM, math, emoji, CJK emphasis, and MDX
  - Add `processor` to `MarkdownPlugin` for a parser with your own tokenizers, and refuse remark plugins that bring a tokenizer in `remarkPlugins`
  - Keep comments, link definitions, and the lines around an edit as they are when you save a document into its Markdown source
  - Refuse a spread or an expression on a mapped MDX component under `lossPolicy: 'reject'` when the document cannot hold it, instead of dropping it or writing it as text
  - Refuse a mapped component property named `type` or `children`; use another name with `attributes`, such as `attributes: { tone: 'type' }`
  - Report half of a UTF-16 surrogate pair as `markdown-malformed-text`
  - Write `| --- |` below the header of a new table when `tablePipeAlign` is `false`
  - Apply the default `allowedSchemes` of `LinkPlugin` in conversions without an editor, and its configured list in Live Markdown
  - Require the optional peer `entities` to read Markdown outside a browser

  **Migration:** Replace the remark plugins that add syntax with `syntax`, and uninstall the remark packages that you no longer import:

  ```tsx
  import { get as getEmoji } from 'node-emoji';
  import { MarkdownPlugin } from 'platejs/markdown';

  MarkdownPlugin.configure({
    syntax: { cjk: true, emoji: getEmoji, gfm: true, math: true },
  });
  ```

  Pass a parser that runs your own tokenizers in `processor`:

  ```tsx
  import { MarkdownPlugin } from 'platejs/markdown';
  import remarkDirective from 'remark-directive';
  import remarkParse from 'remark-parse';
  import { unified } from 'unified';

  const remark = unified().use(remarkParse).use(remarkDirective).freeze();

  MarkdownPlugin.configure({
    processor: () => ({ parse: (source) => remark.parse(source) }),
  });
  ```

- [`6c5bab8`](https://github.com/udecode/plate/commit/6c5bab8626c6f53de6baa432d2c7c86fd9dbda2a) by [@zbeyens](https://github.com/zbeyens) – Migrate Plate v53 and Slate table rows without cells (such as rows covered by a `rowSpan`) into valid empty `tableRow` nodes instead of keeping bare placeholder text or adding phantom cells.

- [`3e9f5f0`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) by [@zbeyens](https://github.com/zbeyens) –

  - Report half of a UTF-16 surrogate pair as `malformed-text` in every importer of `platejs/migrations`
  - Return `diagnostics` from `migrateDocument` for text that U+FFFD had to repair

- [`6dc14fa`](https://github.com/udecode/plate/commit/6dc14fa70c119908bfe6be737ca023ec1082240c) by [@zbeyens](https://github.com/zbeyens) – Replace the legacy Slate bridge with the native document kernel, view, DOM mount, React hooks, and opt-in collaboration/review engine across all `platejs` subpaths

  - Run core editing, selection, history, virtualized viewport rendering, authored suggestions, comment threads, sync, HTML/Markdown/DOCX codecs, and static SSR directly on the native kernel without Slate or `plitejs` compatibility adapters
  - Split end-to-end room encryption into the opt-in `platejs/sync/e2ee` subpath so base `platejs/sync` stays minimal
  - Preserve isolating/void media blocks on HTML paste into non-empty paragraphs, keep static multi-id comment spans free of duplicate `data-comment-id` attributes, and keep `rowSpan` column placement accurate on table row removal
  - Keep the work of an edit to what it changed in long documents and large tables, compile the same plugins once for all editors on a page, and add `doc.splices(before, root)` to tell where the top blocks of two documents differ

- [`3e9f5f0`](https://github.com/udecode/plate/commit/3e9f5f0906fa343cd4492ef449b65b5395e97275) by [@zbeyens](https://github.com/zbeyens) – Fix `EditorStatic` in a React Server Component, which failed on a development server

- [`3c2c801`](https://github.com/udecode/plate/commit/3c2c801ea89fbb69066cb47223dacdeeb7b9f412) by [@zbeyens](https://github.com/zbeyens) –

  - Type `slotFacet` as `SlotComponent`, so an object literal in place of a component is a compile error **Migration:** Replace `provide(slotFacet, { component, name, pluginKey })` with `slotView` from `platejs/react`:
    ```tsx
    slotView('afterEditable', MentionCombobox);
    ```
  - Render Copilot ghost text in an overlay at the caret, outside the editable and hidden in print
  - Render only a page's own footnotes in `PagedFootnotesBand`, keep a selection and its edits in one footnote, and return `Escape` to the citation of that footnote
  - Draw table rows directly in the `<tbody>` that a table component puts its `children` in

- [`3f05138`](https://github.com/udecode/plate/commit/3f05138a8e900a7ba4bca8523be376293d02b783) by [@zbeyens](https://github.com/zbeyens) –

  - Replace `createEditorAgent` with `createEditorAI` and require an explicit `lens` option (`'allow-all'` or a visibility lens) on `createEditorAI`, `useEditorAI`, `AIPlugin`, and `CopilotPlugin`
  - Replace `AIPlugin` imperative actions with 7 verbs (`aiOpen`, `aiClose`, `aiStart`, `aiSet`, `aiFinish`, `aiAccept`, `aiReject`) and remove the `MarkdownPlugin` peer requirement from `CopilotPlugin`
  - Add `authoredPropose({ on })` proposal scoping and return a `'changed'` refusal from `authoredAccept` when intervening edits alter a suggestion's target text
  - Rehome non-editor agent engines from `platejs/ai/*` and `platejs/labs/ai/*` into 9 `platejs/agent/*` subpaths (`artifacts`, `canvas`, `memory`, `policy`, `prompt`, `react`, `research`, `runs`, `starter`)
  - Require `activeEditor` on `useWorkspaceAiSession` and remove `createSyncServerAgent` and `platejs/ai/blocks`
  - Preserve text of unsupported block types during Markdown import instead of dropping them

  **Migration:** Replace server-side `createSyncServerAgent` calls with an ephemeral `createEditor` + `SyncPlugin` peer over `loopbackTransport` using `createEditorAI`:

  ```ts
  import { createEditor } from 'platejs';
  import { createEditorAI } from 'platejs/ai';
  import { AuthoredPlugin } from 'platejs/authored';
  import { loopbackTransport, SyncPlugin } from 'platejs/sync';

  const peer = createEditor({
    plugins: [
      AuthoredPlugin,
      SyncPlugin.configure({
        room,
        transport: loopbackTransport(server, { token: 'ai-agent' }),
      }),
    ],
    userId: 'ai-agent',
  });
  const ai = createEditorAI(peer, {
    access: 'suggest',
    authorId: 'ai-agent',
    lens: 'allow-all',
  });
  ```

- [`cc20956`](https://github.com/udecode/plate/commit/cc20956fd5f1f47f0fe31b63dcf1443562450897) by [@zbeyens](https://github.com/zbeyens) – Forward server close codes and reasons in `SyncRoomHost`, defer idle `webSocketTransport` reconnects and token refreshes in hidden tabs, and apply bounded exponential backoff on rate-limit and service-unavailable retries

- [`6759f07`](https://github.com/udecode/plate/commit/6759f07cfc04bd8c5b117a42dc778becb911db22) by [@zbeyens](https://github.com/zbeyens) – Avoid per-cell table row scans in `readTableCellInfo` and `countTableLeadingHeaderRows` so static table rendering scales linearly with row count.

- [`6c7a48c`](https://github.com/udecode/plate/commit/6c7a48c50b49486215cade9d793d3d6666e7a6f0) by [@zbeyens](https://github.com/zbeyens) –
  - Add `doc.splices(before, root)` structural block diffing, `next(true)` subtree skipping on `doc.nodes`, `Grid.isPlain`, and optional `GridReader.type` cross-cell typing
  - Scope list, indent, table, and AI block normalization rules to dirty nodes, index local history runs, chunk large non-virtualized roots (`>= 1,000` blocks) for layout containment, and reuse unchanged nested view rows and compiled plugin graphs
  - Render headless table grid-selection DOM attributes directly from `TablePlugin`, speed up incremental `FindPlugin` scans and synchronous browser HTML paste, trim `platejs/html` boot payload, and remove `platejs/authored` static dependency from the table registry component

## 54.0.0-beta.194

### Patch Changes

- [`c15753c`](https://github.com/udecode/plate/commit/c15753c407a51eccb85b8ecdec365d1318eea78e) by [@zbeyens](https://github.com/zbeyens) – Fix direct-sliced table cell typing dropping alternating keystrokes and replace word-substitution preview translations with full-string presets and a custom-text notice

## 54.0.0-beta.193

### Patch Changes

- [`1c39243`](https://github.com/udecode/plate/commit/1c392439cf838d57b5f8a313b1f0caeea350a985) by [@felixfeng33](https://github.com/felixfeng33) – Ignore unsupported custom widget drags over void blocks in `handleDragOverTextRich` and clear void drop cursors in capture-phase `drop` and `dragend` listeners so child `stopPropagation()` cannot leave a stuck drop line.

- [`deee829`](https://github.com/udecode/plate/commit/deee829e3c6a0474b5ec1c97700f184c2c9325e5) by [@zbeyens](https://github.com/zbeyens) – Keep anchored ink marks attached when typing flush before a marked word

## 54.0.0-beta.192

### Patch Changes

- [`29cae86`](https://github.com/udecode/plate/commit/29cae86e9540aa152e3bb7d704138da5ed73fff9) by [@zbeyens](https://github.com/zbeyens) – Keep emoji and combining marks intact when comparing documents and proposing text changes. Copy block hunks so later edits to the source documents leave them unchanged.

## 54.0.0-beta.191

### Patch Changes

- [`baafbc1`](https://github.com/udecode/plate/commit/baafbc121151c560c2ffe78877187f492bf36c24) by [@felixfeng33](https://github.com/felixfeng33) – Fix `useDatabaseView().addNewRow` to generate 16-character base58 row IDs with `createDatabaseKey()` instead of non-base58 local keys rejected by `isDatabaseNewRowId`.

## 54.0.0-beta.190

### Patch Changes

- [`923614d`](https://github.com/udecode/plate/commit/923614d7e45f5757812e1e1a8e10798bef5fe1d8) by [@zbeyens](https://github.com/zbeyens) – Preserve document `records`, `meta`, and `roots` (including ink marks) across concurrent `LocalSyncPlugin` and `createLocalOplog` imports, and apply chosen values when resolving non-block local-sync conflicts.

## 54.0.0-beta.189

### Patch Changes

- [`62d2f25`](https://github.com/udecode/plate/commit/62d2f25e9c3096bb55b6a37fbc5524b3b9a7837e) by [@zbeyens](https://github.com/zbeyens) – Auto-flush online `LocalSyncPlugin` commits to storage and E2EE blind relays, skip redundant frame minting on clean flushes, and retain recent flushed ancestors to avoid false conflicts across multi-round offline merges.

## 54.0.0-beta.188

### Patch Changes

- [`e2b2a37`](https://github.com/udecode/plate/commit/e2b2a370b059ff0d3f491876aa373c14e218a483) by [@zbeyens](https://github.com/zbeyens) – Preserve theme colors in board PNG and SVG exports.

- [`e2b2a37`](https://github.com/udecode/plate/commit/e2b2a370b059ff0d3f491876aa373c14e218a483) by [@zbeyens](https://github.com/zbeyens) – Show each page and section break label once when formatting marks are visible.

- [`a681ef7`](https://github.com/udecode/plate/commit/a681ef70886a31f0129efaf03595b13d0fa90b6f) by [@zbeyens](https://github.com/zbeyens) –
  - Import `externalText` from `platejs/react/external-text` and pass `features={[externalText()]}` only to views that embed a text editor.
  - Pass `renderMathML: katex.renderToString` to `exportDocx` for native Word equations. Without a converter, Word equations contain the original TeX.
  - Add `AuthoredPlugin` alongside `WorkspacePlugin` for branch review.
  - Keep the drag and HTML plugins out of standalone uploads, the table plugin out of drag handles, and the React server renderer out of board exports.

## 54.0.0-beta.187

### Patch Changes

- [`67a170b`](https://github.com/udecode/plate/commit/67a170bed8befd74bdd14a4a3df73a7460e23116) by [@zbeyens](https://github.com/zbeyens) – Export `UploadPlugin` and upload helpers from `platejs/upload` instead of root `platejs`, and resolve Bun runtime imports on `#dnd-platform` and `#html-platform` to server platform modules.

## 54.0.0-beta.186

### Patch Changes

- [`fe25157`](https://github.com/udecode/plate/commit/fe251576b36cb2387d9f0e2913425055e8eacef3) by [@zbeyens](https://github.com/zbeyens) – Wire `settleInput` and `subscribeTypedText` on mounted editors, prevent non-typing `beforeinput` paste/drop events from opening comboboxes, enforce `LockPolicyPort` vetoes, isolate multi-view and nested-editor combobox focus, and eliminate the extra mount re-render in `useCombobox`.

## 54.0.0-beta.185

### Patch Changes

- [`ed4c108`](https://github.com/udecode/plate/commit/ed4c1087486c5ad9cd32e1ebde49ee7f30fdf570) by [@zbeyens](https://github.com/zbeyens) –
  - Unify `CreateEditorOptions` across `platejs/core`, `platejs`, and `platejs/react` to one non-generic 10-key closed interface (`id`, `initialSelection`, `initialValue`, `lifecycleErrorSink`, `maxLength`, `plugins`, `readOnly`, `schema`, `unknownRecords`, `userId`) and refuse unknown own or inherited keys with a `TypeError` without invoking getters.
  - Remove unlisted `value`, `selection`, `history`, `session`, internal preset options, `EditorWithPlugins`, React `[key: string]: unknown`, and legacy React navigation-feedback switches from `createEditor` and `useCreateEditor`.
  - Preserve non-enumerable options and class `#private` getters, enforce single-read option extraction, resolve fallback default plugins after plugin `build()`, and apply document validation and persisted-envelope selection to callback `initialValue`.

## 54.0.0-beta.184

### Patch Changes

- [`450748a`](https://github.com/udecode/plate/commit/450748a6689a58c3e8b894760932a35a44bb1974) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `SpeculativeLane` transaction staging so lane-only transactions preserve document version and work under `stateFields: 'deny'` lenses, and record `baseValue` on `createBranch` for direct `commitBranch` conflict detection.
  - Enforce lens confinement and stable block identity across `aiDraftSession`, `writeProposal`, `inlineAIRequest`, `hasEditableAISelection`, `serializeAIEditContext`, `annotatePendingAuthoredBlocks`, and `readWorkspaceAiRecordRefs`; add `readLens` to `useWorkspaceAiSession`.
  - Make `applyAiBlockRefresh` verify `updateResult` and structural block equality, make Copilot type-ahead rollback-safe with `copilotStop` lane cleanup, and guard late `AIPlugin` stream writes after `aiSetError`.
  - Remove unused exports (`WorkspaceAiSessionStatus`, `EditorAgentCaretRect`, `EditorAgentCaretGeometry`, `AIDefinition`, `CopilotPluginState`, and `aiSetShowChanges` from `platejs/ai/react`; `EditorAgentTarget`, `EditorInkPassageMark`, and duplicate headless Copilot exports from `platejs/ai`).

- [`059f6bb`](https://github.com/udecode/plate/commit/059f6bbd130b6ab736156aad8e2cb846eac2d9de) by [@zbeyens](https://github.com/zbeyens) –

  - Fix cross-bucket shortcut priority ordering across `Mod`/`Ctrl`/`Meta` and space aliases, and align `pluginShortcuts` with `compileKeymap`
  - Gate `domEventFacet` handlers in `PlateView` and nested roots across `readOnly`, `AuthoredPlugin` preview views, and block-read-only lenses, and type `editOnlyFacet` policy keys
  - Fix `BaseCopilotPlugin` read-only event policy and `mouseDownCapture` dismissal, and fix nested-root `Mod+Shift+ArrowUp`/`ArrowDown` shortcut lookup casing
  - Short-circuit `BlockPlaceholderPlugin` selection and empty-block checks before querying the DOM for an editor placeholder
  - Default `formatShortcutLabel` platform via `usesAppleDOMHotkeys()` and render Apple keycap glyphs for arrows, Backspace, Delete, Escape, and Tab

- [`b073cfc`](https://github.com/udecode/plate/commit/b073cfcaa4e4197572ed26c64b967f6b2a0e8227) by [@zbeyens](https://github.com/zbeyens) – Fix `serializeHtml` default `lossPolicy: 'reject'`, single-pass server `parseHtml`, detached and server HTML table decoding (`firstElementChild`/`lastElementChild` and `tableRow`/`tableCell` schema detection), trimmed HTML attribute URLs, `htmlSerialize` authored projection fallback and list metadata diagnostics, and rich HTML clipboard paste `onPasteResult` reporting.

- [`cfae88d`](https://github.com/udecode/plate/commit/cfae88d07ec8d929491f6c71379322d85774dac5) by [@zbeyens](https://github.com/zbeyens) – Default named editor schemas (`id` and `version`) to `unknown: 'preserve'`, synthesize declared fallback blocks for `unknown: 'reject'` schemas without `paragraph`, expose `isolating` in `schema.getElementBehavior`, and pass `editor` to `unknownWidget` renderers.

## 54.0.0-beta.183

### Patch Changes

- [`76116be`](https://github.com/udecode/plate/commit/76116be6b4291f1e08fda10a0b70ff1d69fcac53) by [@zbeyens](https://github.com/zbeyens) – Isolate optional peer `parse5` strictly inside `platejs/html/server` so Next.js and SSR builds importing `platejs/html` succeed without installing `parse5`, and mint deterministic Markdown list IDs without `crypto.getRandomValues()` during SSR prerendering.

- [`de9a6dc`](https://github.com/udecode/plate/commit/de9a6dc2f2e36ba3ab34035f246ba3718da9b74f) by [@zbeyens](https://github.com/zbeyens) – Fix pagination layout passes to clear optimistic synthetic splits and re-solve when DOM line probing finds fewer than two lines.

## 54.0.0-beta.182

### Patch Changes

- [`12b3172`](https://github.com/udecode/plate/commit/12b3172d07ddcd16e6b463e8741abc22670ebfcb) by [@zbeyens](https://github.com/zbeyens) –

  - Enforce `maxErrorRatio` and `root` options in `relocateTextQuoteAnchor` and `relocateTextQuoteAnchorInNodes`, supporting bounded Levenshtein fuzzy recovery when `maxErrorRatio > 0` and strict fail-closed exact matching when `maxErrorRatio: 0`.
  - Implement `mapSelectionBookmark` over canonical `mapPoint` and preserve named `root` across `createSelectionBookmark`, `mapSelectionBookmark`, and `resolveSelectionBookmark`.
  - Return the final resolved location from `anchor.release()`.

- [`211b755`](https://github.com/udecode/plate/commit/211b755794502d9ed7a90d331c69d34fb6157d1c) by [@zbeyens](https://github.com/zbeyens) – Prevent `NodeSelectionDrag` marquee edge auto-scroll from scrolling opposite to the active vertical drag direction

- [`1f1297e`](https://github.com/udecode/plate/commit/1f1297eb14759c47966bdecb2ca4b9b72e4ee785) by [@zbeyens](https://github.com/zbeyens) – Fix `PaginationSurface` introspector equality so `startAt`, `showOnFirstPage`, and section page-number updates propagate to headers, footers, TOC, and cross-references

- [`218d403`](https://github.com/udecode/plate/commit/218d4035df900fa1df743ebff18e46b86ea65a6d) by [@zbeyens](https://github.com/zbeyens) – Fix virtualized paged editing past page 1, zoom measurement drift, scroll anchoring, and mounted-to-virtualized margin parity. Improve long-document pagination speed with uniform line-grid probing, DOM-free split caches, and synchronous exclusion re-projection on slot mount. Fix split table row inflation, multi-paragraph cell splits, footnote-overlap checks in tables and multi-column layouts, section header/footer inheritance, and DOCX list import after consecutive page breaks.

- [`becb3fe`](https://github.com/udecode/plate/commit/becb3fe174fd2cab02ca5c88a94490ffa5403bb2) by [@zbeyens](https://github.com/zbeyens) –
  - Remove unused `defineFacetSlot`, `FacetSlot`, `FacetPrecedence`, `EditorStateRecordsApi`, `EditorTransactionRecordsApi`, and `EditorTransactionSpecBuilder` exports from `platejs` and `platejs/core` (use `defineFacet` and `definePluginCompartment`).
  - Forward `policy` (`history`, `tags`, `origin`) and preserve selection in `useSetStateField`, and scope `useStateFieldValue` per field key via `commit.dirtyStateKeys` (covering shared, local persisted, and local runtime state fields).
  - Enforce `tx.setField` no-op suppression, mutable value clone isolation, `history: 'ignore'` filtering, `persist.version` validation, and `defineLens({ stateFields })` confinement across `shared-state` and local runtime state fields.

## 54.0.0-beta.181

### Patch Changes

- [`84edcc8`](https://github.com/udecode/plate/commit/84edcc848e1cd3cf32770dfc1fa2dba40c299239) by [@zbeyens](https://github.com/zbeyens) –

  - Sanitize page `orientation` in print HTML/CSS compilation, guard Typst preset lookups with `Object.hasOwn`, and honor `continuous` section breaks and `[data-editor-page-section]` page-number resets in print CSS
  - Fix `linkHeaderToPrevious` / `linkFooterToPrevious` inheritance and unlinked suppression across `projectPageSections`, `resolvePageHeaderFooterRoots`, and DOCX export, export all 11 paper presets and header/footer margins to OOXML twips, and preserve leading, mid-paragraph, and trailing `<w:br w:type="page"/>` breaks on DOCX import
  - Default `pageFlowWidowControl` to `true`, preserve `originTextOffset` and `b.flow` hints in `resolveFlowSource`, default omitted commit `step.root` to `'main'`, compare full page/section/column fields in pagination snapshot equality, and keep `paginationSetPage` undoable and `readOnly`-safe
  - Fix pinned-header oversized `cantSplit` table row overflow, continuation-page table footnote leakage, `Δp != 0` checkpoint `cellSplits` and `sectionPageIndex` shifts, `keepWithNext` before explicit breaks, and multi-column footnote definition suppression; switch footnote checkpoints to O(1) prefix counts, add scalar `syntheticLineHeight` uniform line grids, unbiased height calibration, bounded `stopAfterBlockIndex`, lazy O(1) introspector, and zero-copy dense `BlockPlacer`

- [`3d067ee`](https://github.com/udecode/plate/commit/3d067eefa159e9564c1a2261169eb24574e29eb5) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `platejs` root runtime `dependencies` (inline WebCrypto `nanoid`; move `fractional-indexing`, `parse5`, `perfect-freehand`, and `unified` to optional `peerDependencies`)
  - Split local oplog, Eg-walker, and mesh helpers out of `platejs/sync` into `platejs/sync/local`, and move E2EE runtime helpers to `platejs/e2ee-vault`
  - Decouple `platejs/ai` from `perfect-freehand` via `INK_AGENT_PORT`, harden base64url/UTF-8 E2EE validation, and expose headless `decide`, `disconnect`, `recover`, and `restart` on `SyncPlugin`

- [`3b73e7a`](https://github.com/udecode/plate/commit/3b73e7a2373aa8f3b82be4b2feaad11618b115bb) by [@zbeyens](https://github.com/zbeyens) –
  - Curate `platejs` exports into 48 stable subpaths and 38 `platejs/labs/*` subpaths while keeping `platejs/database`, `platejs/lock`, and `platejs/diff` stable
  - Fold 18 thin feature subpaths into `platejs`, `platejs/react`, `platejs/markdown`, and `platejs/authored`
  - Update `platejs` package metadata and README for the curated v54 entrypoints

## 54.0.0-beta.180

### Patch Changes

- [`24f9ff8`](https://github.com/udecode/plate/commit/24f9ff801c0cd5c4fbb61977a8078b72e7b74f3f) by [@zbeyens](https://github.com/zbeyens) – Fix border schema root rules, property validation kind hints, `nodesSplit` location typing, and teardown surface reads during `editor.destroy()`.

- [`030dd8d`](https://github.com/udecode/plate/commit/030dd8d9fc041ebf2ba1faf05d8ef050bc6c9225) by [@zbeyens](https://github.com/zbeyens) – Fix transaction key persistence for live nodes, first-tx view caret actor tracking, unkeyed `injectFacet` rendering across prototype-cloned blocks, and `BlindRelayRoomHost` payload validation and delete error wording

- [`38e69f1`](https://github.com/udecode/plate/commit/38e69f1ff23848d19536de38a4afe01c2cdc9d48) by [@zbeyens](https://github.com/zbeyens) – Fix persistent `CountOrderTree` index/id-map invalidation across dry-runs and rollbacks, plain-text leaf inject classification, `initialSelection: null` handling, single-write runtime style patching on virtual slots, and live `scrollContainer` resolution in `mountEditor`.

- [`09183e2`](https://github.com/udecode/plate/commit/09183e21703882fd531b0671c1e4f09412837440) by [@zbeyens](https://github.com/zbeyens) – Fix schema validation rejecting `blockContent: false` elements allowed by named, owned, or custom root rules.

- [`1642e0d`](https://github.com/udecode/plate/commit/1642e0d3ef3016c1ed4071e7f423a28ef2851e34) by [@zbeyens](https://github.com/zbeyens) – Batch multi-line plain-text pastes into one paragraph-insert transaction step instead of splitting per line

- [`ffc1ef0`](https://github.com/udecode/plate/commit/ffc1ef0e2d647654ff23e71072cb26dfba6556f4) by [@zbeyens](https://github.com/zbeyens) – Keep `historySnapshot(editor).pending` reference stable across reads in linear, sync, and bare editors.

## 54.0.0-beta.179

## 54.0.0-beta.178

### Patch Changes

- [`9c35eae`](https://github.com/udecode/plate/commit/9c35eae123105fc2e012dc0d8c44180be6ceea46) by [@zbeyens](https://github.com/zbeyens) – Fix `CopilotPlugin` type-ahead dismissing active suggestions when `AuthoredPlugin` or another read-projection capability wraps transactions.

- [`1545b78`](https://github.com/udecode/plate/commit/1545b786998225452c59ad06ebe5650baafc61aa) by [@zbeyens](https://github.com/zbeyens) –

  - Export `useInlineAIController` from `platejs/ai/react` to own inline Ask AI request context, streaming previews, read-only fencing, follow-up refinement, and transport abort settlement.
  - Export headless AI Block runtime utilities (`listAiBlockHeadingSections`, `collectAiBlockSections`, `computeAiBlockSourceHash`, `readAiBlockSourceRecord`, `setAiBlockSourceStorage`, `clearAiBlockSourceRecords`, `subscribeAiBlockSourceRecords`, `getAiBlockRefreshChanges`, `applyAiBlockRefresh`, `refreshAiBlock`) from `platejs/ai`, and remove `BaseAiBlockKit` from `platejs/ai`.
  - Make `executeApprovedTool` optional on `WorkspaceAiSessionClient` and `ExecuteWorkspaceAiToolProposalOptions`, and preserve edited `draftThread` messages across functional `setThreads` updates in `useWorkspaceAiSession`.
  - Enforce `SpeculativeLane` transaction session ownership, `onConflict` (`'abort'` / `'remap'`), aborted-tx lane retirement, displaced-lane retirement, and swapped/destroyed owner pruning in `platejs/core`.

- [`b416826`](https://github.com/udecode/plate/commit/b416826badf22bab7f00d69fa073f38ecd210c18) by [@zbeyens](https://github.com/zbeyens) – Consolidate headless testing, hyperscript fixtures, schema arbitraries, and browser inspection into `platejs/test` and remove `platejs/testing` and `platejs/hyperscript`

## 54.0.0-beta.177

### Patch Changes

- [`d6345d8`](https://github.com/udecode/plate/commit/d6345d86cef04cef706f238eec6640a8131a8aa1) by [@zbeyens](https://github.com/zbeyens) – Remove unused `deserializeMarkdown`, standalone `createMarkdownStream`, and 1-argument `serializeMarkdown(nodes)` overload from `platejs/markdown`; pass `{ plugins }` or an `Editor` instance to `parseMarkdown` and `serializeMarkdown`.

- [`962617e`](https://github.com/udecode/plate/commit/962617e68d60a1f737a0482f448d7a6ead314932) by [@zbeyens](https://github.com/zbeyens) – Preserve exact comment anchor ranges across text-node merges during `migrateDocument` and `migrateV54`, and implement `SyncStorage` on `postgresStorage()` so it plugs directly into `createSyncServer({ storage })`.

## 54.0.0-beta.176

### Patch Changes

- [`b7c068a`](https://github.com/udecode/plate/commit/b7c068ab885ffe25ea9b44e55eff38cce52a1a8a) by [@zbeyens](https://github.com/zbeyens) –

  - Export headless `BaseCopilotPlugin`, `BaseAiBlockPlugin`, and `BaseLiveBlockPlugin` (plus `createBaseLiveBlockPlugin`, `insertLiveBlock`, `liveBlockDocStateSet`, `liveBlockSessionStateSet`, `liveBlockToolSchema`, `createLiveBlockAgentAdapter`, and `liveBlockAgentAdapter`) from `platejs/ai`.
  - Replace no-op `SpeculativeLane` stubs in `platejs/core` with a transaction-isolated, session-scoped speculative lane registry and simplify `useSpeculativeLane` / `useSpeculativeLanes` in `platejs/store/react`.
  - Remove unused headless `AIPlugin` and legacy `ai*` exports from `platejs/ai`, remove `WEB_MCP_TOOL_REGISTRY`, `getRegisteredWebMCPTools`, `copilotIsSuggested`, `getSuggestionPlainText`, and `aiExportContextMarkdown` from `platejs/ai/react`, and replace `export * from './ai-contracts'` with explicit exports.
  - Enforce `LockPolicyPort` locks on lens views across `aiDraftSession`, `editorAgentEdit`, and `BaseCopilotPlugin`.
  - Fix `diffDocumentBlocks` to use monotone weighted LCS over exact matches and unique block IDs so cross-boundary edits emit separate deletes and inserts.
  - Dispose headless `BaseCopilotPlugin` timers, in-flight completions, lanes, and subscriptions on `editor.destroy()`.
  - Fix `authoredWithdraw` not to record a settled `authored-verdicts` entry so re-proposed tracked changes retain authored review marks.

- [`9a79b56`](https://github.com/udecode/plate/commit/9a79b567f7fdc5ba4a32bd5a10deb4333e386ff0) by [@zbeyens](https://github.com/zbeyens) – Prefer record display fields (`title`, `name`, `task`, `item`) before `file.name` in `resolveRowLabel` so timeline, calendar, and gallery projections show record titles instead of raw file slugs.

## 54.0.0-beta.175

### Patch Changes

- [`27f3fb0`](https://github.com/udecode/plate/commit/27f3fb017e26469c18c3e25dd604a2c46439647d) by [@zbeyens](https://github.com/zbeyens) – Collapse fragmented sentence rewrites into one whole-sentence deletion and insertion in `diffWords` and shift leading boundary whitespace off edited spans to prevent wrapped line slivers.

- [`a6213d5`](https://github.com/udecode/plate/commit/a6213d57d77471ee806e4b1c0585a2445dfaee39) by [@zbeyens](https://github.com/zbeyens) – Normalize `sqliteStorage.entries()` in `platejs/sync/cloudflare` with `canonicalAuditChange` so audit reconciliation and compaction digests match `onAdmit` across Durable Object cold restarts

## 54.0.0-beta.174

### Patch Changes

- [`b3a21ef`](https://github.com/udecode/plate/commit/b3a21ef4c170d9fddbafc313997cab9f87985fde) by [@zbeyens](https://github.com/zbeyens) – Snap `scrollTargetIntoView` away from the clipped edge so subpixel layout coordinates do not stay clipped after integer `scrollTop` quantization

## 54.0.0-beta.173

### Patch Changes

- [`219a748`](https://github.com/udecode/plate/commit/219a748932eaf0720139d2ed55566d9fb7b07a87) by [@zbeyens](https://github.com/zbeyens) – Match rendered `inkImages` passage previews to the live DOM styles for inline void chips and authored suggestions, and order suggest-mode range replacements as deletion before insertion in `editor_edit`.

## 54.0.0-beta.172

### Patch Changes

- [`f845b19`](https://github.com/udecode/plate/commit/f845b19c80122ec8c59a8f6e0425950f62c5933d) by [@zbeyens](https://github.com/zbeyens) –
  - Cut `platejs/docx/import` and `platejs/docx/export` bundle sizes by over 50% by removing barrel leaks and unifying `WordPastePlugin` onto `HtmlPlugin` and a shared ZIP/CRC-32 layer
  - Harden `WordPastePlugin` against cross-origin and control-character `blob:` URLs, CSS `url()` table injections, unsafe `V:IMAGEDATA` sources, and unbounded RTF/DOM inputs while honoring custom plugin HTML codecs, `<pre>` code blocks, and CSS color/background resets
  - Fix DOCX import/export XML NCName and declaration validation, case-insensitive OPC part lookups, `blob:sha256` URIs, `customXml` review-record verification, header/footer error propagation, comment/footnote table shading, `table.colSizes`, mention/footnote mappings, deterministic media filenames, and ID seeding

## 54.0.0-beta.171

### Patch Changes

- [`da00095`](https://github.com/udecode/plate/commit/da000953a19008f450eae37df7b82b42fe6c5c6d) by [@zbeyens](https://github.com/zbeyens) –

  - Fix focus detection in closed Shadow DOM hosts, nested controls, and custom caret overlays
  - Fix owned block-void widget content classification inside foreign widget surfaces
  - Preserve pagination page gaps and virtualized block positioning across DOM redraws and selection highlight changes
  - Fix cross-realm pointer drag checks and multi-root decorator refresh targeting

- [`273e6c7`](https://github.com/udecode/plate/commit/273e6c76e3eb340d02048fcf2d6bf909c8b763d8) by [@zbeyens](https://github.com/zbeyens) –
  - Enforce `access: 'none'` grants in `syncDecide` and prevent `suggest` actions from overwriting document prose via `previewDocuments` when step replay is unavailable.
  - Refresh stampless external-store snapshots on subscribe attachment, subscribe `usePageBox({ pageIndex: 'active' })` to selection changes, ignore unrelated sibling scroll events in `usePageBox`, preserve existing `EditorRoot` presentation bindings across sibling roots, and guard `useWorkspaceQuery` against stale async responses and circular or `BigInt` query specs.

## 54.0.0-beta.170

## 54.0.0-beta.169

### Patch Changes

- [`ff14d1c`](https://github.com/udecode/plate/commit/ff14d1c1edd5e1e1e332293effddeadc6aebec23) by [@zbeyens](https://github.com/zbeyens) – Add optional `targetText` phrase anchoring to `StarterInkStroke`

## 54.0.0-beta.168

### Patch Changes

- [`cdaf9ed`](https://github.com/udecode/plate/commit/cdaf9ed47cf0d048fc4d52a2e5d2f70e338c529d) by [@zbeyens](https://github.com/zbeyens) – Remove retired pre-54.0.0 public aliases and narrow leaky barrels:

  - Remove all `Base*Plugin`, `Base*PluginOptions`, `Base*PluginState`, `BaseLintOptions`, and `BaseUploadOptions` exports in favor of canonical `*Plugin`, `*PluginOptions`, `*PluginState`, `LintOptions`, and `UploadOptions` names (`UploadPlugin.configure({ dragDrop: false })` replaces `BaseUploadPlugin`).
  - Export headless `NonPrintingPlugin` and `NonPrintingPluginOptions` (plus its non-printing helpers) from the new `platejs/non-printing` subpath alongside `platejs/non-printing/react`. `FormatPainterPlugin` (browser/DOM-only) now lives solely in `platejs/react`.
  - Remove Slate-era `platejs/react` aliases (`EditorProvider`/`EditorProviderProps` -> `Plate`/`PlateProps`, `EditorController`/`EditorControllerProps` -> `EditorRoot`/`EditorRootProps`, React `EditorView`/`EditorViewProps` and `EditorContent`/`EditorContentProps` -> `PlateView`/`PlateViewProps`, `RenderElementProps`/`RenderUnknownElementProps`/`RenderVoidProps` -> `EditorElementProps`, `RenderLeafProps` -> `EditorLeafProps`, `RenderTextProps` -> `EditorTextProps`, and `RenderPlaceholderProps`). Core `type EditorView` on `platejs` and `platejs/core` is preserved.
  - Register the `platejs/lens` subpath and narrow `platejs`, `platejs/core`, and `platejs/dom` barrels to explicit public exports:
    - Move `HtmlPlugin`, `compileHtmlToNodes`, `htmlParse*`, `htmlSerialize`, `htmlDeserialize`, and all `Html*` diagnostic/parse/serialize types (`HtmlAuthoredProjectionDiagnostic`, `HtmlDiagnostic`, `HtmlDocumentParseResult`, `HtmlErrorDiagnostic`, `HtmlModelLocation`, `HtmlParseLimits`, `HtmlSerializeResult`, `HtmlSliceParseResult`, `HtmlSourceLocation`, `HtmlWarningDiagnostic`) to `platejs/html`.
    - Move `CollabHistoryPlugin` and replay types to `platejs/history`, all lens/sensitivity exports to `platejs/lens`, `SchemaPropertyKey`/`SchemaTarget` to `platejs/compiler`, and plugin points to `platejs/core`.
    - Rename `createEditorView` -> `createView`, `Slice` -> `ContentSlice`, `DecorationSourceObject` -> `DecorationSource`, `DocxImportInline` -> `DocxInline`, `CanTransaction` -> `EditorCanTransaction`, `EditorRuntimeCarrier` -> `Editor`, and `ReadElement` -> `ElementNode`.
    - Stop re-exporting internal HTML sanitizer/render helpers from `platejs` and `platejs/core` (`applyInjectsToSpec`, `defaultElementSpec`, `escapeHtml*`, `forEachInjectProp`, `render*ToHtml`, `sanitize*`, `serializeAttrs`, `serializeStyle`, etc.) and internal DOM reconciler/selection/controller plumbing from `platejs/dom` (`attachInputController`, `ChildTextIndex`, `createDomReconcilerCore`, `createDomScheduler`, `createForeignSurfaceRegistry`, `createLinearSlotView`, `dataTransferFormats`, `fromDOMPoint`, `parseHtmlElements`, `readDOMSelection*`, `reconcileCommitToDOM`, `toDOMPoint`, `writeDOMSelection*`, `SLOT_DIRTY_*`, etc.).

## 54.0.0-beta.167

### Patch Changes

- [`81233d2`](https://github.com/udecode/plate/commit/81233d2e483ac415efafbb0214befe0e147661da) by [@zbeyens](https://github.com/zbeyens) – Unify `platejs/react` on native `nodeView`, `markView`, `overlay`, `ViewFeature`, and `withReactExtensions`, and remove the legacy `toReactPlugin`, `registryWidgetAdapter`, `overlays`, and `EditorViewStages` React adapter APIs.

  **Migration:**

  - Replace `toReactPlugin(Base, { component })` and `.withComponent(Comp)` with `nodeView({ type, spec, component, hydrate })`, `markView({ mark, spec, component })`, or `.configure({ component })`.
  - Replace `toReactPlugin(Base, { slots, decorate, ... })` and legacy React `.configure({ slots, on, inject, render, editOnly, lifecycle })` overrides with `withReactExtensions(Base, () => [...])` and explicit facet providers (`provide(slotFacet, ...)`, `provide(injectFacet, ...)`, `provide(editOnlyFacet, ...)`, `provide(lifecycleFacet, ...)`, `keymap(...)`, `onEvent(...)`).
  - Replace `stages={[nestedRoots(), overlays()]}` and `EditorViewStages` with `features={[nestedRoots(), decorations()]}` and `EditorViewFeatures`. `decorations()` preserves external text/HTML drop handling (deduplicated with `DndPlugin`); use `externalDrop()` from `platejs/dnd/react` for standalone drop handling without `decorations()` or `DndPlugin`.
  - Replace `registryWidgetAdapter(...)` with `nodeViews(...)` when ad-hoc `components` maps or custom `externalTextLabels` are needed.

## 54.0.0-beta.166

### Patch Changes

- [`ce9584c`](https://github.com/udecode/plate/commit/ce9584c36cf92f84188fe0e8c9588a3894046c82) by [@zbeyens](https://github.com/zbeyens) – Preserve the board viewport center when the board container resizes

## 54.0.0-beta.165

### Patch Changes

- [`1dd58f2`](https://github.com/udecode/plate/commit/1dd58f2ddb9a2899d426b23e9a55b1ef687f8738) by [@zbeyens](https://github.com/zbeyens) – Synthesize `validationVersion: 1` for custom property validators in `platejs/compiler`, coalesce adjacent plain text leaves after mark stripping in `deleteExpandedTextRange`, strip disallowed element properties when `details` promotes a first child to `summary`, and place the caret at the first text leaf when `BaseLockPlugin` inserts a nested container block on `InsertBreak`.

## 54.0.0-beta.164

### Patch Changes

- [`a892209`](https://github.com/udecode/plate/commit/a8922098dfa1f1391f9dbe026ff74b9b178c5e90) by [@zbeyens](https://github.com/zbeyens) –
  - Hide viewport-culled widget hosts in `PlateView` and skip them in portal readiness checks so off-screen board shapes never leak unpositioned text at the board origin.
  - Subscribe `useEditorHistory` to editor view-state changes so `canUndo` and `canRedo` stay accurate after toggling `readOnly` on and off.

## 54.0.0-beta.163

### Patch Changes

- [`23f7a08`](https://github.com/udecode/plate/commit/23f7a08364c5f43e3a5b9719b28533d33304c4eb) by [@zbeyens](https://github.com/zbeyens) – Cancel browser text `dragstart` during desktop drag selection started outside an existing selection so press-and-hold delays do not hijack text selection into drag-and-drop

- [`f9cec78`](https://github.com/udecode/plate/commit/f9cec78d6e28878562b4203acb55821ece940bbc) by [@natamox](https://github.com/natamox) – Fix 6 kernel-law regressions across `columnGroup`, `deleteSlice`, `Delete({ at })`, and `authored` Suggesting mode (`authoredAcceptAll`/`authoredRejectAll`, expanded `breakInsert`, empty non-void heading classification).

## 54.0.0-beta.162

### Patch Changes

- [`325120d`](https://github.com/udecode/plate/commit/325120dd26e71ae8e795d5df1bde730be52d2d54) by [@zbeyens](https://github.com/zbeyens) –

  - Unify `isHotkey`, plugin shortcut dispatch, and `<CommandBar>` onto one realm-aware, AltGr-safe hotkey engine with strict platform `Mod+` isolation, typed-character priority over layout fallbacks, literal digit fallback, and narrow Apple `Cmd/Ctrl+Option+<letter>` fallback (preventing AZERTY `Cmd+W` and QWERTZ `Ctrl+Y` from misfiring `Mod+Z`)
  - Fix `CodeBlockPlugin.configure({ shortcuts })` so configured `toggle` keys override the default unbound binding
  - Remove unused `preventDefault` and `target` fields from `PluginShortcutSpec` and shortcut compilation

- [`d189165`](https://github.com/udecode/plate/commit/d1891650cc90c4ee8030a3aefdca3cfcf1ac0afa) by [@zbeyens](https://github.com/zbeyens) – Prevent decorator block refreshes from stealing focus from nested inputs and non-editable controls inside the editor

- [`1bca3cb`](https://github.com/udecode/plate/commit/1bca3cb2413baff74089549b2e9bb2ebd604ebaa) by [@zbeyens](https://github.com/zbeyens) – Preserve block `position` and `min-height` styles when reconciling an empty block that hosts a placeholder anchor so placeholders do not shift on the first keystroke

- [`0e5cb48`](https://github.com/udecode/plate/commit/0e5cb4844a6a1cb536304c09fdb043e84f6a83cc) by [@zbeyens](https://github.com/zbeyens) – Fix Safari selection highlight gaps when in-place decorator refreshes reveal new syntax spans inside an expanded selection

- [`ef201fe`](https://github.com/udecode/plate/commit/ef201fe8a83193abd96be62f693a5fe0a1702197) by [@zbeyens](https://github.com/zbeyens) – Fix Turkish dotted I (`i\u0307` / `İ`) hotkey matching and declare HTML rule fields on `CodecEntry`

## 54.0.0-beta.161

### Patch Changes

- [`92170b1`](https://github.com/udecode/plate/commit/92170b18d11b374c541492788ef6d0f9e97aca45) by [@zbeyens](https://github.com/zbeyens) –
  - Add `platejs/markdown/live` zero-remark subpath with `commands: false`, void-chip span isolation, bounded inline scanning, and incremental `isLiveMarkdownCodeContext`
  - Unify `<mention>` and `<cite>` wire codecs in `platejs/ai/prompt` with explicit `kind` support, XML entity unescaping, and `escapeSlotPlainText` tag-breakout protection
  - Fix `reducePromptQueue` idle `promote-next`, `inFlightSteer` overwrite guard, recovery item-cap retention, and `stopReachedRun` pause on `run-ended`, and add optional `maxChars` to `classifyPromptPaste`
  - Fix `PromptEditorPlugin` `ReplaceSlice` to preserve inline `promptCite` chips on copy/paste, remove the unused `prompt_chip` schema, and extend `PromptEditorPolicyPort` for `CopilotPlugin`
  - Export `getActiveCombobox` from `platejs/react` to inspect active combobox state without DOM queries

## 54.0.0-beta.160

### Patch Changes

- [`31c56dd`](https://github.com/udecode/plate/commit/31c56dd293f7c34a830f16463a44e5dc4b4b4c57) by [@zbeyens](https://github.com/zbeyens) – Fix `projectAuthoredDocument` to respect settled verdict outcomes in `records['authored-verdicts']` instead of concatenating deleted and inserted leaves, and prevent `authoredPropose` ID allocation from colliding with previously settled verdict IDs.

- [`697b0ab`](https://github.com/udecode/plate/commit/697b0abd6e10697b0814eac1d1cf009b7f20d694) by [@zbeyens](https://github.com/zbeyens) – Fix `NodeSelectionHighlight` keeping `position: relative` pinned on highlighted blocks across DOM and style updates.

## 54.0.0-beta.159

### Patch Changes

- [`effce3d`](https://github.com/udecode/plate/commit/effce3d16a9bab701a632e5dbec72be71cf25469) by [@zbeyens](https://github.com/zbeyens) – Enforce upfront option, limit, `lossPolicy`, and pending-suggestion `projection` validation across `parseHtml`, `serializeHtml`, and `serializePlainText`, and restore `lossPolicy: 'reject'` as the default for standalone `parseHtml`.

- [`8410f3c`](https://github.com/udecode/plate/commit/8410f3c6441219f4e351c87dff0282703b318f4e) by [@zbeyens](https://github.com/zbeyens) – Fix `ArrowDown` and `ArrowUp` in `LiveMarkdownPlugin` tables to move vertically by column and skip the hidden delimiter row

## 54.0.0-beta.158

### Patch Changes

- [`7dc4756`](https://github.com/udecode/plate/commit/7dc47562a0a8a69d67ed5daef117b7cdb0e7bc38) by [@zbeyens](https://github.com/zbeyens) – Add `setModelSelection` to `BrowserHandle` in `platejs/testing` to update or clear model selection without focusing the editable element.

## 54.0.0-beta.157

### Patch Changes

- [`394fa1d`](https://github.com/udecode/plate/commit/394fa1db63783809a156bd05b5fd3b21379f792d) by [@zbeyens](https://github.com/zbeyens) – Fix `toReactPlugin().configure()` slot precedence so newly added `wrapContent` slots preserve plugin registration order before later plugins with default slots.

## 54.0.0-beta.156

### Patch Changes

- [`5f558f8`](https://github.com/udecode/plate/commit/5f558f81e9e5850e547b377ec4cb1e855dbaa2c3) by [@zbeyens](https://github.com/zbeyens) – Fix `CodeBlockPlugin` `Shift+Tab` losing focus on unindented lines and `Enter` converting leading tab indentation to spaces.

- [`0fa16f0`](https://github.com/udecode/plate/commit/0fa16f086bbbd49f552bf0200b9e8ae68ec16d30) by [@zbeyens](https://github.com/zbeyens) – Mint fresh `fieldId` values when pasting fields via `ReplaceSlice`, including after cut

- [`522fbf6`](https://github.com/udecode/plate/commit/522fbf6e6ac8f7d98c3dee1e3b9e66846e69373c) by [@zbeyens](https://github.com/zbeyens) – Fix `BaseListPlugin` Tab/Shift+Tab scoping to list selections and fix `TabbablePlugin` void-selection Tab entry and editor-exit focus deferral

- [`4669356`](https://github.com/udecode/plate/commit/466935659cd2dd1f7ff134851031fc20f4a1423a) by [@zbeyens](https://github.com/zbeyens) –

  - Keep caret selection inside surviving cells after `tableRemoveRow` and `tableRemoveColumn` delete a single-cell target row or column.
  - Preserve every table row and cell when deleting a selection that crosses between outside text and a table cell.

- [`b305e1b`](https://github.com/udecode/plate/commit/b305e1bbef21f644f918ddaf390fb77c39e4819a) by [@zbeyens](https://github.com/zbeyens) – Fix `SyncPlugin` `isReadOnly()` and `beforeCommit` to enforce live `access: 'read'` grants while keeping selection updates usable.

## 54.0.0-beta.155

### Patch Changes

- [`1df6fc8`](https://github.com/udecode/plate/commit/1df6fc8f0faad7cfe3e1b0fbace0aceaa9e5afce) by [@zbeyens](https://github.com/zbeyens) –

  - Unify plugin authoring across `platejs` and `platejs/core` on `definePlugin({ key, options?, requires?, conflicts?, build })`, `Plugin`, `PluginNode`, `PluginHandle`, `PluginSpec`, `CompiledPlugins`, `compilePlugins`, `setPlugins`, `isPlugin`, and `createEditor({ plugins })`. Invalid plugin specs, unknown keys in `definePlugin()` or `.configure()`, non-plugin entries in `plugins`, non-array `build()` returns, and `createEditor({ extensions })` fail fast at runtime with a `TypeError`.
  - Remove legacy plugin, extension, and kit exports from `platejs` and `platejs/core`: `defineExtension`, `compileExtensions`, `isExtension`, `setExtensions`, `createKit`, `defineSurface`, `defineTxExtension`, `StandardSurfacesPlugin`, `isConfiguredPlugin`, `normalizePluginSpecInput`, `pluginNodeType`, `getPluginActivateSteps`, `getPluginExtendFns`, `getPluginLineage`, `getPluginParent`, `applyKitInjectsToSpec`, `mergeShortcutsMaps`, `reconfigureEditorPlugins`, `registerEditorAdmissionCheck`, `registerFormatCodecs`, `runNormalizedCommandMiddleware`, `withFullPluginHooks`, `assertCoreEnabled`, `isDescendantHandle`, `extractDualBundle`, `editorCommands`, and `editorReads`. Use `definePlugin`, `compilePlugins`, `setPlugins`, `isPlugin`, `applyInjectsToSpec`, `pluginElementType`, `pluginOptions`, `pluginShortcuts`, facets, and standalone commands instead.
  - Remove legacy node, path, point, range, and selection namespace bags (`NodeApi`, `ElementApi`, `TextApi`, `PathApi`, `PointApi`, `RangeApi`, `SelectionApi`) from `platejs` and `platejs/core`. Use standalone query and path helpers (`nodeGet`, `nodesFind`, `pathCompare`, `pathEquals`, `pointCompare`, `rangeIncludes`, `selectionGet`).
  - Remove `usePlugin` from `platejs/react`. Use `hasPlugin`, `pluginOptions`, `usePluginStore`, and `useViewStore` instead.
  - Remove legacy 45-field plugin definitions, 2-arg `definePlugin(name, spec)`, `.extend()`, the legacy `defineCommand(name, { build })` overload, `editor.api`, `editor.read`, `editor.plugin()`, `editor.commands`, and the `editor.update.<group>` method bag; reject removed v53 plugin keys in `toReactPlugin()` and `.configure()`. Use `editor.update(fn)`, `updateResult`, standalone query and transform functions, and `tx.run(Command, input)`.
  - Remove legacy plugin, extension, kit, and bag TypeScript types (`AnyPlugin`, `AnyPluginHandle`, `CompiledExtensions`, `CompiledKit`, `CompiledPluginEntry`, `ConfigureOptions`, `ConfiguredPlugin`, `CreateKitOptions`, `EditorApi`, `EditorDomApi`, `EditorRead`, `EditorReadView`, `EditorRuntimeMeta`, `EditorUpdateHelper`, `Extension`, `ExtensionHandle`, `ExtensionNode`, `ExtensionSpec`, `ExtractPluginApi`, `ExtractPluginCommands`, `ExtractPluginNode`, `ExtractPluginOptions`, `ExtractPluginState`, `PluginCapabilitiesInput`, `PluginCodecSpec`, `PluginConfigureExtras`, `PluginContext`, `PluginExtendResult`, `PluginHandleAccess`, `PluginInstanceAccess`, `ReactPluginExtendInput`, `ReadNodesHelper`, `ReadNodesOptions`, `ReadSelectionHelper`, `RootPluginCodecSpec`, `RootPluginFormatMap`, `RootPluginHandle`, `RootPluginRuleEntry`, `RootPluginSpecBase`, `RootPluginSpecInput`, `RootScope`, `RootTransaction`).
  - Export `createView` as the canonical view factory (`platejs`, `platejs/core`, `platejs/react`, and `platejs/authored/react`), `updateResult`, `rootEditor`, `canCommand`, `getEditorSelection`, `getPluginStore`, `getPluginViewStore`, `resetPluginStores`, `BlockquoteToggle`, `CodeBlockToggle`, `ListSet`, `recordSet`, `recordPatch`, `recordDelete`, `recordHas`, `joinKeepsPrefixOccupant`, and core facets and helpers (`nodeSchema`, `markSchema`, `propertySchema`, `recordSetSchema`, `schemaContribution`, `schemaFacet`, `keymap`, `keymapFacet`, `provide`, `override`, `defineFacet`, `facet`, `capabilityFacet`, `lifecycleFacet`, `commitListener`, `correctionFacet`, `invariantFacet`, `inputRuleFacet`, `formatFacet`, `htmlRule`, `markdownRule`, `docxRule`, `plainTextRule`, `dataTransferFormatFacet`, `decorationFacet`, `injectFacet`, `slotFacet`, `componentFacet`, `domElementSpecFacet`, `domLeafSpecFacet`, `domEventFacet`, `editingRuleFacet`, `editOnlyFacet`, `renderStaticFacet`, `pluginStoreFacet`, `contributionFacet`, `sliceExportFacet`, `sliceImportFacet`, `sliceLandingFacet`, `sliceRebaseFacet`, `gridReplaceFacet`, `nodeSelectableFacet`, `trailingBlockClickFacet`, `runReadHooks`) from `platejs` and `platejs/core`; export `defineStateField`, `defineEffect`, and the deprecated `createEditorView` alias from `platejs` (with `createEditorView` also on `platejs/react`).
  - Export `boardShapeInsert` from `platejs/board` and media insertion commands (`InsertImage`, `InsertVideo`, `InsertAudio`, `InsertFile`, `InsertMediaEmbed`, and `InsertMediaCommandInput`) from `platejs/media`.

- [`89ba24c`](https://github.com/udecode/plate/commit/89ba24c343003f3b85c9cf9e152225a3c607a1fc) by [@zbeyens](https://github.com/zbeyens) –

  - Add `Mod+Enter` shortcut in `BaseDetailsPlugin` summary to toggle disclosure open and closed
  - Guard `BaseCalloutPlugin` backward `Delete` unwrap and trailing empty `InsertBreak` exit against locked and schema-constrained parents
  - Fix `dateInsert` with an explicit `Point` target so the trailing spacer lands at `at`
  - Generalize `BaseEquationPlugin` backward `Delete` selection to work when block equations are nested inside containers
  - Avoid inserting a duplicate space in `referenceInsert` with `trailingSpace: true` when followed by an existing space

- [`3bb79f0`](https://github.com/udecode/plate/commit/3bb79f0df79e819e2bf25e38eb26c8e7c0f9596e) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `useDatabaseView` to filter and sort rows via `applyViewQuery` and seed new rows from active filter defaults via `defaultRowValuesForFilters`.
  - Fix table column handle drag reordering to delegate to `tableMoveColumn` so rows containing merged cells move in lockstep without corrupting column alignment.

- [`7190a1e`](https://github.com/udecode/plate/commit/7190a1e221da9921f08378b0e561d7dba800ef6d) by [@zbeyens](https://github.com/zbeyens) – Preserve `toReactPlugin` `.configure()` and `.withComponent()` overrides when the unconfigured plugin appears later in the same editor's `plugins` list.

- [`1619e9b`](https://github.com/udecode/plate/commit/1619e9bc0922fb0c99de1a60b93e7c9ef6415446) by [@zbeyens](https://github.com/zbeyens) – Restrict DOCX export `allowRemoteImages` fetches to public HTTP(S) destinations on standard ports with redirect-hop validation, DNS IP pinning in Node runtimes, and a 5 MiB per-image limit.

- [`92c6718`](https://github.com/udecode/plate/commit/92c67189b405aca548e8e8cc18ffe27e10e19990) by [@zbeyens](https://github.com/zbeyens) –
  - Preserve both `columnWidths` and `colSizes` in lockstep when moving table columns, and align `canMoveTableColumn` with `tableMoveColumn` so moves past `colSpan > 1` spans succeed cleanly.
  - Route table row menu moves and drag drops through `tableMoveRow` / `tableCanMoveRow` so rows containing `rowSpan > 1` merges cannot be corrupted.

## 54.0.0-beta.154

### Patch Changes

- [`f3bafb7`](https://github.com/udecode/plate/commit/f3bafb7ffb8407c537002e5bde0740bad6e07837) by [@zbeyens](https://github.com/zbeyens) –

  - Add standalone tree-shakeable external JSON importers (`importTiptap`, `importProseMirror`, `importLexical`, `importBlockNote`, `importQuillDelta`, `importEditorJs`, `importSlate`) and `detectDocumentFormat` to `platejs/migrations` with located loss diagnostics, custom node/mark mappers, and URL/prototype/depth/node safety bounds.
  - Mark `platejs/migrations` as edge-safe with zero external runtime dependencies.

- [`0d86f41`](https://github.com/udecode/plate/commit/0d86f41d733a4666a68b0e938181834cc7a4977b) by [@zbeyens](https://github.com/zbeyens) – Preserve runtime node decoration attributes across IME composition block repairs and pin board shape slot wrappers to the board origin so relative `wrapNode` wrappers do not offset shapes.

- [`5c9ee71`](https://github.com/udecode/plate/commit/5c9ee713166e46bd7be025bc8f27203259811975) by [@natamox](https://github.com/natamox) – Keep macOS Safari IME input active over node-selected blocks so Pinyin composition replaces the selected block cleanly without committing the first keystroke as raw ASCII.

- [`89a9941`](https://github.com/udecode/plate/commit/89a9941ead7340eafcd75afc5f53c60f6e1a5044) by [@zbeyens](https://github.com/zbeyens) – Fix `SingleBlockPlugin` to insert `\n` on Enter and keep the first line break when collapsing pasted multi-block content, fix `SingleLinePlugin` to block Enter and Shift+Enter and join pasted blocks with spaces, preserve caret placement and single-step undo across root collapses, and prevent `TrailingBlockPlugin` from appending a second block when either constraint is active.

- [`2628a15`](https://github.com/udecode/plate/commit/2628a150d8c2d1366597f990d0143c37cf659f42) by [@zbeyens](https://github.com/zbeyens) – Fix `InkContent` unmount cleanup so `readOnly` transitions keep `contenteditable` in sync instead of overwriting it with stale state.

- [`209dac4`](https://github.com/udecode/plate/commit/209dac4dfa5ecff9f91a3d404dd9c54a6d3a74f8) by [@zbeyens](https://github.com/zbeyens) –

  - Add `BaseLiveMarkdownPlugin` (`platejs/markdown`) and `LiveMarkdownPlugin`, `liveMarkdownGetMode`, and `liveMarkdownSetMode` (`platejs/markdown/react`) for Bear 2 and Obsidian-style plain-text Markdown live preview with cursor-revealed syntax delimiters, list/task/quote `Enter` continuation and exit, `Tab`/`Shift+Tab` indentation and GFM table navigation, unit prefix `Backspace` in `live` mode, GFM column alignment, auto-closing code fences, and view-local `Live`, `Source`, and `Read` modes with scroll preservation.
  - Unify `Decoration<TWidget>` and `ReactDecoration` with `ReplaceDecoration.atomic?: boolean`, move inline `mark`, `replace`, and `widget` composition into slot-loaded DOM decoration rendering with keyed opaque portal hosts, fix O(1) keyed decorator refresh and caret restoration, and unify coverage-filtered clipboard `copy` and `cut`.

- [`cbf9d74`](https://github.com/udecode/plate/commit/cbf9d74d96de226004a1f16694c39748092d2e76) by [@zbeyens](https://github.com/zbeyens) –

  - Enforce fail-closed consecutive migration chains in `defineDocumentMigrations` and `migrateDocument` with and without `plugins`, and remove the legacy array overload (`DocumentMigrationStep`), 3-arg positional overload, implicit shorthand version envelopes, and raw anchor range bypasses.
  - Remove deprecated `migrateV54ToVNext`, `isSafeMigrationUrl`, `MigrateV54Input.pendingChanges`, `MigrateV54Input.pendingSteps` (throwing a `TypeError` when callers pass removed pending fields), and all 31 `v4-*` lowering exports from `platejs/migrations`.
  - Remove legacy v4 op-based SQLite entry replay from `platejs/sync/cloudflare` `sqliteStorage`, failing closed with a `TypeError` on non-vNext or corrupt `entries` rows above the latest checkpoint (covered legacy rows at or below the checkpoint are skipped; rooms with un-checkpointed legacy rows can recover via `loadCheckpoint` + `reset`).

- [`94800ff`](https://github.com/udecode/plate/commit/94800ffa230c46c2a84ed0c29884f8efa49ad27f) by [@zbeyens](https://github.com/zbeyens) – Restore automatic per-block `dir` resolution from each text block's first strong character in live and SSR editor rendering while preserving document direction on empty and neutral blocks.

- [`4f71893`](https://github.com/udecode/plate/commit/4f71893195d40fd22fb85ce3e36a669f8b4aba41) by [@zbeyens](https://github.com/zbeyens) – Fix `SyncPlugin` staging function `initialValue` initialization as a local outbound edit

## 54.0.0-beta.153

### Patch Changes

- [`b15a4b2`](https://github.com/udecode/plate/commit/b15a4b22438d7abe2d6d83aba3bdc1112956b183) by [@zbeyens](https://github.com/zbeyens) – Fix sync reopening over stale local storage, server reset recovery, cross-actor local storage isolation, and persisted pending edit deduplication across reloads and tabs.

## 54.0.0-beta.152

## 54.0.0-beta.151

### Patch Changes

- [`a914cdd`](https://github.com/udecode/plate/commit/a914cdd69d6db115c73098542caad41546649290) by [@zbeyens](https://github.com/zbeyens) – Add synchronous in-engine physics checks, event-driven `waitForIdle`, and a 64-event zero-PII `CrashCapsuleV1` exporter to `platejs/testing` `browserHandle`.

## 54.0.0-beta.150

### Patch Changes

- [`034dd21`](https://github.com/udecode/plate/commit/034dd218c3c019949fa8c1753d3313dda8411974) by [@zbeyens](https://github.com/zbeyens) – Fix `createEditorAgent` replacement edits and minimal text landing on blocks with `held` split leaves after rejecting prior suggestions, and guard optional property `lifecycle` metadata during block-prop copy.

- [`fd0987d`](https://github.com/udecode/plate/commit/fd0987d4683511849096fe346b96935b232b85f9) by [@zbeyens](https://github.com/zbeyens) – Split core history, focus, and selection helpers into leaf modules so multi-chunk bundlers tree-shake the editor runtime from shell bundles

- [`3d092fc`](https://github.com/udecode/plate/commit/3d092fcfe2ad80e8676be6e59161cb4b42e7a3c6) by [@zbeyens](https://github.com/zbeyens) –
  - Keep backward `Delete` on an expanded full-block selection after a collapsed `details` block outside the collapsed body when `at` matches the active selection.
  - Pass `adjusted: true` to `nodesMove` in the DnD runtime so pre-shifted drops into nested containers (tables, columns, details) are not double-shifted.

## 54.0.0-beta.149

### Patch Changes

- [`1eabcad`](https://github.com/udecode/plate/commit/1eabcad2d4a5d11a252d3f0f5f4f5e9c6dea72d6) by [@zbeyens](https://github.com/zbeyens) –
  - Export direct editor query, verb, and point-based text helpers (`textInsertAt`, `textDeleteAt`, `childrenGet`, `nodesGet`, `selectionGet`, `valueGet`, `canUpdate`, list helpers, and domain verbs) from `platejs` and `platejs/core`.
  - Export built-in overridable node command tokens (`InsertNodes`, `SetNodes`, `RemoveNodes`) so `tx.run(...)` preserves plugin `around('insertNodes' | 'setNodes' | 'removeNodes')` middleware and `semantic-command` commit tags. Plain-verb calls inside `editor.update((tx) => ...)` (`marksAdd`, `marksRemove`, `nodesMove`, `nodesMerge`, `nodesSplit`, `nodesUnset`) do not add the `semantic-command` commit tag; only overridable `tx.run(...)` commands set it. Command `around(...)` middleware is non-reentrant per handler and command name: an override that re-issues its own command skips itself on the nested call while still running other plugins' overrides. Calling `next()` late (after an `insertText` or `insertBreak` `around` handler has returned) applies in a fresh update and returns `true` rather than the `Commit` object.
  - Return-value differences on no-op and read-only calls: `paragraphToggle(editor)` returns `false` when the block is already a paragraph; `promptEditorSubmit(readOnlyView)` returns `false` instead of submitting; and read-only view calls to `columnGroup`, `details`, `footnote`, `list`, `table`, and `toc` insert/toggle/upsert/wrap/clear helpers return `true` without writing where legacy `.update` threw.
  - Export typed, port-backed standalone DOM, HTML, Markdown, History, Authored, Sync, Copilot, and feature helper functions from their owning entrypoints (`platejs`, `platejs/dom`, `platejs/html`, `platejs/markdown`, `platejs/authored`, `platejs/sync`, `platejs/table`, `platejs/comments`, `platejs/board`, `platejs/ink`, `platejs/lock`, `platejs/field`, `platejs/find`, `platejs/upload`, `platejs/media`, `platejs/ai`, `platejs/ai/react`, and sibling feature subpaths).
  - Update structural adapter types `SyncCommentEditorLike` (expects `applyRemote` and `subscribeEvent` at the top level) and `CalcEditorSource` (requires `Reader`). Real editors satisfy both shapes; custom hand-written stubs must implement the updated properties.
  - Export the `BrowserHandle` interface from `platejs/testing`.

## 54.0.0-beta.148

### Patch Changes

- [`9d34312`](https://github.com/udecode/plate/commit/9d34312fb11d17fec35f0bdf199db769ed46b3c0) by [@zbeyens](https://github.com/zbeyens) –

  - Enforce locked-block checks, list-family continuation protection, `indentMax * offset` clamping, `match` predicates, and target schema guards across `BaseIndentPlugin.update` (`setParagraphIndent`, `setTabStops`, `increase`, `decrease`, `set`)
  - Fix `BaseListPlugin.read.isActive` to enforce `style` matching and return `false` when selection is unset, return actual change status from `update.clear`, respect existing list kind and assign `listId` in `update.upsert`, and skip locked items without partial-write false returns in `update.restart`
  - Restore `ListType`, `ListStyle`, `ListLevel`, `ListStyleScheme`, `ListMarker`, `IndentChangeOptions`, and `ParagraphIndentInput` public exports and remove unused `BaseListPlugin.commands` (`toggleList`, `toggleTodo`) and `BaseIndentPlugin` `indent`/`outdent` aliases

- [`93a7bd0`](https://github.com/udecode/plate/commit/93a7bd0cda216d98e988efb00d568cfbe72ad4f1) by [@zbeyens](https://github.com/zbeyens) – Suppress lone trailing `*` markers at line start during Markdown streaming so bold or italic openers do not flash an empty bullet list item before the next token arrives.

## 54.0.0-beta.147

### Patch Changes

- [`ae242d4`](https://github.com/udecode/plate/commit/ae242d4dfe2d8ca3cbed2c9232289c08b363f5bd) by [@zbeyens](https://github.com/zbeyens) – Speed up board picture export by encoding PNGs synchronously without Blink idle-task stalls, gating the WebKit font-load wait to WebKit with embedded fonts, and caching static CSS property metadata and sRGB lookups.

- [`9628d69`](https://github.com/udecode/plate/commit/9628d69ce31a241efeb765554b510be413f4ef09) by [@zbeyens](https://github.com/zbeyens) – Keep `computeStreamedWordDiff` equal and deleted spans fixed while streaming rewrites so words never un-strike or rearrange mid-stream.

## 54.0.0-beta.146

### Patch Changes

- [`abfc744`](https://github.com/udecode/plate/commit/abfc74435cd0bc4541db4ae3a16770e852ffcdec) by [@zbeyens](https://github.com/zbeyens) – Replace full-document pagination break stylesheet rebuilds with a single CSS custom property rule and bound residual break verification to the visible page window on long documents

## 54.0.0-beta.145

### Patch Changes

- [`e819982`](https://github.com/udecode/plate/commit/e819982b8c15d0a54391e4e1a355faa5b117d97a) by [@zbeyens](https://github.com/zbeyens) – Order removed lines before added lines in `computeUnifiedDiff` replacement hunks.

- [`89e8e7d`](https://github.com/udecode/plate/commit/89e8e7dd8c124f08eb1fa3d62b2c1781e720f431) by [@zbeyens](https://github.com/zbeyens) – Isolate `defineEffect`, `bindHistoryCoordinator`, `SyncedRootCache`, and local sync storage adapters (`memoryStorageAdapter`, `indexedDbStorageAdapter`, `coordinatedStorageAdapter`) into zero-dependency leaf modules so shell and session imports do not pull core editor modules into startup bundles.

- [`b11b099`](https://github.com/udecode/plate/commit/b11b099b79cf948f49b4e71e57b8409c7b5a27e7) by [@zbeyens](https://github.com/zbeyens) – Reconcile scattered multi-span commits without tearing down untouched viewport blocks or live IME compositions in linear and toroidal views, preserve block DOM elements and React widget state across cross-chunk moves, and keep shifted virtualized block splices free of redundant `data-index` attribute rewrites.

## 54.0.0-beta.144

### Patch Changes

- [`6576ac5`](https://github.com/udecode/plate/commit/6576ac5dff53e93ab378ceb29829ce82a95d216b) by [@zbeyens](https://github.com/zbeyens) – Export `platejs/virtualized` for viewport-virtualized block and grid rendering (`virtualized`, `toroidal`, `useGridWindow`, `createGridWindowMap`, `useSparseHeightMapViewport`, and `createSparseHeightMapViewport`).

- [`2bf8be9`](https://github.com/udecode/plate/commit/2bf8be9dec4ee54441ad5f144b19bc2783db9d47) by [@zbeyens](https://github.com/zbeyens) – Flush pending `useWorkspaceLocalSave` saves on `pagehide` and `visibilitychange` with an optional `onBeforeUnload` hook, and add `mutateWithStatus` to `createLocalWorkspaceStore` to report persistence outcomes.

## 54.0.0-beta.143

### Patch Changes

- [`08ca791`](https://github.com/udecode/plate/commit/08ca791960c0679ddafb28c0cd65e5d612145c1b) by [@zbeyens](https://github.com/zbeyens) – Fix ink hold-to-snap so snapped closed shapes and arrows stay intact across trailing pointer moves and curved arcs do not collapse into straight lines mid-stroke

## 54.0.0-beta.142

### Patch Changes

- [`a3182b4`](https://github.com/udecode/plate/commit/a3182b40b26a0814966d5fad94c6323847a394df) by [@zbeyens](https://github.com/zbeyens) – Fix suggesting-mode forward and backward deletes on emptied paragraphs before code blocks, headings, and tables so accepting or previewing preserves block types and removes the emptied paragraph instead of demoting code blocks or leaving an empty paragraph before a table.

## 54.0.0-beta.141

### Patch Changes

- [`eb18e35`](https://github.com/udecode/plate/commit/eb18e35c5d0634c0d6b797137a37fe3e343b4a32) by [@natamox](https://github.com/natamox) – Fix triple-click paragraph selection collapsing to offset 0 when a block has trailing non-editable chrome such as discussion badges

## 54.0.0-beta.140

### Patch Changes

- [`7dc9c3e`](https://github.com/udecode/plate/commit/7dc9c3e38fda5a63f4852a9a6e850b252ea9e959) by [@zbeyens](https://github.com/zbeyens) – Fix Firefox and WebKit editing, selection, drag, table, and clipboard compatibility across nested editables, inline voids, decorated code blocks, multi-cell table deletion, virtualized drags, and read-only keys

## 54.0.0-beta.139

### Patch Changes

- [`77c7666`](https://github.com/udecode/plate/commit/77c76669714df8390dad3f84cb9889900f4ed518) by [@zbeyens](https://github.com/zbeyens) – Preserve the text caret placed by clicking an editable gutter or margin when `ResizeObserver`, DOM mutations, or sub-threshold pointer jitter fire before pointer release in `NodeSelectionDrag`

## 54.0.0-beta.138

### Patch Changes

- [`ebb3b20`](https://github.com/udecode/plate/commit/ebb3b20354a0af2e63341188cb993bf9e0067a67) by [@zbeyens](https://github.com/zbeyens) –
  - Default `editor.api.dom.focus()` to `preventScroll: true` so returning focus to a scrolled editor preserves scroll position unless `{ preventScroll: false }` is passed
  - Forward direct `EditorContainer` focus from outside into its editable content so Firefox `Tab` navigation does not stop on scrollable editor containers

## 54.0.0-beta.137

### Patch Changes

- [`1822fdf`](https://github.com/udecode/plate/commit/1822fdf4f2d0733cca7d59093ca60a8c616c9714) by [@felixfeng33](https://github.com/felixfeng33) – Fix iOS WebKit wiping editor content on Backspace in empty widget-wrapped blocks

- [`06847f3`](https://github.com/udecode/plate/commit/06847f37936476abe81a8be11e64956acde09b44) by [@natamox](https://github.com/natamox) –
  - Fix `CaretSlot` hook calls under React Compiler so floating toolbars and AI menus follow nested editor roots in production builds.
  - Recognize production `Minified React error #321` in `isReactHookContextError` so `renderStaticHtml` falls back cleanly for React-Compiled components.
  - Route printable `keydown` events when a block `NodeSelection` is active with an empty DOM selection.
  - Pass `toDOMPoint` and `getSelectionForEditable` into `DndKit` pointer handlers so code-block pointer-down caret snapping stays active alongside drag-and-drop.

## 54.0.0-beta.136

### Patch Changes

- [`f633223`](https://github.com/udecode/plate/commit/f63322364ea4d0ef1664dbe1ab544c9e98bc17b3) by [@zbeyens](https://github.com/zbeyens) – Fix `CopilotPlugin` `acceptNextWord` to advance the ghost text anchor past newly inserted rich inline leaves.

## 54.0.0-beta.135

### Patch Changes

- [`30ce3f1`](https://github.com/udecode/plate/commit/30ce3f163777dc66632d361c4db2d9a643aa1b2c) by [@zbeyens](https://github.com/zbeyens) –

  - Export remaining flat tree and selection helpers (`nodeFindTextRanges`, `nodeExtractProps`, `nodeMatches`, `isNodeList`, `nodeParent`, `nodeAncestor`, `nodeAncestors`, `nodeLevels`, `nodeCommon`, `nodeDescendant`, `nodeFragment`, `isRangeSelection`, `selectionText`, `selectionEquals`) from `platejs` and `platejs/core`.
  - Implement the `at` path filter in `nodeFindTextRanges` (and `NodeApi.findTextRanges`), throwing `RangeError` when the target path does not exist.

- [`d9000cb`](https://github.com/udecode/plate/commit/d9000cbe223e4bd03a66d59d31a68bf8a7e8a6e5) by [@zbeyens](https://github.com/zbeyens) – Preserve block identity on single-block rich-text `editor_edit` replacements, project multi-leaf block-stream AI presence offsets on the sync server, and restore both peers' remote cursors when an offline peer reconnects.

## 54.0.0-beta.134

### Patch Changes

- [`f6b1114`](https://github.com/udecode/plate/commit/f6b11143af08ddbd2d0ac4a4b8200a33c590919d) by [@zbeyens](https://github.com/zbeyens) –
  - Add AX-first `Reader` (`editor['~state']`, `editor.state`), `Command` tokens (`defineCommand`, `override`, `tx.run`), `Facet` (`defineFacet`, `provide`, `facet`), and `Extension` (`defineExtension`, `setExtensions`) primitives alongside built-in overridable command tokens (`InsertText`, `InsertBreak`, `InsertData`, `Delete`, `DeleteSlice`, `ReplaceSlice`, `MoveSelection`, `ToggleMark`, `InitializeSelection`).
  - Add flat pure tree helpers (`nodeAt`, `nodeText`, `pathNext`, `rangeEdges`, etc.) and projected `Reader`-taking query functions under `platejs` and `platejs/core`.
  - Align `ranges.get` across `read` and `tx`: omitting the argument returns the whole-document (or active root) range, passing explicit `'main'` returns `root: 'main'` on the range and both points, while `ranges.get(null)` and `ranges.get(nodeSelection)` return `null`.
  - Route DOM `InsertBreak` through `OverridePlugin` / built-in command overrides so pressing Enter inside a heading splits to a paragraph.
  - Clarify text delete and query edge cases: `editor.update.text.delete()` removes a horizontal rule when the caret is inside it and selects it when immediately after it; `deleteBackward({ reverse: false })` deletes forward; word/line/block deletes at formatting boundaries remove the full unit across adjacent leaves consistently with in-leaf deletes; and `read.nodes.*({ at: key })` accepts runtime `NodeKey` values.
  - Align `tx` read helpers with `read` query semantics: `tx.text.string([])` joins blocks without newlines and honors an explicit `'main'` root override over a range's root; `tx.nodes.get(at, { type })` filters by type; and `Extension.configure()` preserves non-plain option object identity (`Object.is`) so mutually late-configuring extensions that construct fresh non-plain instances (`URL`, `Map`, `RegExp`, `Date`) on every pass throw a cycle error instead of silently keeping stale instances.

## 54.0.0-beta.133

### Patch Changes

- [`3e8add4`](https://github.com/udecode/plate/commit/3e8add4ac055541d83893fe76a75311febc0a1ee) by [@zbeyens](https://github.com/zbeyens) – Fix APA 7th, Chicago, IEEE, and Bluebook citation formatting: emit structured italic spans (`parts`), sentence-case APA titles, alphabetical APA grouped citations, proper multi-author rules (`et al.` / `and` / `&`), Bluebook `§` section locators, and legal case bibliography formatting across all four styles.

- [`be46b10`](https://github.com/udecode/plate/commit/be46b10f960713da8ab3ac6b1c403fdab1216092) by [@zbeyens](https://github.com/zbeyens) –
  - Unify text, node, and grid mark mutations through `tx.marks`, fix collapsed-caret sole-mark clearing on both writers and readers, and make `BaseScriptPlugin` updates atomic in one transaction
  - Delegate `BaseFormatPainterPlugin` capture and apply to `BaseFormattingPlugin` with view-local store isolation, lock/read-only confinement, and paragraph border/shading transfer
  - Sanitize `BaseParagraphShadingPlugin` CSS values with `isSafeStyleValue`, accept target `opts` on `set`, preserve `'double'` in `BaseParagraphBorderPlugin`, validate `BaseTextAlignPlugin` values in `transformProps`, and scope `BaseLineHeightPlugin` spacing injection to target plugins
  - Enforce lock confinement and single-root targeting in `BasePageFlowPlugin`, expose `pageBreakAfter` on `read`, and skip redundant `BaseBookmarkPlugin` dedupe walks on plain text edits
  - Remove 17 legacy command aliases (`setColor`/`clearColor`, `setBackgroundColor`/`clearBackgroundColor`, `setFontFamily`/`clearFontFamily`, `setFontSize`/`clearFontSize`, `toggleSubscript`/`toggleSuperscript`, `setLineHeight`, `setBorder`/`clearBorder`, `setShading`/`clearShading`, `setAlign`, `clearFormatting`); use canonical `set`, `clear`, and `toggle` (`BaseScriptPlugin.update.toggle('sub')` / `toggle('sup')` writes `script: 'sub' | 'sup'` instead of legacy `subscript`/`superscript` booleans)

## 54.0.0-beta.132

### Patch Changes

- [`0868af5`](https://github.com/udecode/plate/commit/0868af577028e3c23a974dc02ce58aee3c5a379b) by [@zbeyens](https://github.com/zbeyens) – Cancel pending projected footnote focus guards when exiting a footnote band or starting a new pointer press

## 54.0.0-beta.131

### Patch Changes

- [`79a27f2`](https://github.com/udecode/plate/commit/79a27f2219843d579278d0cbcb19aa74b9066762) by [@zbeyens](https://github.com/zbeyens) – Repair stray DOM text and keep active IME composition intact before cleanup when composing over a node selection.

## 54.0.0-beta.130

### Patch Changes

- [`9ca43f6`](https://github.com/udecode/plate/commit/9ca43f63f5aafc65a1361fb5b9b171dbc0437c5b) by [@zbeyens](https://github.com/zbeyens) – Diff decimal percentages and currency amounts as whole numeric tokens in document comparisons.

## 54.0.0-beta.129

### Patch Changes

- [`3538694`](https://github.com/udecode/plate/commit/35386946fb567ea162e2229f46993d4380b82f82) by [@zbeyens](https://github.com/zbeyens) – Fix `openWorkspaceFilesystemBridge` 3-way conflict sidecar creation, open-editor refresh on `pulled-from-disk`, and `directoryHandleFileSystemAdapter` directory handle IO.

- [`501e0c8`](https://github.com/udecode/plate/commit/501e0c84e36f2fa5748cb92705b4404d12aa5830) by [@zbeyens](https://github.com/zbeyens) – Guard `TablePlugin`, board, IME, and DOM keyboard handlers when `event.key` or `event.code` is missing (such as iPadOS Safari Apple Pencil Scribble events).

## 54.0.0-beta.128

### Patch Changes

- [`08c878d`](https://github.com/udecode/plate/commit/08c878db7f00045e4062e252cd6eee580fc46f53) by [@zbeyens](https://github.com/zbeyens) –
  - Default `HistoryPlugin` to linear undo/redo without collaborative rebasing; register `CollabHistoryPlugin` (or `SyncPlugin`) when OT rebasing or custom effect replay is needed.
  - Export `AuthoredCollabPlugin` from `platejs/authored/collab`.

## 54.0.0-beta.127

### Patch Changes

- [`10f6fcb`](https://github.com/udecode/plate/commit/10f6fcbc561e21dd2a04ed0fca9c24a727228260) by [@zbeyens](https://github.com/zbeyens) – Keep deleted blocks before inserted replacements on multi-cell Backspace and paste in Suggesting mode, route printable key typing over multi-cell table grid selections through `insertText`, and refuse same-table row moves crossing a vertical `rowSpan` merge in Suggesting mode.

- [`0802a64`](https://github.com/udecode/plate/commit/0802a646dea4ed391bad63828890c32498452205) by [@zbeyens](https://github.com/zbeyens) – Fix `useAnchorGeometryFrame` to resolve node, path, and named anchor targets, project relative to `containerRef`, and deliver zero-re-render geometry callbacks

- [`6f22236`](https://github.com/udecode/plate/commit/6f222367dc3ad58d768234d5a13853739b876b69) by [@zbeyens](https://github.com/zbeyens) – Fix `BaseIndentPlugin` skipping CSS `textIndent` on paragraphs containing inline elements

- [`ca3aa4a`](https://github.com/udecode/plate/commit/ca3aa4a2224296888fa603ec74b6e76e4e8be738) by [@zbeyens](https://github.com/zbeyens) – Fix native Enter skipping `target: 'insertBreak'` input rules such as `$$` block equation and fenced code block autoformat

- [`dacb798`](https://github.com/udecode/plate/commit/dacb798fcb39cdc066f13fdd2fc0bbbe04edaeb5) by [@zbeyens](https://github.com/zbeyens) – Fix accepting suggestions that empty a table row or table and repair orphan table row or cell nodes

- [`ee6c3a9`](https://github.com/udecode/plate/commit/ee6c3a97e7d554f3fe1399641946572ca53c5620) by [@zbeyens](https://github.com/zbeyens) – Fix markdown streaming and document fitting for empty or partial block containers such as `columnGroup` so static previews pass schema validation

- [`72014a0`](https://github.com/udecode/plate/commit/72014a0252e0e04d36c5d57e88e60683c4dcf5f6) by [@zbeyens](https://github.com/zbeyens) – Fix linear history to merge adjacent same-key `setProps` commits within `mergeWindowMs` and preserve programmatic DOM caret placement while table grid selection is active

- [`7232ab1`](https://github.com/udecode/plate/commit/7232ab1dfc03c30d554be9336bbec3f5776e9b1e) by [@zbeyens](https://github.com/zbeyens) – Fix dropped media URLs embedding via `insertData` rules and preserve the autolinked paragraph on undo when pasting space-padded media URLs

- [`3d0ea0c`](https://github.com/udecode/plate/commit/3d0ea0cdf7366345c45f5b6241045cf6d61be750) by [@zbeyens](https://github.com/zbeyens) – Place `data-editor-string="true"` directly on static `code`, `sub`, `sup`, `mark`, and `kbd` leaves instead of wrapping text in an extra `<span>`

- [`a810c33`](https://github.com/udecode/plate/commit/a810c335a0bcfbe8b49fd35959b44b68ae95c5d9) by [@zbeyens](https://github.com/zbeyens) – Fix hoisting a TOC section under `React.StrictMode` triggering a `Maximum update depth exceeded` loop and preserve folded sibling sections across unhoist.

- [`f3b4709`](https://github.com/udecode/plate/commit/f3b47092f608c1db64386297d5f18b0be8dc66c9) by [@zbeyens](https://github.com/zbeyens) – Reuse the root lifecycle record on main-root editor views for function-form `.extend()` plugins without view-local state so commit reconciliation, decorator refreshes, and plugin state stay synchronized across views.

## 54.0.0-beta.126

### Patch Changes

- [`43c783e`](https://github.com/udecode/plate/commit/43c783ec763da5887ba535a755b09541d1c97cf0) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve plugin `plainText` format encoders on clipboard copy when `HtmlPlugin` is not installed
  - Embed `data-editor-fragment` metadata in `text/html` copied from `EditorPreview`
  - Restore `Mod+Shift+V` paste without formatting as plain lines without Markdown or rich-format decoding

- [`c0ab39d`](https://github.com/udecode/plate/commit/c0ab39d8a07db8dbab3e0cd0b140c208a09ecfb9) by [@zbeyens](https://github.com/zbeyens) –

  - Upgrade object-selected blocks to block selection mode when `selectBlocks` is called in `DndPlugin`
  - Deliver `EditorContent` `dragleave`, `dragover`, and `drop` events over React-portaled blocks via native DOM fallback while preserving React drag-event propagation for editable targets

- [`5f7e96f`](https://github.com/udecode/plate/commit/5f7e96fa0621f0637d5771e9d980cc3e247bbd07) by [@zbeyens](https://github.com/zbeyens) – Fix multi-block comment anchors detaching when text edits modify an interior block

- [`cc449ca`](https://github.com/udecode/plate/commit/cc449ca4f02ff8476063f224203bd8661097eb15) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `CopilotPlugin` inline acceptance leaking preceding marks across accepted inline elements and onto plain words so subsequent plain type-ahead advances ghost text cleanly

- [`857077d`](https://github.com/udecode/plate/commit/857077d850fb2f32ce1f0dd8f8c4a48c4292f575) by [@zbeyens](https://github.com/zbeyens) – Fix suggesting-mode joins across block containers so accepting a forward or backward delete beside a blockquote, callout, columnGroup, or details block merges the adjacent edge text block instead of nesting container children inside a paragraph.

- [`e6c96f0`](https://github.com/udecode/plate/commit/e6c96f04c3a2dc6f8c5ff1450b7da04ed74e6c33) by [@zbeyens](https://github.com/zbeyens) –

  - Clear stray collapsed DOM carets while node selection is active in `EditorContent`
  - Place the caret in the trailing text leaf when clicking past trailing inline elements without `DndPlugin`
  - Keep peer-view click collapse bookmarks from overwriting another view's live selection

- [`aec1e8e`](https://github.com/udecode/plate/commit/aec1e8e234c557b74a6149279fc50706f84731d3) by [@zbeyens](https://github.com/zbeyens) –

  - Round table pointer resize measurements and deltas to integer pixels in `useTableResize`
  - Preserve non-spec attributes such as `dir` on DOM wrapper elements across reconciler patches
  - Snap table side-padding clicks into the adjacent cell and exit grid or node selection on plain editable padding clicks

- [`73dd690`](https://github.com/udecode/plate/commit/73dd690c909ffde0ba8ad7b6a757194f952999e3) by [@zbeyens](https://github.com/zbeyens) – Fix `schema.createDefaultChild` and empty-parent repair so emptying a text block or inline container (such as accepting deletions that empty a paragraph holding a link) leaves an empty text leaf instead of inserting a nested empty paragraph.

## 54.0.0-beta.125

### Patch Changes

- [`89ba75e`](https://github.com/udecode/plate/commit/89ba75e3f28265058daaac130b4969ef34598ff7) by [@zbeyens](https://github.com/zbeyens) – Fix Unicode case-folding offsets and matching in `platejs/search` (`findTextMatches`) and `platejs/workspace/query` (`splitSearchHighlights`, `buildSearchSnippet`) for Turkish `İ`, Greek final sigma, and astral cased pairs

## 54.0.0-beta.124

### Patch Changes

- [`d6dc96a`](https://github.com/udecode/plate/commit/d6dc96aeedff7b53ce032b2fbbcbca5ee8b2710c) by [@zbeyens](https://github.com/zbeyens) – Refresh short-lived sync tokens proactively before `expiresAt` and recover once from expired-grant WebSocket auth closes (`4001`, `4003`, `4401`, `4403`) in `webSocketTransport` without dropping pending edits

## 54.0.0-beta.123

### Patch Changes

- [`5a26ec7`](https://github.com/udecode/plate/commit/5a26ec7221a4fce01157d915b61217f8aead08e9) by [@zbeyens](https://github.com/zbeyens) – Clear cross-root select-all projected overlays on plain pointer clicks so clicking text after Select All updates the selection immediately.

- [`eb61d9b`](https://github.com/udecode/plate/commit/eb61d9bc290e8b381747478c452e95078311b2d4) by [@zbeyens](https://github.com/zbeyens) – Collapse plain text leaves into a single span when registry mark renderers emit no host attributes, and skip redundant `data-index` attribute rewrites on shifted virtualized blocks during block splits.

## 54.0.0-beta.122

## 54.0.0-beta.121

## 54.0.0-beta.120

## 54.0.0-beta.119

### Patch Changes

- [`ae5aa07`](https://github.com/udecode/plate/commit/ae5aa07720264583313e8e54269a9e3056682d16) by [@zbeyens](https://github.com/zbeyens) – Support block `NodeSelection` in `BaseFontColorPlugin`, `BaseFontBackgroundColorPlugin`, `BaseFontFamilyPlugin`, `BaseFontSizePlugin`, `BaseKbdPlugin`, and `BaseScriptPlugin` so applying, reading, or clearing style marks across selected blocks updates all writable text leaves.

- [`71ea106`](https://github.com/udecode/plate/commit/71ea10665cca8ab3cd5c3d78fc855019dc9a15bf) by [@zbeyens](https://github.com/zbeyens) – Align EmailPress Bento cards to equal height, fix email masthead divider spacing, complete dark-mode email borders and badges, and match Web Page CTA alignment and accent card styling

## 54.0.0-beta.118

### Patch Changes

- [`9d50952`](https://github.com/udecode/plate/commit/9d50952b886fa1178349c4f3564af4c9150302d2) by [@zbeyens](https://github.com/zbeyens) – Upgrade runtime dependencies (`nanoid` to `^5.1.16`, `fractional-indexing` to `3.4.0`, `parse5` to `^8.1.1`, and `perfect-freehand` to `1.2.3`)

## 54.0.0-beta.117

### Patch Changes

- [`6af6723`](https://github.com/udecode/plate/commit/6af67230f7eb41ead2f079dff95d2c00600b7f9f) by [@zbeyens](https://github.com/zbeyens) – Restore idempotent SQLite `is_chunked` and `part_idx -> part` column migrations in Cloudflare blind-relay storage

## 54.0.0-beta.116

### Patch Changes

- [`3413012`](https://github.com/udecode/plate/commit/3413012f2fd4ab344ce30a51895e2814e1dbce44) by [@zbeyens](https://github.com/zbeyens) – Allow copying a block onto its own edge via `transfer.copy` and copy-modifier drag.

- [`a1cb2ea`](https://github.com/udecode/plate/commit/a1cb2eace5167295df027c8c9d3b98d4cd71d835) by [@zbeyens](https://github.com/zbeyens) –

  - Cascade `scrollTargetIntoView` across outer scrollable ancestors and `window` instead of stopping at the nearest container
  - Reject disallowed child schemas and `nodeWriteVeto`-protected blocks such as boards when wrapping in a blockquote

- [`a0b207e`](https://github.com/udecode/plate/commit/a0b207e8ea08c6bbc60c854acdf635e7c0a866fa) by [@zbeyens](https://github.com/zbeyens) – Fix inline void insertion (`date`, `inlineEquation`, `field`, `footnote`) over cross-block selections and mid-leaf carets in editing and suggesting modes.

- [`960e48d`](https://github.com/udecode/plate/commit/960e48d50054e3d68c6588577d0ad0d088f44b59) by [@zbeyens](https://github.com/zbeyens) –

  - Update `katex` optional peer dependency from `0.16.22` to `0.19.1` to fix GHSA-238p-pmpm-9mq7, and remove `@types/katex` now that KaTeX ships bundled types.

- [`857b080`](https://github.com/udecode/plate/commit/857b080090e5c2adbcd5852f57be787c7abda4a4) by [@zbeyens](https://github.com/zbeyens) – Export DOM selection for logically read-only editors when focus rests on the document or a non-competing control such as a toolbar button.

- [`d024bc3`](https://github.com/udecode/plate/commit/d024bc3036419b36cdd9b44b1d6e8e1de45d58f9) by [@zbeyens](https://github.com/zbeyens) – Add optional `traces` and `turn` metadata fields (`StarterChatTraceEntry`, `StarterChatTurnMeta`) to `StarterChatMessage` in `platejs/ai/starter` so chat threads can persist tool traces and artifact edit bindings across reloads.

## 54.0.0-beta.115

### Patch Changes

- [`c16a8ed`](https://github.com/udecode/plate/commit/c16a8edd9b848584a20325bb0069c4b5adf00c18) by [@zbeyens](https://github.com/zbeyens) – Skip untracked non-editor siblings when resolving root block elements during in-place DOM updates so prepending external elements inside `Editable` does not shift block indices or drop inline annotations.

- [`4e9f2d3`](https://github.com/udecode/plate/commit/4e9f2d3bcda0d476a59ebda9e04fefa8bb8f825a) by [@zbeyens](https://github.com/zbeyens) – Fix board live-region page height overflow, `isUrl`-approved browser `blob:` upload completion, and single-step URL autolinking when pasting onto an empty board

## 54.0.0-beta.114

### Patch Changes

- [`4b4a0b5`](https://github.com/udecode/plate/commit/4b4a0b5a178aaf56fb93bf0d46898f241e56c745) by [@zbeyens](https://github.com/zbeyens) – Upgrade default linear history when `BaseCommentsPlugin` is installed so comment creation and resolution undo and redo without an explicit `HistoryPlugin`, and skip redundant view-state `Editable` re-renders on scoped views when read-only and preview state are unchanged.

## 54.0.0-beta.113

### Patch Changes

- [`2a1f92d`](https://github.com/udecode/plate/commit/2a1f92da1253c92d221af6834f750750085b27c6) by [@zbeyens](https://github.com/zbeyens) –

  - Fix typing after inline code (`Mod+E`) before trailing text so the caret stays inside editable text instead of landing in a non-editable boundary spacer.
  - Fix Backspace at the start of a paragraph below an empty heading to remove the empty heading instead of merging the paragraph into it.
  - Preserve required schema prefix blocks (such as forced-layout titles) when deleting backward or forward across an empty prefix slot so following content merges into the prefix block instead of recreating an empty one.

- [`d751dff`](https://github.com/udecode/plate/commit/d751dff7101e6cebf2f893a4b06f2213bd5b8829) by [@zbeyens](https://github.com/zbeyens) –

  - Fix nested-root comments losing presentation activation, colliding on pending comment IDs across views, and keeping a child root on derived main views.
  - Fix comment anchors on positional `fill.*` blocks becoming unavailable after cut-paste undo and redo.

- [`0c153ae`](https://github.com/udecode/plate/commit/0c153ae80e270141b087a82720930b0563a4a180) by [@zbeyens](https://github.com/zbeyens) – Fix cross-block sibling deletes to emit `joinNodes` so concurrent collaborative edits and merge undo preserve peer text

- [`623b315`](https://github.com/udecode/plate/commit/623b3159a0f3147552746fc133ead1fec991c2c2) by [@felixfeng33](https://github.com/felixfeng33) – Repair missing IndexedDB object stores on version upgrade in `indexedDbStorageAdapter` and close cached connections on `versionchange`

- [`29eff88`](https://github.com/udecode/plate/commit/29eff88491bce2a6d420726aa87954a6a0727827) by [@zbeyens](https://github.com/zbeyens) –

  - Hide `BlockPlaceholderPlugin` placeholders during IME composition across React-adapted and native blocks and restore them if composition is cancelled.

- [`523178d`](https://github.com/udecode/plate/commit/523178d42188c1207e9026785bad0e763de1f62b) by [@zbeyens](https://github.com/zbeyens) – Fix `compileEditor` throwing when a plugin's `.extend()` callback reads `context.schema`

- [`ee8116e`](https://github.com/udecode/plate/commit/ee8116e64ed432b3f17d230287216bc2ceea01dd) by [@zbeyens](https://github.com/zbeyens) – Enforce `inputRuleVeto` element and mark guards for `defineInputRule` `insertText` and `insertBreak` rules inside `BaseCodeBlockPlugin`, inline code, and delimited inline spans

- [`7e2bb79`](https://github.com/udecode/plate/commit/7e2bb79c62ad4bb27359110e5639c706aeeb35a3) by [@zbeyens](https://github.com/zbeyens) –

  - Restore arrow-key navigation into and out of object blocks and their visible captions (`ArrowDown`/`ArrowUp`/`ArrowLeft`/`ArrowRight`).

- [`d1d7897`](https://github.com/udecode/plate/commit/d1d78971fdd27c414c587aa572ee19b05303bf0d) by [@felixfeng33](https://github.com/felixfeng33) – Preserve native browser caret and mobile keyboard activation on touch focus instead of clearing DOM selection during focus

- [`d2b78c6`](https://github.com/udecode/plate/commit/d2b78c68c1b0e10e7f3e54b22fdf73a7eddb262c) by [@zbeyens](https://github.com/zbeyens) – Scope focus-change DOM spec refreshes to placeholder-eligible blocks and preserve runtime table selection attributes during in-place DOM patching

- [`c22abce`](https://github.com/udecode/plate/commit/c22abce857903305b47cb22a1ecb4f946ef917c8) by [@zbeyens](https://github.com/zbeyens) – Replace the contents of a node-selected container element when its parent disallows the inserted slice instead of deleting the container.

- [`6cb1388`](https://github.com/udecode/plate/commit/6cb13880c9adc604448c7dd58cc8b6338bc306aa) by [@zbeyens](https://github.com/zbeyens) –
  - Fix table cell-rectangle paste at a caret to emit `semantic-command` alongside `paste` and preserve grid selection.
  - Fix table resize handles, column/row overlays, and pointer deltas drifting inside CSS-scaled paged tables.

## 54.0.0-beta.112

### Patch Changes

- [`6b9caf2`](https://github.com/udecode/plate/commit/6b9caf2db58bceb0370ccf304dd43b8eabaa80c3) by [@zbeyens](https://github.com/zbeyens) –
  - Fix `CopilotPlugin` view-scoped transaction state so `Escape` and `Tab` keep working after accepting or dismissing an earlier completion
  - Fix `useFocusedLast` inside nested content-root caret slots so popovers like `AIMenu` mount when a nested root holds focus
  - Allow horizontal arrow, `Home`, and `End` keys without `Shift` to collapse an expanded selection inside a set content root

## 54.0.0-beta.111

### Patch Changes

- [`b40e1a0`](https://github.com/udecode/plate/commit/b40e1a02396a0a1e81e5bc7ae1eec2b5289bb758) by [@zbeyens](https://github.com/zbeyens) – Fix initial WebSocket sync hydration to send snapshots before `connected` on seeded rooms, rewrite non-delegated actor IDs when rooms grant delegated actors, and return refused receipts if `SyncRoomHost` admit throws.

## 54.0.0-beta.110

## 54.0.0-beta.109

### Patch Changes

- [`3cffc27`](https://github.com/udecode/plate/commit/3cffc2717e485ac595a5a591603cb191f386ba8e) by [@zbeyens](https://github.com/zbeyens) – Scope DOM foreign-surface checks to the active editable root so pointer selection sync and shortcuts work inside nested content roots such as boards

- [`c248280`](https://github.com/udecode/plate/commit/c248280babe860ceb5f48c39310345a51df70bef) by [@zbeyens](https://github.com/zbeyens) – Preserve delegating `principal` on `SyncServer` delegated-actor `onAdmit` hooks

## 54.0.0-beta.108

### Patch Changes

- [`5db3b7e`](https://github.com/udecode/plate/commit/5db3b7edccd21e65de8c170b5fd8a60dd43017a8) by [@zbeyens](https://github.com/zbeyens) – Preserve `data-editor-length` when `browserHandle` wraps a plain text host in an inner `[data-editor-string]` span.

## 54.0.0-beta.107

### Patch Changes

- [`9347087`](https://github.com/udecode/plate/commit/9347087a52d6c2c915a5fb60161528515a70fce4) by [@zbeyens](https://github.com/zbeyens) – Fix `InkPlugin.api.replayMarks()` stopping early when the ink settle audit produces unchanged mark placement

- [`1abe4a0`](https://github.com/udecode/plate/commit/1abe4a05b714d0c6928f152828eaa68e449e36ac) by [@zbeyens](https://github.com/zbeyens) – Avoid scrolling the editor back to the caret after composition starts when no software keyboard is open

- [`8697317`](https://github.com/udecode/plate/commit/869731746239f6bf7bf16e47454efb292c222b56) by [@zbeyens](https://github.com/zbeyens) – Editors start with linear undo. Add `HtmlPlugin` for HTML conversion, rich clipboard and custom transfer formats and `HistoryPlugin` for rebasing or replaying effects such as completed uploads.

  ```ts
  import { createEditor, HistoryPlugin, HtmlPlugin } from 'platejs';

  const editor = createEditor({ plugins: [HtmlPlugin, HistoryPlugin] });
  ```

  Pass `stages` to `EditorContent` or `PlateView` for nested roots, overlays, external text hosts and hidden boundaries. Import the stages you use from `platejs/react`. Rename `renderUnknownElement` to `unknownWidget`. Move custom rendering callbacks into `registryWidgetAdapter({ renderElement, renderLeaf, renderText })`.

  Use `ElementNode` for element and ancestor types, `Descendant` for document nodes and `TextNode` for text. Import DOCX readers and writers from `platejs/docx`, browser paste handling from `platejs/docx/paste`, and sync server adapters from `platejs/sync/server`.

- [`6b1d519`](https://github.com/udecode/plate/commit/6b1d51928bc431c185447a82ebf424cdb508e81d) by [@zbeyens](https://github.com/zbeyens) – Keep text selected when a formatting menu closes and focus returns to the editor.

## 54.0.0-beta.106

## 54.0.0-beta.105

### Patch Changes

- [`eb632fd`](https://github.com/udecode/plate/commit/eb632fdb4f7fff415a8eb1ca272168377d56c758) by [@zbeyens](https://github.com/zbeyens) – Mark `platejs/sync/local` top-level plugin, port, and crypto initializers pure so importing `indexedDbStorageAdapter` or `memoryStorageAdapter` tree-shakes `LocalSyncPlugin`, E2EE crypto, and core editor modules.

## 54.0.0-beta.104

### Patch Changes

- [`4787367`](https://github.com/udecode/plate/commit/478736713e03279ca3da437712a37c98c5102350) by [@zbeyens](https://github.com/zbeyens) – Coalesce whitespace bridges and collapse low-overlap full rewrites in `diffWords` and `writeProposal` so tracked AI rewrites read as whole deleted and inserted runs instead of word-by-word interleaving.

- [`74c506e`](https://github.com/udecode/plate/commit/74c506ef7ff6f418d26b655435984893feb754d5) by [@zbeyens](https://github.com/zbeyens) – Fix `ListNumberWriter` host ownership, `display: list-item` bulleted updates, `defaultLevelStyles` reactivity, and dynamic compound overflow padding; restore `BaseListPlugin.update.set` level validation, mixed-kind and id-less list splitting, kind-change `listLevels` clearing, and explicit default-style override preservation; cache `BaseIndentPlugin` list-family lookups per sibling array

## 54.0.0-beta.103

### Patch Changes

- [`606e148`](https://github.com/udecode/plate/commit/606e148dbfa0ffb93b94a8dd227e6672b96bc1d7) by [@zbeyens](https://github.com/zbeyens) – Fall back to plain text when Workspace AI block Markdown serialization throws on a malformed node.

- [`5ca22b4`](https://github.com/udecode/plate/commit/5ca22b4d6f0b9a551a7433f68d7d12fd1b4cc4b4) by [@zbeyens](https://github.com/zbeyens) – Scope `SyncReactPlugin` remote selection decorations to their active root and affected blocks, and skip redundant full-document DOM refreshes for mark-only runtime decorators on mount and collapsed cursor updates.

- [`7ccd96c`](https://github.com/udecode/plate/commit/7ccd96cd4c5565375d9c6c94b164f85bb8f8f496) by [@zbeyens](https://github.com/zbeyens) – Unify DOM clip-chain, Shadow DOM flat-tree, cross-realm observer pooling, and single-frame read caching across `platejs/react`, `platejs/sync/react`, `platejs/ai/react`, `platejs/pagination/react`, and `platejs/ink/react`

## 54.0.0-beta.102

### Patch Changes

- [`1a4861c`](https://github.com/udecode/plate/commit/1a4861c7a2644549fbd0842bffeae7d14f3d42e4) by [@zbeyens](https://github.com/zbeyens) – Apply the first formatted paste synchronously when an editor mounts. DOM hosts can opt into measured virtualization, highlights, peer selection tracking, and drag handling through mount options.

## 54.0.0-beta.101

### Patch Changes

- [`74f7d77`](https://github.com/udecode/plate/commit/74f7d77469eb6aafbb4d9e2b87e002646e8196b2) by [@zbeyens](https://github.com/zbeyens) – Compile editor commands and queries with each kit. Editors created through `platejs` keep their existing command surfaces. The standalone history plugin now provides linear undo and redo, and sync adds collaborative replay.

  Linear history clears undo and redo when a structural edit skips history. This prevents an older command from changing the wrong node. Use `CollabHistoryPlugin` to rebase history across structural edits.

  Use the browser inspector from `platejs/testing` with the mount's `inspect` option. Pass a React renderer explicitly when rendering static content with React components.

- [`5244f86`](https://github.com/udecode/plate/commit/5244f862277aea2f58d0f088edbe461eb3da282e) by [@zbeyens](https://github.com/zbeyens) – Keep `domSpec.element` blocks on the native DOM path when `renderElement` is also provided, collapse plain unmarked text leaves to a single text host span, preserve virtualized scroll and slot positioning across focus and patches, clear detached editable DOM children and selection retainers on unmount, and avoid redundant virtualized layout and decoration refreshes.

## 54.0.0-beta.100

### Patch Changes

- [`81a0940`](https://github.com/udecode/plate/commit/81a09402c364be093e4d22e9a1be41124a3f00a3) by [@zbeyens](https://github.com/zbeyens) – Fix table rendering when `TableRowPlugin` or `TableCellPlugin` uses a lazy or custom React component without `domSpec`

- [`3a6f9ff`](https://github.com/udecode/plate/commit/3a6f9ffe52c6e0ebe0aee64f2da26e7b8f07966f) by [@zbeyens](https://github.com/zbeyens) –

  - Fix table row reconciliation and text-host stamping for custom `renderElement` tables
  - Honor `renderElement.domSpec` for native block rendering alongside React `renderElement` fallbacks
  - Fix `commit.changed.anchors()` reporting moved anchors on commits wrapped by `platejs/react`

- [`a47232e`](https://github.com/udecode/plate/commit/a47232e99d3c5bb239cb51f03f8bed51a4d14838) by [@zbeyens](https://github.com/zbeyens) –

  - Enforce recursive `elements.where` projection and write checks for nested elements in `defineLens`
  - Dispatch plugin `on.copy`, `on.cut`, `on.paste`, `on.compositionStart`, `on.compositionUpdate`, and `on.compositionEnd` handlers in `EditorContent`
  - Propagate non-hook component errors during `renderStaticHtml` instead of falling back silently
  - Resolve installed custom plugin APIs on `editor.api.<name>`, pass view-scoped editors into plugin `update` factories, skip block-level `insert` synthesis for inline elements, and map projected text leaves by origin in `createEditorView`

- [`1e56ccc`](https://github.com/udecode/plate/commit/1e56ccc8852ad09476f593b2ad8b651f9a6158c6) by [@zbeyens](https://github.com/zbeyens) –

  - Fix post-vNext regressions across pagination, indent tab stops, diff comparison, authored review, sync conflict recovery, comments, slash, details, horizontal rule, media URLs, and field validation
  - Enforce lens confinement and view-scoped read-only/suggesting guards in sync React helpers, anchor default `mailto:` URL checks, and fix partial diff/OT/HTML-parse/schema/markdown/React-subpath edge cases

- [`1d26bc6`](https://github.com/udecode/plate/commit/1d26bc6438e09e073c1789cf22a995d4f151a75b) by [@zbeyens](https://github.com/zbeyens) – Remove the `plitejs` runtime dependency and ship the unified engine directly from `platejs`.

- [`5c54d47`](https://github.com/udecode/plate/commit/5c54d47dd7bf524d18b5d81a84e1584eb1eebacf) by [@zbeyens](https://github.com/zbeyens) –

  - Keep Tab focus on the editor when switching back to a view with a saved caret inside an external text field.
  - Fix false missing-child errors when typing replaces a placeholder with editable text.
  - Preserve selections, comments and pending suggestions when editing across multiple views and nested documents.
  - Keep table spans, list indentation and formatting when pasting rich text.
  - Prevent changes outside a collaborator's assigned document view and stop sending updates after access expires.
  - Check HTML tags, attributes, links and styles before rendering static content.

- [`17f89b1`](https://github.com/udecode/plate/commit/17f89b15202a7c80379148398ee3358e0104bb7e) by [@zbeyens](https://github.com/zbeyens) – Replay and fold legacy v4 Durable Object SQLite log entries during room hydration in `platejs/sync/cloudflare`

## 54.0.0-beta.99

### Patch Changes

- [`bc7158e`](https://github.com/udecode/plate/commit/bc7158e6f160fbd177dc13250c974cd92e58ad32) by [@zbeyens](https://github.com/zbeyens) – Derive starter image attachment `mediaType` from verified `data:image/*` prefixes instead of client-supplied MIME strings

## 54.0.0-beta.98

### Patch Changes

- [`70399fe`](https://github.com/udecode/plate/commit/70399fe39e237849b60f988aea4912ecf3eb2fae) by [@zbeyens](https://github.com/zbeyens) – Guard keyboard handlers across board, database, and preview shortcuts when `keydown` events omit `event.key`.

## 54.0.0-beta.97

### Patch Changes

- [`9a06fab`](https://github.com/udecode/plate/commit/9a06fab0704e567ec5010517230fcc8facd499b6) by [@zbeyens](https://github.com/zbeyens) – Fix `BaseFindPlugin` match visibility checks to resolve top-level block hosts in each match's own root instead of the calling view's root, preventing Find from skipping nested-root and culled or virtualized board matches.

## 54.0.0-beta.96

### Patch Changes

- [`4eade7f`](https://github.com/udecode/plate/commit/4eade7f64398806d353a94d35054afad3f760b2f) by [@zbeyens](https://github.com/zbeyens) – Fix drags starting inside editor content and releasing on empty container space below the editor from appending a trailing paragraph and clearing the dragged selection (such as when painting with an armed Format Painter brush).

## 54.0.0-beta.95

## 54.0.0-beta.94

### Patch Changes

- [`5c61d1e`](https://github.com/udecode/plate/commit/5c61d1e236b3747587c90623f0b5a62bb5358b04) by [@zbeyens](https://github.com/zbeyens) – Support optional `dataUrl` image payloads on `PromptStashAttachment` and `StarterAttachmentRef` in `validateStarterChatTurnRequest`

- [`ff098c5`](https://github.com/udecode/plate/commit/ff098c55618cf52da1a2d248cce1030defba40cd) by [@felixfeng33](https://github.com/felixfeng33) – Support `listStyle: 'no-strikethrough'` and `'strikethrough'` on task lists in `BaseListPlugin`, HTML serialization, and DOCX export.

## 54.0.0-beta.93

## 54.0.0-beta.92

## 54.0.0-beta.91

### Patch Changes

- [`d424cbc`](https://github.com/udecode/plate/commit/d424cbcd2c71b468edbe8d831d2783b9ed1413e3) by [@zbeyens](https://github.com/zbeyens) – Mount the inner guest iframe in `buildNestedSrcdocShellHtml` with `srcdoc` assigned before DOM insertion to avoid an initial `about:blank` load race.

## 54.0.0-beta.90

## 54.0.0-beta.89

### Patch Changes

- [`d0e4014`](https://github.com/udecode/plate/commit/d0e40148732ce40f7ea60397ed515fc14e301234) by [@felixfeng33](https://github.com/felixfeng33) – Support `string | readonly string[]` triggers in `useCombobox` so CJK/IME currency variants (`¥`, `￥`, `＄`) can trigger `$` skill comboboxes alongside `$`, and revert CJK/IME currency delimiters from `MathRules.markdown`

## 54.0.0-beta.88

### Patch Changes

- [`564d7ce`](https://github.com/udecode/plate/commit/564d7cebc707f516f3152ea1a91653ac39071721) by [@felixfeng33](https://github.com/felixfeng33) – Support CJK/IME currency variants (`¥`, `￥`, `＄`) in `MathRules.markdown` inline (`$`) and default block (`$$`) input rules while keeping currency price text literal

## 54.0.0-beta.87

## 54.0.0-beta.86

## 54.0.0-beta.85

### Patch Changes

- [`2cfdf79`](https://github.com/udecode/plate/commit/2cfdf795633ed69c19c42317f313035915ada4ff) by [@zbeyens](https://github.com/zbeyens) –
  - Add `useEditorOverlay` and `useEditorOverlayOpen` in `platejs/react`, syncing `data-editor-overlay-open="true"` on the active mounted editor root so block hover chrome and tooltips suppress automatically while editor overlays are open.

## 54.0.0-beta.84

### Patch Changes

- [`80ade14`](https://github.com/udecode/plate/commit/80ade14433c487cf6b14f795e20c2c05845ebfd0) by [@zbeyens](https://github.com/zbeyens) – Remove top-level `await` from `platejs/markdown` optional peer loading so browser bundles stay synchronous ESM modules on iOS Safari while preserving lazy optional-peer error reporting in Node.js.

## 54.0.0-beta.83

### Patch Changes

- [`24a7756`](https://github.com/udecode/plate/commit/24a77564c956d70ebb39b7afa7d80a3c0a57f59b) by [@zbeyens](https://github.com/zbeyens) – Contribute block flow flags (`pageBreakBefore`, `keepWithNext`, `keepLinesTogether`) from `BasePageFlowPlugin` into `PaginationPlugin` so virtualized paged documents compute exact page counts on initial mount.

## 54.0.0-beta.82

### Patch Changes

- [`8d6118b`](https://github.com/udecode/plate/commit/8d6118b34acfd773af5c16524a0022b795e42b45) by [@zbeyens](https://github.com/zbeyens) – Fix ink strokes drawn around `[data-ink-box]` and void blocks being clipped by the block's own `overflow: hidden` box

## 54.0.0-beta.81

## 54.0.0-beta.80

### Patch Changes

- [`5a06339`](https://github.com/udecode/plate/commit/5a063396de1d6e3affe1103311d400b27b4ebd4e) by [@zbeyens](https://github.com/zbeyens) –
  - Add `createWorkspaceTransclusionHost`, `SyncedRootCache`, `SyncedRootSaveTracker`, `resolveSyncedRootReconciliation`, and `useWorkspaceTransclusionHost` to `platejs/workspace` and `platejs/workspace/react` for immediate single-tab SPA synced-block cache rehydration and multi-tab transclusion host coordination.

## 54.0.0-beta.79

### Patch Changes

- [`042d2f5`](https://github.com/udecode/plate/commit/042d2f56ce9d8b4816ce77c836470a87b02680fd) by [@zbeyens](https://github.com/zbeyens) –

  - Allow `NonPrintingPlugin` `Mod+Shift+P` shortcut to toggle non-printing characters in read-only views

- [`d349f6d`](https://github.com/udecode/plate/commit/d349f6d94ef8b1b1902c64592abc0e0150ae70c5) by [@zbeyens](https://github.com/zbeyens) –
  - Extend `platejs/ai` `createCitationSources` (`finalize` and `sanitizeEdits`) and export `stripCitationMarkers` to strip or remap inline `[n]` citation markers across structured `EditorEditItem` payloads and ungrounded assistant prose markers while preserving code blocks, escaped brackets, and Markdown links.

## 54.0.0-beta.78

### Patch Changes

- [`9672a7c`](https://github.com/udecode/plate/commit/9672a7c8969776bba80802179be4f6ddfaa9e31c) by [@zbeyens](https://github.com/zbeyens) – Add the `initials` field kind and structural field-preservation helpers (`extractFieldManifest`, `assertPreservedFieldIds`, `FieldManifestEntry`, and `FieldPreservationViolation`) to `platejs/field`.

- [`12d6e78`](https://github.com/udecode/plate/commit/12d6e78d7c0be266cb03c025218f1394b81b3d20) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `.rels`-only VBA macro and ActiveX quarantine detection and preserve single-row and single-column DOCX tables in `platejs/workspace/migrator`
  - Remove unused internal helper and constant exports from `platejs/workspace/migrator` (`readMigrationArchiveSafe`, `parseStrictFrontmatterLocal`, `classifyFrontmatterCloudSafeStrict`, `emitStrictFrontmatter`, `sanitizeMigratedSegment`, `sanitizeMigratedVaultPath`, `resolveMigrationLimits`, `decodeHtmlXmlEntities`, `normalizeUrlForCheck`, `scanMigrationXmlSafe`, `isDangerousCsvFormulaCell`, `sanitizeCsvExportCell`, `parseCsvTable`, `redactDlpText`, `DEFAULT_MIGRATION_LIMITS`, `HARD_MAX_ZIP_NESTING_DEPTH`, `DEFAULT_MIGRATION_DLP_DETECTORS`, and `DEFAULT_MIGRATION_CLOUD_SAFE_POLICY`)

- [`dc831b9`](https://github.com/udecode/plate/commit/dc831b97ef1bdd647060fad5eff0e9b02212fdd6) by [@zbeyens](https://github.com/zbeyens) – Infer `useWorkspaceAiSession` stream event, connector, and turn request types from arguments instead of requiring explicit type parameters.

- [`8ed01a6`](https://github.com/udecode/plate/commit/8ed01a665c9d1113a331d6262541df0996a0723b) by [@zbeyens](https://github.com/zbeyens) –

  - Add `markdownToPlainText`, `citationSnippet`, `clipCitationSnippet`, `createCitationSources`, and citation matching helpers to `platejs/ai`, stripping Plate custom MDX tags (`<ai_block>`, `<database>`, `<synced_block>`, `<callout>`, `<column_group>`, `<toc>`, `<file>`, `<bookmark>`) and deduplicating repeated page citations.

- [`cb02abc`](https://github.com/udecode/plate/commit/cb02abc1f74d89b0ee32f029153c6eecffa83696) by [@zbeyens](https://github.com/zbeyens) – Add headless Workspace AI external-store session runtime (`createWorkspaceAiSessionRuntime`, `useWorkspaceAiSession`, `readWorkspaceAiEditorSnapshot`) to `platejs/ai/workspace`, `platejs/ai/react`, and `platejs/ai`, and headless notification inbox triage controller (`createWorkspaceInboxController`, `useWorkspaceInbox`, optimistic list patchers, keyboard triage helpers, and comment reply request helpers) to `platejs/workspace` and `platejs/workspace/react`.

- [`51b4391`](https://github.com/udecode/plate/commit/51b4391e66070e8f1ebb7a4ee18eed06f023aa89) by [@zbeyens](https://github.com/zbeyens) – Add `executeWorkspaceVersionRestore` to `platejs/workspace` for settled snapshot restore orchestration with reversible undo/redo history actions.

## 54.0.0-beta.77

### Patch Changes

- [`4694a89`](https://github.com/udecode/plate/commit/4694a893cb1714b914f4d739283b0e2f7e5c2eeb) by [@zbeyens](https://github.com/zbeyens) – Add headless workspace action-menu resolution, filtering, dispatch, and read-only preview export-guard helpers to `platejs/workspace` and `platejs/workspace/react`

## 54.0.0-beta.76

### Patch Changes

- [`a533187`](https://github.com/udecode/plate/commit/a533187b025b03b935eac52cb2bbf13267f0c612) by [@zbeyens](https://github.com/zbeyens) – Add headless flat-list workspace sidebar tree projection, roving focus, recursive expand/collapse, recents/favorites projection, persisted sidebar store, row interaction, and sortable list DnD controllers to `platejs/workspace` and `platejs/workspace/react`

## 54.0.0-beta.75

### Patch Changes

- [`b7b37b4`](https://github.com/udecode/plate/commit/b7b37b4a1283c983134f0800bc0e2217e4f314d9) by [@zbeyens](https://github.com/zbeyens) –

  - Confine `commitBranch` receipts to the active lens view, refuse read-only targets with `'locked'`, and remove duplicate mutation-budget evaluation in `editor_edit`.
  - Forward `budget` on initial mount and `recordProviders` through `useEditorAgent`.
  - Honor pinned named roots in `editor_list_comments({ blockId })` and per-turn fresh lenses in `createSyncServerAgent` presence checks.
  - Enforce `additionalProperties: false` in editor tool input validation and preserve custom `blocks` schemas in `registerEditorTools` fallback catalogs.

- [`f8393f6`](https://github.com/udecode/plate/commit/f8393f69540adf0fdb788d41d78f54a036721c0f) by [@zbeyens](https://github.com/zbeyens) –

  - Unify `platejs/ai` onto `LocalEditorAgent` (`executeSync` and `commitBranch`), `getEditorTools`, and `parseEditorEdits`; remove the redundant `workspaceProtocol` exports (`AIEditPatch*`, `AIWorkspaceContext`, `applyAIEditPatches`, `commitAIEditBranch`, `getAIEditPatchSchema`, `parseAIEditPatches`, `serializeAIWorkspaceContext`).
  - Update `useEditorAgent` in `platejs/ai/react` to return `LocalEditorAgent`.
  - Enforce `MutationBudget`, pending-suggestion conflict checks, lens-pruned container guards, and direct-edit agent attribution across local and branch-bound edits.

- [`950bb13`](https://github.com/udecode/plate/commit/950bb132f7fc07d4e9abd77c960a5c9e4f965631) by [@zbeyens](https://github.com/zbeyens) – Harden `platejs/database` runtime, history, and view hooks, and remove internal runtime plumbing exports (`createDatabaseAutoUpdateController`, `appendRows`, `applyRowValues`, `writeTooBig`, `invertSchemaChange`, `labelForSchemaChange`, snapshot view/row mutation helpers, and history key/timeout constants) from the `platejs/database` barrel.

  **Migration:** Replace direct `createDatabaseAutoUpdateController` calls with `createDatabaseRuntime({ autofill })`.

- [`5240f78`](https://github.com/udecode/plate/commit/5240f780d58f5290997915cad1fd460868875f3e) by [@zbeyens](https://github.com/zbeyens) – Add opt-in `readOnly` support to plugin shortcuts, enable `CommentsPlugin` `mod+shift+m` in read-only views, guard `TablePlugin` read-only keydown writes, clear orphaned `outward`-affinity marks on delete, and clear active `NavigationFeedbackPlugin` range flashes on `editOnly` unmount.

## 54.0.0-beta.74

### Patch Changes

- [`22269ff`](https://github.com/udecode/plate/commit/22269ffe1f7ec947d018ca4cd5e6f49cb655d248) by [@zbeyens](https://github.com/zbeyens) –
  - Keep `usePath` equality callback stable across parent re-renders when using inline selectors

## 54.0.0-beta.73

### Patch Changes

- [`99b56db`](https://github.com/udecode/plate/commit/99b56db33230d5ee982b29a22e6c543a55b80ab8) by [@zbeyens](https://github.com/zbeyens) –
  - Isolate `platejs/workspace` and `platejs/workspace/react` default-template helpers from document-transforming template-gallery modules so app shells importing `useWorkspaceDefaultTemplate` or `isWorkspaceDefaultTemplate` do not pull core editor modules into initial route bundles.

## 54.0.0-beta.72

### Patch Changes

- [`9d104a2`](https://github.com/udecode/plate/commit/9d104a218cdca06d6b81af062781b865581312bf) by [@zbeyens](https://github.com/zbeyens) – Add headless workspace home-hub and template-gallery controllers (`platejs/workspace` and `platejs/workspace/react`)

## 54.0.0-beta.71

### Patch Changes

- [`905a369`](https://github.com/udecode/plate/commit/905a369edb9258f1a1808b006a1bc473ce1a84c0) by [@zbeyens](https://github.com/zbeyens) – Clear orphaned hard-affinity marks such as inline `code` and `kbd` when deletion removes the entire marked span

- [`be2786b`](https://github.com/udecode/plate/commit/be2786b0fbd6d6136801cdede4f35c8be4f5540e) by [@zbeyens](https://github.com/zbeyens) – Strip default black/white text colors and transparent/white backgrounds on HTML clipboard paste across all browsers while preserving highlights, shaded blocks/cells, and `parseHtml` round-trips

## 54.0.0-beta.70

### Patch Changes

- [`945c6c4`](https://github.com/udecode/plate/commit/945c6c4a140b136641cc6c8d9cb819127b360adc) by [@zbeyens](https://github.com/zbeyens) –

  - Separate multi-block comment excerpts with `·` in `BaseCommentsPlugin.api.begin()` and `fromDocxComments()` instead of concatenating sibling block text directly.

- [`1121ede`](https://github.com/udecode/plate/commit/1121ede59eeeb6d7074f86db66641ac44a2ddd61) by [@zbeyens](https://github.com/zbeyens) – Support non-collapsed inline `range` targets in `NavigationFeedbackPlugin.api.flashTarget` with live anchor tracking and view-scoped arrival highlight decorations.

## 54.0.0-beta.69

### Patch Changes

- [`d8bbe23`](https://github.com/udecode/plate/commit/d8bbe23ad3ad89ee84d85bbb58f5b08831f394fa) by [@zbeyens](https://github.com/zbeyens) – Ignore touch pointers in `NodeSelectionDrag` when starting on the editable root so single-finger touch scrolling on empty editor padding does not trigger marquee block selection.

## 54.0.0-beta.68

### Patch Changes

- [`a7f342a`](https://github.com/udecode/plate/commit/a7f342ae7b089a0280a0750a44dabe1d89ecab8d) by [@zbeyens](https://github.com/zbeyens) –

  - Fix partial `editOnly` object defaults (`editOnly: { on: false }`) in native BlockFlow rendering so omitted `render`, `inject`, and `slots` flags stay edit-only in read-only views.
  - Fix `inject.nodeProps` text injection matching for plain `nodeKey` and `styleKey` or `query`-only text plugins.
  - Harden `render.domSpec`, `Component.domSpec`, `wrapNodeChildren.domSpec`, and `render.useViewElementAttributes` by rejecting unsafe tags, event handlers, refs, and all reserved `data-editor-*` host attributes.
  - Align empty-`tags` `DOMLeafSpec` rendering across BlockFlow, React fallback, and `EditorStatic` without extra inner `<span>` wrappers or duplicate `domSpec` evaluations.

- [`498cfd0`](https://github.com/udecode/plate/commit/498cfd02344dffdac5e1cd8e0649413da28d54d5) by [@zbeyens](https://github.com/zbeyens) – Target enclosing `tableCell` elements with `LockPlugin`'s `Mod+Shift+L` shortcut across single-cell and multi-cell table selections

## 54.0.0-beta.67

### Patch Changes

- [`9b59846`](https://github.com/udecode/plate/commit/9b59846e1615b71ffb010bc49c2cfd04e237bf04) by [@zbeyens](https://github.com/zbeyens) – Forward `ArrowLeft`, `ArrowRight`, and `Backspace` keys to `useCombobox` `onKeyDown` handlers while a combobox popup is open so hierarchical menus can opt in to keyboard drill-in and back-out.

## 54.0.0-beta.66

### Patch Changes

- [`d51cd68`](https://github.com/udecode/plate/commit/d51cd683a6de113522813fd31cafaf3a16c86025) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `isPersistedDocument` from `platejs` and use it in `sanitizeImportDocument`.
  - Preserve WeakMap-attached records and `__proto__` record IDs across `migrateDocument` inputs and step outputs.

- [`af2fd55`](https://github.com/udecode/plate/commit/af2fd55466381871b51c694b2f630b3c6191a801) by [@zbeyens](https://github.com/zbeyens) –

  - Fix SSR `useLayoutEffect` warnings in `EditorRoot` and `EditorContent` providers
  - Fix `EditorProvider` `useEditorContainerRef()` returning `null` when passed a base editor from `useCreateEditor()`
  - Skip `EditorController` context subscriptions when an explicit `editor` or `target` is passed to `useSpeculativeLanes`, `useSpeculativeLane`, `useAnchorGeometry`, `useAnchorGeometryFrame`, `useRangeGeometry`, `useRangeAnchorGeometry`, `useRangeAnchorGeometryFrame`, `useLineBoxAnchors`, `useLineBoxAnchorsFrame`, `useRegisterAnchor`, and `useGlobalHistoryShortcuts`

- [`b8b423e`](https://github.com/udecode/plate/commit/b8b423e0fdacdf5d1aa3fbea173665db458a7e86) by [@zbeyens](https://github.com/zbeyens) – Add incremental `useDocumentStats` in `platejs/react`, `usePaginationZoom` and `useVisiblePageNumber` in `platejs/pagination/react`, and `useMarkdownSpanSession` in `platejs/markdown/react`

- [`3d0bf0d`](https://github.com/udecode/plate/commit/3d0bf0d334facdc540b844f91e9e07261c872bca) by [@zbeyens](https://github.com/zbeyens) – Add transactional optimistic document collection store (`createWorkspaceDocumentStore`, `createCoalescingWriteQueue`, `mergeDefinedFields`, `headerPatchMergeKey`, `buildWorkspaceBreadcrumbs`, `filterWorkspaceLinkSuggestions`, `resolveWorkspaceDocumentAccess`) to `platejs/workspace` and unified editor-bridge shells (`WorkspaceEditorShell`, `WorkspacePlaceholderPlate`, `WorkspaceReadOnlyPlate`, `WorkspaceAuthoredAccessSync`, `WorkspaceRoomEventsBridge`, `useWorkspaceRemoteHydration`, `WORKSPACE_LOADING_EDITOR_ID`) to `platejs/workspace/react`.

## 54.0.0-beta.65

### Patch Changes

- [`96a1e8f`](https://github.com/udecode/plate/commit/96a1e8fe0993c4a6ddbe7378f003a4aba9eb07bd) by [@zbeyens](https://github.com/zbeyens) –

  - Add `BaseLinkPlugin.api.parseDraft(input)` to normalize and validate link form drafts against `allowedSchemes` with safe percent-encoding and structured `empty`, `invalid`, and `disallowed` failure reasons.
  - Emit persisted HTML `id` anchors on `BaseBookmarkPlugin` and durable non-fill `BaseHeadingPlugin` elements without conflicting `id` writes, and resolve persisted `#heading-<id>` links (including percent-encoded IDs) in DOCX export.
  - Resolve owner-window `requestAnimationFrame` and `matchMedia` safely in `BookmarkPlugin.api.jump` and `navigateToTocHeading`, and preserve root scope in `BookmarkPlugin.api.jump`.

- [`04f4108`](https://github.com/udecode/plate/commit/04f4108bdda2e5e34dde69b914ce4653f0e4d50e) by [@zbeyens](https://github.com/zbeyens) – Add headless workspace sidebar tree navigation, DnD reparenting/reordering, keyboard traversal, Trash query filtering, and responsive resizable/mobile full-width sheet layout controllers to `platejs/workspace` and `platejs/workspace/react`

## 54.0.0-beta.64

### Patch Changes

- [`7acc05a`](https://github.com/udecode/plate/commit/7acc05a1ecf4acba9b5a15f1fe8dc27ef68a8eaa) by [@zbeyens](https://github.com/zbeyens) – Add shared `DocShareClient` transport helpers (`fetchDocShareBundle`, `consumeShareTokenFromHash`, `getOrCreateShareRedemptionId`, `redeemShareToken`, `createDefaultDocSharePolicy`, `createDocShareDialogHandlers`) to `platejs/doc-share` and `buildQrSvgPath` to `platejs/e2ee-vault`

## 54.0.0-beta.63

### Patch Changes

- [`b6185f2`](https://github.com/udecode/plate/commit/b6185f242b1d0c39e1c3126f8e3ffee391ad4cad) by [@zbeyens](https://github.com/zbeyens) –

  - Widen `compileEditor` `plugins` to accept `RuntimePluginReference[]` and initialize host `userId` and model accessors during schema compilation to match `createEditor`.

- [`42fd34f`](https://github.com/udecode/plate/commit/42fd34fed4e5c29490ec6d65e50278979c75e28f) by [@zbeyens](https://github.com/zbeyens) – Export `LIVE_BLOCK_SPEC_SCHEMA_VERSION` and `normalizeLiveBlockSpec` from `platejs/explainer` to upgrade legacy persisted live block card specs to the canonical schema version

- [`8823195`](https://github.com/udecode/plate/commit/88231957703b2dafc7e90e3455a8e8328fd8cdc8) by [@zbeyens](https://github.com/zbeyens) – Add transport-agnostic document save-queue (`createWorkspaceSaveQueue`, `retryWorkspaceSaveUntilDecided`), zero-runtime-dependency lazy history coordinator (`platejs/history/lazy`), and neutral version-history grouping, selection, and restore-replay primitives (`groupWorkspaceVersionEntries`, `resolveWorkspaceVersionSelection`, `createWorkspaceVersionRestoreHistoryAction`) to `platejs/workspace`

## 54.0.0-beta.62

## 54.0.0-beta.61

### Patch Changes

- [`97653d0`](https://github.com/udecode/plate/commit/97653d0bef873080904833bc96910adfced90296) by [@zbeyens](https://github.com/zbeyens) – Export pure live block path, URL, SpecStream, CRDT state merge, Markdown/plain-text, and workbook What-If helpers from `platejs/explainer`

- [`eacb837`](https://github.com/udecode/plate/commit/eacb83722d24274af8aa57d6116b3a89dabe8204) by [@zbeyens](https://github.com/zbeyens) –
  - Check all ranges of `MultiRangeSelection` and cells of `GridCellSelection` in `BaseLockPlugin` lock queries.
  - Prevent `NodeSelectionDrag` marquee drags and focus restores on DOM-frozen editables and restrict `NodeSelectionHighlight` to block node selections.

## 54.0.0-beta.60

### Patch Changes

- [`e68b10f`](https://github.com/udecode/plate/commit/e68b10f4a1dcabe3285cad4bdce141c0cffb47f1) by [@zbeyens](https://github.com/zbeyens) – Add deterministic offline AI demo responder subpath (`platejs/ai/demo`) and neutral client-side document export primitives (`exportWorkspaceDocument`, `downloadWorkspaceExport`, `useWorkspaceExport`, safe CSV/HTML/filename/Content-Disposition helpers) to `platejs/workspace` and `platejs/workspace/react`

- [`401e960`](https://github.com/udecode/plate/commit/401e960b9fa1ed1df74dd89a0527cb21becaba03) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve table column alignment (`:---`, `:---:`, `---:`) from HTML `align` and `text-align` alongside `colSpan`/`rowSpan` grids and `<tfoot>` visual order in Markdown serialization
  - Separate compact `<dl>`/`<dt>`/`<dd>` terms and definitions inside block containers and table cells, and suppress empty inline `<code>` backticks
  - Skip zero-height hidden diagram source nodes when jumping to matches in `BaseFindPlugin`

- [`8f2dafe`](https://github.com/udecode/plate/commit/8f2dafe478e27f8dac3e0e76233e32545276a979) by [@zbeyens](https://github.com/zbeyens) – Delegate `platejs/pagination/react` `usePageBox` and `PageOverlay` to `plitejs/pagination/react` without private Plite DOM selectors, and remove the duplicate reversed-argument `resolveBlockSectionIndex` export from `platejs/page-chrome` (import `resolveBlockSectionIndex` from `platejs/pagination`).

- [`e51e83a`](https://github.com/udecode/plate/commit/e51e83a2eed94f059187ec08608504579e24631d) by [@zbeyens](https://github.com/zbeyens) –

  - Add `useTocHeadings`, `useTocActiveHeading`, and `navigateToTocHeading` to `platejs/toc/react` for shared outline heading subscriptions, scroll-spy with click-pinning, and reveal-aware heading navigation.
  - Fix `useTocHeadingPage` and `TocPlugin` fold placeholder updates when extending `BaseTocPlugin` via `toReactPlugin` or updating `renderFoldPlaceholder` via `store.set`.
  - Remove internal-only `tocPageFlowIndex`, `TocPageFlowBlockHint`, `TocPageFlowSnapshot`, and `BaseTocPlugin.read.blockKey` exports from `platejs/toc`.

- [`1b779ec`](https://github.com/udecode/plate/commit/1b779eca49e735ad8624b9f83b52180557d7b1be) by [@zbeyens](https://github.com/zbeyens) – Add neutral workspace document session and mutation primitives (`createKeyedWriteQueue`, `createDocumentTitleBurstController`, `runDocumentReplay`, `classifyDocumentReplayError`, `findCachedDocumentSummary`, `moveDocumentInLists`, `computeDocumentSyncState`, `createLocalDocumentSaver`, `attachSyncedEditorHistory`, `createDocumentHistoryEffectHandler`, `registerDocumentHistoryEffects`, `attachDocumentRoomCatchUp`, `hasUnsavedDocumentChanges`) in `platejs/workspace` and React hooks/bridges (`useDocumentTitleBurst`, `useWorkspaceLocalSave`, `useWorkspaceSyncSession`, `WorkspaceHistoryBridge`) in `platejs/workspace/react`.

## 54.0.0-beta.59

### Patch Changes

- [`f5d6de8`](https://github.com/udecode/plate/commit/f5d6de8e6a23ab99f13749d35de693d9a86049ee) by [@zbeyens](https://github.com/zbeyens) – Use a `^3.2.3` range for `csstype` and allow `diff-match-patch-ts` v1 and v2 as optional peers to prevent duplicate type installs and npm `ERESOLVE` conflicts.

## 54.0.0-beta.58

### Patch Changes

- [`f844761`](https://github.com/udecode/plate/commit/f844761bae96a0510232e9ee3affc435371b6844) by [@zbeyens](https://github.com/zbeyens) – Add Workspace AI HTTP/NDJSON/SSE client, attachment serializer, error normalization, and preference storage helpers to `platejs/ai/workspace`

## 54.0.0-beta.57

### Patch Changes

- [`ff6dc44`](https://github.com/udecode/plate/commit/ff6dc4441700db20984e32dd74cdac07b566146d) by [@zbeyens](https://github.com/zbeyens) – Expose ResizeObserver-measured `effectiveScale` (`pageRect.width / pageWidthPx`) on `PageBox` from `usePageBox` in `platejs/pagination/react` and track ancestor zoom mutations and surface resizes cleanly.

- [`7a35ec9`](https://github.com/udecode/plate/commit/7a35ec930a25237900643280ab0869ecf2e16787) by [@zbeyens](https://github.com/zbeyens) – Add local workspace store queue, 3-way unpersisted state merge, and bounded import sanitizer helpers to `platejs/workspace`

## 54.0.0-beta.56

### Patch Changes

- [`aa86ce6`](https://github.com/udecode/plate/commit/aa86ce69c1de0e4e09822cd079529d9082afe537) by [@felixfeng33](https://github.com/felixfeng33) – Select newly inserted or replaced text after applying an inline AI draft (`AIPlugin.api.apply`) instead of collapsing the caret to the end.

## 54.0.0-beta.55

## 54.0.0-beta.54

### Patch Changes

- [`2e6c48b`](https://github.com/udecode/plate/commit/2e6c48bdacd557f034b06cfdb679f85f27b58a60) by [@zbeyens](https://github.com/zbeyens) – Add `MediaGuardPlugin` to `platejs/media` for transaction-level media URL policy validation, empty-container refilling, local upload deferral, and capped abortable remote-image rehosting

## 54.0.0-beta.53

## 54.0.0-beta.52

### Patch Changes

- [`84c6b20`](https://github.com/udecode/plate/commit/84c6b2080e1752f2449fb96c825e4693ab9c6717) by [@zbeyens](https://github.com/zbeyens) – Expose rendered viewport `margins` (`PageBoxMargins`) and `pageIndex: 'visible'` scroll tracking on `usePageBox` and `PageOverlay` in `platejs/pagination/react`.

## 54.0.0-beta.51

## 54.0.0-beta.50

### Patch Changes

- [`c9ecf13`](https://github.com/udecode/plate/commit/c9ecf13759fd64cc24d42c533f26f8aa3208a12d) by [@zbeyens](https://github.com/zbeyens) –
  - Publish comment anchor, orphan, and CRDT thread updates once per editor commit instead of firing intermediate notifications before reconciliation completes.
  - Preserve CRDT comment anchor convergence across unresolved hydration, anchor detachment, and failed live re-anchors.

## 54.0.0-beta.49

### Patch Changes

- [`8749612`](https://github.com/udecode/plate/commit/8749612066eefae21229b004741c39404c38a775) by [@zbeyens](https://github.com/zbeyens) –
  - Add `createDatabaseRuntime` to `platejs/database` for transport-agnostic per-database FIFO mutation queuing, optimistic snapshot patching, cell and structural undo/redo replay, abort reconciliation, and queue-head autofill revalidation.
  - Enforce single-deadline admission queuing in `createDatabaseHistory().createAction` and add queue-head `revalidate` support to `createDatabaseAutoUpdateController` commits.

## 54.0.0-beta.48

## 54.0.0-beta.47

### Patch Changes

- [`30cbff7`](https://github.com/udecode/plate/commit/30cbff70c1aa1a1cc9a73313c811b3ac493773b5) by [@felixfeng33](https://github.com/felixfeng33) –
  - Fix invisible caret when clicking inside a merged table cell

## 54.0.0-beta.46

### Patch Changes

- [`23f360c`](https://github.com/udecode/plate/commit/23f360c62b577cd177dfe903539f76e8364aefba) by [@zbeyens](https://github.com/zbeyens) –

  - Unify read-only `groupBy` and `setGroupBy` state inside `useDatabaseView` and add `afterRowId` support to `addNewRow`.
  - Prune unused internal helper exports from `platejs/database` and remove unused `createMemoryDatabaseListHook` from `platejs/database/react`.

- [`e18028f`](https://github.com/udecode/plate/commit/e18028f246b6c57fa11f9f1ed13e5ae4e8175817) by [@zbeyens](https://github.com/zbeyens) – Strip browser-serialized computed default text colors, white canvas backgrounds, default `medium` font size, UA default serif font family, and `start` text alignment on HTML clipboard paste while preserving intentional author colors, highlights, shaded cells, and direct HTML parsing.

## 54.0.0-beta.45

### Patch Changes

- [`53fe7fc`](https://github.com/udecode/plate/commit/53fe7fc63b865e6558edd41ddc4ae542ed5043f5) by [@zbeyens](https://github.com/zbeyens) – Add headless table lock-state (`read.lockState`), leading header-row count (`countTableLeadingHeaderRows`), and React table view-controller hooks (`useHasTables`, `useTableActiveOverlay`, `bindPassiveTableElement`, `schedulePassiveTableSync`, `useTableSurface`, `useTableToolbarDismissal`, `useTableFloatingToolbar`, `useTableToolbarState`, `useTableSplitCell`), and default `useTableControls` axis lock checks to installed `BaseLockPlugin`.

## 54.0.0-beta.44

### Patch Changes

- [`8bcce3b`](https://github.com/udecode/plate/commit/8bcce3b53fc2d6337df9414d0ad6e5b0dccd6816) by [@zbeyens](https://github.com/zbeyens) – Strip trailing empty paragraphs and trailing hard breaks from AI draft output before previewing or applying replacements so Accept keeps the caret at the end of the replaced text.

- [`c8765f7`](https://github.com/udecode/plate/commit/c8765f71878a869334c4930927eac5afcbc98e46) by [@zbeyens](https://github.com/zbeyens) – Forward `unknownRecords` in `createEditor` options and re-export Plite unknown-record policy types so minimal diff and read-only snapshot editors can project undeclared non-`authored-*` record sets cleanly.

## 54.0.0-beta.43

### Patch Changes

- [`e76b633`](https://github.com/udecode/plate/commit/e76b633dca235988ef7d5532783666be4ef1db9f) by [@zbeyens](https://github.com/zbeyens) – Add `BaseLockPlugin.api.subscribeRefusals` for normalized lock-refusal subscriptions and a configurable `Mod+Shift+L` toggle shortcut on `LockPlugin`

- [`4975acb`](https://github.com/udecode/plate/commit/4975acb8b9a225563bdf508f53f302d79b2f10c2) by [@zbeyens](https://github.com/zbeyens) – Add reactive `usePageBox` hook and zoom-invariant `PageOverlay` slot to `platejs/pagination/react` so page-anchored overlays track the active page's rendered content box and automatically portal out of ancestor CSS zoom or fixed-containing-block transforms.

## 54.0.0-beta.42

### Patch Changes

- [`8ea4b8a`](https://github.com/udecode/plate/commit/8ea4b8aa51cad3435d43b571ec10ec37d8ea6272) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `interpolateExplainerLatex` adding a space after thousands commas in formatted numeric parameters.
  - Improve inactive node and edge opacity in rendered Mermaid walkthrough diagrams so upcoming steps stay legible.

- [`863fc24`](https://github.com/udecode/plate/commit/863fc24c7329e22c3c2e4222414a72811422dfee) by [@zbeyens](https://github.com/zbeyens) –

  - Add `createMarkdownSpanSession` to `platejs/markdown` for deterministic block/list ID rebinding and span-preserving Markdown round-trips
  - Add `exportPagedDocx` to `platejs/docx/export` to refresh caption bookmarks, cross-reference labels, and `layout.page` settings before exporting a `.docx` Blob

- [`8cc5d9b`](https://github.com/udecode/plate/commit/8cc5d9b4bb49838eeafcdfef35b9a8439e71742d) by [@zbeyens](https://github.com/zbeyens) –
  - Remove zero-caller `createArtifactTurnController` (and its 8 types) plus `extractAIPlainText` from `platejs/ai`, dropping `platejs/workspace` and `platejs/workspace/history` from `platejs/ai`'s entrypoint dependencies.
  - Re-export `useRangeGeometry` from `platejs/react` and back `useEditorAgentCaretGeometry` on it.
  - Enforce session-bound `AIPlugin.api.start`, read-only view guards across `AIPlugin` and `decideChange`, and guard-refusal preservation on `discard`/`hide`/`reset`.
  - Fix Copilot inline footnote plain-text extraction to resolve the configured footnote reference type and read `ref`.

## 54.0.0-beta.41

### Patch Changes

- [`4ca9c07`](https://github.com/udecode/plate/commit/4ca9c0729ee1913791e72046e3ac9b05248c915f) by [@zbeyens](https://github.com/zbeyens) – Fix `useEditorReadOnly()` hydration mismatches under `EditorRoot` when server-rendered HTML hydrates in the browser

- [`8d3e7fc`](https://github.com/udecode/plate/commit/8d3e7fcbf182712795b5da37b319991a681429b6) by [@zbeyens](https://github.com/zbeyens) – Route adjacent-line ink contour joins directly between overlapping or facing corners so wrapped loops stay off unmarked words

- [`ea49a53`](https://github.com/udecode/plate/commit/ea49a53b237378e1a82d43dafbc44d71527d263e) by [@zbeyens](https://github.com/zbeyens) – Resync ink geometry on `visualViewport` zoom and orientation changes, and anchor single strokes that span both text paragraphs and adjacent media void blocks.

- [`7c4a09c`](https://github.com/udecode/plate/commit/7c4a09c5ef2b3e1fecc5ca389b200ff13faa48f2) by [@zbeyens](https://github.com/zbeyens) – Unify `platejs/page-chrome` on edge-safe `plitejs/pagination` settings, section projection, metrics, and Word/OOXML page numbering, and align `platejs/pagination` exports with the simplified pagination surface.

  **Migration:** Import `DEFAULT_PAGE_SETTINGS`, `pageSettingsCodec`, `PageSettings`, `PageSectionSettings`, `PageMargins`, `PageNumbering`, `PageNumberPosition`, `PageOrientation`, `PagePreset`, `PageSizePx`, `PageStoryRoots`, and `PageColumns` from `platejs/pagination` instead of the removed `DEFAULT_PAGE_CHROME_SETTINGS`, `decodePageChromeSettings`, and `PageChrome*` duplicates on `platejs/page-chrome`. Replace `PaginationRenderFloatProps` and `createPaginationLineBreakDecorations` usages (uncalled surfaces removed).

- [`4fda58b`](https://github.com/udecode/plate/commit/4fda58b2e42fc6c9ae4d1bf524250938839c5017) by [@zbeyens](https://github.com/zbeyens) – Support `setData` comment commands (`setMessageData` and `setThreadData`) in `parseCommentCommand` and `decideCommentCommand`, allowing reaction toggles and metadata updates with authorship and stale-state checks

- [`c155683`](https://github.com/udecode/plate/commit/c1556835051b8ef9ce4a146f7013612fd6c137cd) by [@zbeyens](https://github.com/zbeyens) – Add database schema/view inversion helpers and unified tainted undo action creation (`createAction`) to `platejs/database`

- [`7b9ed79`](https://github.com/udecode/plate/commit/7b9ed79a445d69e265be0bbcb0b44bdc4c8e95aa) by [@natamox](https://github.com/natamox) – Include optional `contentEditable?: false` on `RenderElementProps['attributes']` to reflect Plite's non-editable default for inline-void elements.

- [`805131a`](https://github.com/udecode/plate/commit/805131aedbf0bfcd0d966882d1bde4f45c33b432) by [@zbeyens](https://github.com/zbeyens) – Remove remaining `lodash` runtime imports from table and AI modules

- [`e34babf`](https://github.com/udecode/plate/commit/e34babfa07ff2886496c8265a523e611e56d341f) by [@zbeyens](https://github.com/zbeyens) – Resolve `HtmlPlugin` and `platejs/html` to a native inert `DOMParser` / `<template>` backend under the `"browser"` export condition (keeping CSS style inlining, full-tree sanitization, `[data-editor="true"]` root rules, and byte/node/depth limits while dropping `parse5` and `entities` from browser bundles; `workerd`, `worker`, `node`, and `default` stay on `parse5`). In browser builds, `parseHtml` and `editor.api.html.parse` omit `html-parser-recovery` diagnostics and report tree-path locations for `html-unsafe-content`; import `platejs/html/parse5` when you need `parse5` recovery diagnostics and UTF-16 code-unit source locations in the browser.

- [`bd4ea7f`](https://github.com/udecode/plate/commit/bd4ea7fa51fab277cb38cc7d7f078b0e8f0554a5) by [@zbeyens](https://github.com/zbeyens) – Re-export `createHistoryCoordinator`, `HistoryCoordinatorEnsureMountedInfo`, `HistoryCoordinatorEnsureMountedResult`, `GlobalHistoryTarget`, and updated `useGlobalHistoryShortcuts` and `useEditorHistory` coordinator support from `platejs/history`.

- [`0461a26`](https://github.com/udecode/plate/commit/0461a263a2c13299d680f2d894dc125d78e35e0e) by [@zbeyens](https://github.com/zbeyens) – Add pen brush styles (`solid`, `fountain`, `calligraphy`, `pencil`, `dashed`, `dotted`), highlighter-only eraser filtering (`only: 'highlighter'`), an ephemeral synced laser pointer tool (`{ type: 'laser' }`), and chronological freehand stroke replay (`InkPlugin.api.replayMarks` / `stopReplay`).

- [`b394752`](https://github.com/udecode/plate/commit/b394752f55273cea3a929311b9a49a5dc154ddbb) by [@zbeyens](https://github.com/zbeyens) – Preserve ink marks across Copy, Cut, Paste, partial-span Paste, and block Duplicate with single-step undo

- [`b651022`](https://github.com/udecode/plate/commit/b651022a7b8b5302f2a1c695cd7ad5166e31f72c) by [@zbeyens](https://github.com/zbeyens) – Fix ink clipboard and stroke-text validation: preserve `brush.style` and partial inline `voids` across copy/paste, ignore malformed `application/x-editor-ink` clipboard payloads without throwing, and reject invalid brush styles, non-positive sizes or opacities, and inverted timings in `decodeInkStrokePayload`.

- [`71f62ca`](https://github.com/udecode/plate/commit/71f62cad0e643d0c8121480651a74858499779a8) by [@zbeyens](https://github.com/zbeyens) – Add remote deletion convergence for synced ink marks, live collaborative pen presence over `SyncPlugin` pointers, per-author ink visibility filtering (`hiddenAuthors`, `setHiddenAuthors`, `toggleAuthor`), and a normal-mode hover attribution card with `Alt+click` mark selection.

- [`37d2779`](https://github.com/udecode/plate/commit/37d27797cb476bab4efa22e0a491effe711830e1) by [@zbeyens](https://github.com/zbeyens) –

  - Clip cross-page ink strokes cleanly across page headers, footers, footnotes, and top/bottom page margin bands in `PaginationSurface`.
  - Overlay ink SVGs directly onto matching rendered HTML blocks in `renderStaticHtml(..., { includeInk: true })` (with a standalone section fallback only for unmatched blocks).
  - Support `exportDocx(..., { includeInk: true })` by embedding passive PNG ink drawings right after their anchored paragraphs.

- [`8477166`](https://github.com/udecode/plate/commit/847716624d4ad66308e51dca3827b9aee4eeb75d) by [@zbeyens](https://github.com/zbeyens) – Fix ink placement on hidden text blocks, CSS-scaled lasso drag and brush cursor alignment, margin clipping inside scroll and column containers, stale void ink after media source or crop changes, and 1-tap mark selection in Lasso

- [`75ccea0`](https://github.com/udecode/plate/commit/75ccea043df637b9405f396a3f0ac9d0d5e7c284) by [@zbeyens](https://github.com/zbeyens) – Add print visibility toggle (`printInk` / `InkPlugin.api.setPrintInk`), pure-JS static HTML ink SVG export (`renderInkDocumentSvg` and `renderStaticHtml(..., { includeInk: true })`), and pagination page-break gutter splitting for strokes crossing `[data-editor-page-gutter]` bands.

- [`c01f11c`](https://github.com/udecode/plate/commit/c01f11cc5024e0431fe211a2f982d8f478a752d8) by [@zbeyens](https://github.com/zbeyens) – Add an interactive draggable and rotatable on-screen straightedge ruler (`InkRulerState` and `InkPlugin.api.setRuler`) with magnetic edge snapping while drawing, plus full 8-handle resize and top rotation handles on lassoed ink selections.

- [`9a59062`](https://github.com/udecode/plate/commit/9a59062f4719db64336066ac0e8429cb1c521cbc) by [@zbeyens](https://github.com/zbeyens) – Add hold-to-snap Smart Shapes (circles, ellipses, rectangles, arrows), baseline-snapping Smart Highlighter, stylus tilt pressure modulation and barrel-button quick lasso, headless `updateMarks` and `duplicateMarks` edits, lasso bounding-box corner resize handle, and `mode: 'partial'` segment-splitting eraser.

- [`cd8ae9a`](https://github.com/udecode/plate/commit/cd8ae9a946845dc65068b96621a52d68e026b2a3) by [@zbeyens](https://github.com/zbeyens) –

  - Add predictive stylus ink preview (`getPredictedEvents()`), 2-finger tap undo, 3-finger tap redo, pinch-zoom cancel passthrough, `InkPlugin.api.toggleLastTool()`, keyboard mark traversal (`Tab` / arrow-key nudge with `aria-live` announcements), and vertical writing-mode plus mixed-bidi layout measurement.

- [`442b59c`](https://github.com/udecode/plate/commit/442b59c9037c989bb92239b835aabb07c1b6197d) by [@zbeyens](https://github.com/zbeyens) –

  - Remove internal-only `platejs/interchange` mirror exports to match `plitejs/interchange`.

- [`716c3da`](https://github.com/udecode/plate/commit/716c3da3f6e159f6efc65d5342388f31471ea96b) by [@zbeyens](https://github.com/zbeyens) – Scope inline AI edits to the selected substring within a block instead of rewriting the entire block

- [`98b836a`](https://github.com/udecode/plate/commit/98b836aeea162e015364d94f476787f505762398) by [@zbeyens](https://github.com/zbeyens) – Adopt capability-subset live sync (`SYNC_PROTOCOL = 5`), default `unknown: 'preserve'` on named schemas, and opaque unknown rendering:

  - Remove the `schema-lens` re-exports, `SyncSchemaBoundary`, `SyncServerOptions.schemaLenses`, `LocalOplogOptions.schemaLenses`, and `SchemaLens` steps from `DocumentMigrationStep`.
  - Add `unknown?: EditorSchemaUnknownPolicy` to `EditorApplicationSchema` (defaulting named schemas with `id` and `version` to `unknown: 'preserve'`) and mark default block content rules `open: true`.
  - Forward `renderUnknownElement` on `EditorRoot` and `EditorContent` and re-export `RenderUnknownElementProps` and `RenderUnknownElementRenderer` from `platejs/react`.
  - Replace `'schema'` with `'protocol'` and `'unservable'` in `SyncStoppedReason` and `RefusedReason`.

- [`48ac95d`](https://github.com/udecode/plate/commit/48ac95db97d117f093457f9710d8aad80f4ddac5) by [@zbeyens](https://github.com/zbeyens) –

  - Avoid inserting an empty trailing paragraph when clicking below the last block in `AuthoredPlugin` suggesting mode (`focusOrAppendTrailingBlock` places the caret at the end of the last block instead of creating an empty suggestion).
  - Extract leading emoji icons from `<aside>🔥 Text</aside>` and `<aside><p>🔥 Text</p></aside>` callout HTML during paste without requiring a `<br>` separator.

- [`a89a52f`](https://github.com/udecode/plate/commit/a89a52f90c3fe73a4de0b06faf47d7eb4fda0bd3) by [@zbeyens](https://github.com/zbeyens) – Mirror `plitejs/workspace/query` hardening and API removal in `platejs/workspace/query`:

  - Remove re-exports for Worker RPC (`createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`), multi-tab query proxies (`mountMultiTabQueryStore`, `coordinatedWorkspaceQueryStore`), `fuseReciprocalRank`, `hybridSearchDocs`, `VectorIndexAdapter`, `storeBlocks`, and `LiveQuerySpec` `pivot` / `schedule` / `groupedTopK` / `interval` stages
  - Require atomic `SqliteQueryDriver.batch` and expose v4 sensitivity confinement, `aggregateRecords` `orderBy[].nulls`, and `LiveQueryAggregateSpec.maxGroups`

- [`69e44a5`](https://github.com/udecode/plate/commit/69e44a52e2dc13d73f00e52bfaf1d532421c66f3) by [@zbeyens](https://github.com/zbeyens) – Mirror the `plitejs/workspace` domain subpath split and runtime detachment across `platejs/workspace/*` and `platejs/sync/server`.

  - Add `platejs/workspace/{context,diagnostics,fs,history,local,multibuffer,search,skeleton,transclusion}` identity mirrors and move federated external-mount re-exports to `platejs/sync/server`, keeping `createWorkspace`, `createPlateDocProjection`, `extractPlateDocProjection`, core graph/index/shape/transport primitives, and CloudSafe frontmatter evaluators on `platejs/workspace`.
  - Follow the `plitejs/workspace` standalone factory and teardown contract: `createWorkspaceBranch(workspace)`, `openDocumentSkeleton(workspace, idOrUrl, options?)`, `attachWorkspaceCoordinator(workspace, coordinator, options?)`, positional `openWorkspaceFilesystemBridge(workspace, options)`, and `destroy()` on `MultiBuffer`, `WorkspaceTransclusionController`, and `WorkspaceDiagnosticsConnection`.

- [`f210f06`](https://github.com/udecode/plate/commit/f210f06649af959ab4777c35e2ffd4ae5a9c2855) by [@zbeyens](https://github.com/zbeyens) – Preserve column widths when splitting a 1x1 table cell into columns on tables without explicit `columnWidths`

## 54.0.0-beta.40

### Patch Changes

- [`674c595`](https://github.com/udecode/plate/commit/674c595a6169220377f7b1dc8605ef319b98be9a) by [@zbeyens](https://github.com/zbeyens) – Fix `BaseBookmarkPlugin` duplicating bookmark slugs on Enter splits, block duplicates, direct writes, and colliding HTML pastes, and reveal collapsed blocks when scrolling in `BookmarkPlugin.api.jump`.

- [`127b535`](https://github.com/udecode/plate/commit/127b535b2600a58d81fa3dbc7ef22b4db00196c2) by [@zbeyens](https://github.com/zbeyens) – Anchor multi-block range comments in `useCommentThreadIndex().blockThreads` to only their first shown top-level block so collapsed right-margin discussion badges render once per comment and re-anchor when the first block is emptied or removed.

- [`05f91ea`](https://github.com/udecode/plate/commit/05f91eaab68fe1e9cc3e311623dfcfa30ef1f2a9) by [@zbeyens](https://github.com/zbeyens) – Remove `lodash` runtime imports from core `platejs`, `platejs/react`, `platejs/static`, comments, and media modules to shrink browser consumer bundles.

- [`ecf342b`](https://github.com/udecode/plate/commit/ecf342b425ea1db77ae251af01f9fd4d7f52e682) by [@zbeyens](https://github.com/zbeyens) – Re-export `HistoryBatchEntry` from `platejs/history` and fix Shadow DOM overlay detection in `useGlobalHistoryShortcuts` and `hasOpenBlockingOverlay`

- [`fc5b3e7`](https://github.com/udecode/plate/commit/fc5b3e790f4f593ce5ea0b5a9337b9e3b2711285) by [@zbeyens](https://github.com/zbeyens) – Record comment `resolve` and `reopen` in session undo (with per-call `history` option), remove `BaseDatabasePlugin` `replayWrite` store/API, and return native `skipped` results from `createDatabaseHistory`

  **Migration:** Register database history replay directly with `editor.api.history.register(databaseWriteEffect, { replay: history.replayWrite })` instead of setting `replayWrite` on `BaseDatabasePlugin` state.

- [`3fa3d25`](https://github.com/udecode/plate/commit/3fa3d25886c337b278abe59f2bbfbf43d095dda6) by [@zbeyens](https://github.com/zbeyens) – Sync DOCX `w:tblHeader` import and export with table `stickyHeader` on safe leading header rows.

- [`5bac3d9`](https://github.com/udecode/plate/commit/5bac3d9522062724d95489dc74fd3d1ef590dfd7) by [@zbeyens](https://github.com/zbeyens) – Focus newly projected page-bottom footnote bands immediately after inserting a footnote in Paged mode so typed text lands in order without garbling the first character.

- [`8a705a8`](https://github.com/udecode/plate/commit/8a705a8239477af9471864c89700598770d3e0f5) by [@zbeyens](https://github.com/zbeyens) – Wire `platejs/outline` heading-section folding, view-local hoist-root lenses, and `revealTarget` search auto-unfold through `BaseTocPlugin` (`api.fold`, `unfold`, `toggleFold`, `foldAll`, `unfoldAll`, `isFolded`, `foldRegion`, `foldSnapshot`, `foldController`, `hoist`, `unhoist`, `zoomOut`, `hoistState`, `hoistController`) and `TocPlugin` (`TocHoistLensView`, `TocFoldPlaceholderRenderer`, `useTocFoldSnapshot`, `useTocHoistState`).

## 54.0.0-beta.39

### Patch Changes

- [`341f726`](https://github.com/udecode/plate/commit/341f726e7c39f61178394b7f51b712fdebf1d22c) by [@zbeyens](https://github.com/zbeyens) – Add headless artifact turn protocol helpers (`listTargets`, `targetAtPath`, `describeTarget`, `selectArtifactTarget`, `pointAtOffset`, `spansToHunks`) to `platejs/ai/artifacts` and `writeProposal`, `decideChange`, and `createArtifactTurnController` with workspace checkpoint rewind to `platejs/ai`.

- [`0768561`](https://github.com/udecode/plate/commit/07685614d0298cc6e5a47454ba13a91cfba0cb54) by [@zbeyens](https://github.com/zbeyens) – Synthesize obstacle-avoiding topological contours with personal hand-style residuals for wrapped 2D ink enclosures and compound callouts while keeping draw-width offscreen VLM capture and exact raw-stroke restoration.

## 54.0.0-beta.38

### Minor Changes

- [`fee2c16`](https://github.com/udecode/plate/commit/fee2c16b3c66ca08ce158806abc79dbd6aae5cb6) by [@zbeyens](https://github.com/zbeyens) – Add derived sequential footnote display numbering (`numbering: 'literal' | 'document' | 'page'` and `numberingFormat: 'decimal' | 'lower-roman' | 'upper-roman' | 'lower-alpha' | 'upper-alpha' | 'symbol'`), `BaseFootnotePlugin.read.label({ ref })`, `formatFootnoteOrdinal`, `useFootnoteLabel({ ref })`, and explicit `tx.footnote.renumber()` while keeping stored `ref` keys stable for CRDT sync and GFM Markdown. Also update `PagedFootnotesBand` to stay reactive on ref renames and render page-bottom notes in citation order.

- [`c95c708`](https://github.com/udecode/plate/commit/c95c7081a173747ecd5404487508b2bfb7973ee9) by [@zbeyens](https://github.com/zbeyens) – Replace `editor.branch(options?)` with standalone `createBranch(editor, options?)` (exported from `plitejs` and `platejs` roots) and lazily host authored settlement transforms, cutting bare `createEditor()` browser bundles by ~209 KB minified (~53 KB gzipped). Also harden lens transaction read wrappers to fail closed on unlisted methods.

### Patch Changes

- [`482cabd`](https://github.com/udecode/plate/commit/482cabd9e2689af926a041e60c65b2812c76a44d) by [@zbeyens](https://github.com/zbeyens) – Keep range comments attached across suggested block and table row moves (in previews and on accept/reject) and recover moved or re-identified anchors with fuzzy `TextQuoteSelector` relocation.

- [`c1ec9d2`](https://github.com/udecode/plate/commit/c1ec9d2ed233c205ea61e4d7fe3d97a9e3fbb045) by [@zbeyens](https://github.com/zbeyens) –

  - Fix retained-source `exportDocx` dropping tracked-change review metadata when merging into alternate-prefix `fontTable.xml`, `numbering.xml`, or `styles.xml` parts
  - Fix retained-source `exportDocx` returning unchanged source bytes when `getAuthor` swaps display names between tracked-change authors
  - Fix paragraph spacing and indent tracked-change revisions losing previous values during DOCX export

- [`41e1f5d`](https://github.com/udecode/plate/commit/41e1f5d0259bb51a2deecc4f6a29a4e4dba74ccd) by [@felixfeng33](https://github.com/felixfeng33) – Enforce strict 1D reflow for Plate Ink so broken 2D annotations pin rigidly at dimmed opacity instead of slicing or stretching across wrapped lines

- [`1fc82cf`](https://github.com/udecode/plate/commit/1fc82cfe1d0bdb00e1c32d7b8151d47b328074a8) by [@felixfeng33](https://github.com/felixfeng33) – Capture unedited Plate Ink passage images offscreen at draw-time block width with real typography, letter/word spacing, and zero-drift active width buckets

- [`3758661`](https://github.com/udecode/plate/commit/375866171e3d9067f9311bec89aa8f96d1d1c3a8) by [@zbeyens](https://github.com/zbeyens) – Add `encodeMdast` and `decodeMdast` on `platejs/markdown` and `editor.api.markdown` to convert directly between Plate documents and standard `mdast` `Root` (`MdRoot`) trees without requiring `unified`, `remark-parse`, or `remark-stringify` at runtime.

- [`0c5faf5`](https://github.com/udecode/plate/commit/0c5faf5542827508cca236c95f2655ab49053824) by [@zbeyens](https://github.com/zbeyens) – Add `MarkdownRemarkPluginDescriptor` (`{ local?, phase?, plugin, unsafe? }`) to `MarkdownSyncPluggable` to replace runtime `Function.prototype.toString` sniffing for parse-only and local remark plugins, and eliminate redundant full-document fallback serialization and per-block runtime recompilation in `serializeMarkdownPreservingSpans`.

  **Migration:** If your custom `MarkdownPlugin` config passes bare `remarkEmoji` directly instead of `MarkdownKit`, wrap it in a descriptor so it stays parse-only, preserves streaming fast paths, and escapes literal shortcodes on serialize:

  ```ts
  MarkdownPlugin.configure({
    initialState: {
      remarkPlugins: [
        {
          local: true,
          phase: 'parse',
          plugin: remarkEmoji,
          unsafe: [
            {
              after: '(?:\\+1|-1|[\\w-]+):',
              character: ':',
              inConstruct: 'phrasing',
            },
          ],
        },
      ],
    },
  });
  ```

- [`9edcc07`](https://github.com/udecode/plate/commit/9edcc07fb613035583b71d32f46ce214f429668a) by [@zbeyens](https://github.com/zbeyens) –

  - Fix comment undo/redo so diverged threads skip cleanly instead of blocking `Cmd+Z`, allow anchorless range threads on `api.createThread`, and re-verify comment anchors after whole-document replacements

- [`d256b72`](https://github.com/udecode/plate/commit/d256b7252f8736c91ce272c5abdf52b8efbcbdb8) by [@zbeyens](https://github.com/zbeyens) – Fix deterministic code-unit sorting in `evaluateBasesQuery`, stack-safe `calculateColumn` min/max/range and iterative Tarjan cycle checks, and back `projectTimelineView` CPM with `platejs/calc`'s `computeCriticalPath`

- [`05656ee`](https://github.com/udecode/plate/commit/05656ee5c6ba409dc7f52adc028dd509573ff615) by [@zbeyens](https://github.com/zbeyens) –

  - Harden HTML clipboard parsing against `iframe[name]` and DOM property clobbering, align browser paste `maxDepth` limits on text and `<template>` nodes with server parsing, and compare static element props by own properties.

- [`fe390d5`](https://github.com/udecode/plate/commit/fe390d590c1452356559c488b6f6a8c7bfd6b692) by [@zbeyens](https://github.com/zbeyens) – Mirror `platejs/telemetry` (`createTelemetrySink`, `attachTelemetry`, `withTelemetry`, `exportTelemetryToOtel`, `createMemoryPressureGovernor`, `attachMemoryGovernor`) and `platejs/testing/sim` existence-oracle and work-count budget assertions

- [`2773cf9`](https://github.com/udecode/plate/commit/2773cf9dfdadfeaa0e37b22356a9886c42b4f9f7) by [@zbeyens](https://github.com/zbeyens) – Re-export workspace checkpoint bookmark, comparison, and branch lineage types from `platejs/workspace`

- [`148dc9f`](https://github.com/udecode/plate/commit/148dc9f9e52b989bfbeb69726fa0df82002fbe03) by [@zbeyens](https://github.com/zbeyens) – Remove unused internal helper exports from `platejs/workspace/migrator`, `platejs/workspace/supertags`, `platejs/workspace/document-tabs`, and `platejs/workspace/synced-block` (`computeMigrationReportDigest`, `SUPERTAG_MAX_SHAPE_FILTER_DEPTH`, `applySupertagPropertyPatchToDocument`, `collectTabSubtreeRoots`, `DEFAULT_MAX_SYNCED_NODES`, `isSyncedRootKey`, `hasSyncedRoots`, `stripSyncedRoots`, `injectSyncedRoots`, `flattenSyncedDocument`, `isValidSyncedTransclusionRole`, `formatSyncedDocUrl`, and `renderSyncedDocumentMarkdown`), and deduplicate internal PKZIP STORE / CRC-32 encoding across workspace, database, and DOCX modules.

- [`8c8beac`](https://github.com/udecode/plate/commit/8c8beac1db4fc78775d24d1f8e817d559595cc80) by [@zbeyens](https://github.com/zbeyens) – Replace `EditorVisibilityFilter`, `createAIEditPatchSession`, and `editor_debug_inspect` in `platejs/ai` with `EditorLens` confinement (`lens: 'allow-all' | EditorLens`), `commitAIEditBranch` over `editor.branch()`, and `MutationBudget` guards; speed up Plate `editor.branch()` forks.

  **Migration:**

  - Pass a `defineLens(...)` policy (or `'allow-all'`) to `lens`, or pass a lens-confined `EditorView` directly to `createEditorAgent`, `createSyncServerAgent`, `applyAIEditPatches`, `serializeAIWorkspaceContext`, `serializeAIEditContext`, `serializeAISelectionMarkdown`, `AIPlugin.api.start`, `CopilotPlugin`, and `useEditorAgent`.
  - Replace `createAIEditPatchSession` staging with `const branch = view.branch()`, `applyAIEditPatches(branch, edits, { access: 'edit', authorId, delivery: 'direct' })`, and `commitAIEditBranch(branch, view, { authorId, delivery, expectedRevisions, reason })`.
  - Remove `debug: true` from `getEditorTools` / `createEditorAgent` / `useEditorAgent` options.

- [`03728bd`](https://github.com/udecode/plate/commit/03728bdfeb4f32378afad5ee07c6f4def159ad1e) by [@zbeyens](https://github.com/zbeyens) – Add `Mod+Alt+F` (`mod+alt+keyf`) shortcut to insert and focus a footnote and unify `Escape` inside `footnoteDefinition` blocks across Pageless and Paged views to return focus to the matching inline reference.

- [`3aeb1d1`](https://github.com/udecode/plate/commit/3aeb1d11766aff8bbc9e8b8a16d0a897b828104f) by [@zbeyens](https://github.com/zbeyens) – Re-export `plitejs` foreign-surface bridge, Shadow DOM helpers (`platejs/dom`), `useForeignSurface` and `<Plate nested>` (`platejs/react`), and `createNestedEditorSearchSource` (`platejs/search`).

- [`cc2863a`](https://github.com/udecode/plate/commit/cc2863a312dcb15d1ebc65dbf825584d33df0cf7) by [@zbeyens](https://github.com/zbeyens) –

  - Add `strokeWidth` (`s` | `m` | `l` | `xl`), live stroke color and opacity preview, coalesced pointer sampling, Shift 8-way straight-line lock, `[` / `]` width stepping, pen-local style memory, and zoom-aware dual-ring pen/eraser cursors to `platejs/board` and `platejs/board/react`
  - Add smooth quadratic-Bezier pen outlines, flat chisel highlighter ends, and an adaptive dual-ring brush cursor to `platejs/ink` and `platejs/ink/react`

- [`498f31b`](https://github.com/udecode/plate/commit/498f31bd0596b6f2c7b28ca659d641c8130cd447) by [@felixfeng33](https://github.com/felixfeng33) – Freeze editable DOM editability, native text selection, and iOS callouts during active Ink Draw without toggling logical `readOnly`, seal strokes on `lostpointercapture` while holding the live preview until the committed mark paints, keep `Cmd+Z`, `Escape`, and lasso `Backspace`/`Delete` working from the ink layer without focusing the editable on pen or touch, and ignore stylus `pointerType === 'pen'` in `NodeSelection` marquee drags.

- [`6ee702b`](https://github.com/udecode/plate/commit/6ee702bf7cb0bf9031cfe5ade1891c553867bbb8) by [@zbeyens](https://github.com/zbeyens) – Improve ink annotation capture and reflow for circled phrases, em-dash word joins, wavy underlines, text-to-margin callouts, and margin symbols across column resizes.

- [`a256f4e`](https://github.com/udecode/plate/commit/a256f4e034b6aa33727e360f443e334fe8886511) by [@felixfeng33](https://github.com/felixfeng33) – Fix Ink annotations that slightly graze an adjacent paragraph's empty padding or rim from turning into multi-block marks, keeping word circles and strokes attached to their wrapped words across column reflow.

- [`105b77c`](https://github.com/udecode/plate/commit/105b77cf771468ab28c700d9f3f7dad23f3d9962) by [@felixfeng33](https://github.com/felixfeng33) – Allow Ink Draw strokes started in the whitespace beside a loaded centered media or void block to capture ink cleanly instead of dropping input as a dead zone, while still skipping unloaded zero-size media placeholders.

- [`43012db`](https://github.com/udecode/plate/commit/43012db41e2791370c76993414637f603121e5a4) by [@zbeyens](https://github.com/zbeyens) – Fix stale `render.mark.placement` caching across editors sharing the same mark plugin

- [`13ebede`](https://github.com/udecode/plate/commit/13ebedebaca91279d93a828a73858a7dea0fdb5b) by [@zbeyens](https://github.com/zbeyens) – Add pagination `LayoutIntrospector.getPageOfBlock` support to `BaseTocPlugin` (`read.pageOfHeading`, `read.blockKey`, `readTocHeadings({ introspector })`, `tocPageFlowIndex`) and `TocPlugin` (`useTocHeadingPage`) for live and static TOC page numbers.

## 54.0.0-beta.37

### Patch Changes

- [`8c920b6`](https://github.com/udecode/plate/commit/8c920b63f4473c877ffdc8c02fced5baab706097) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `BaseHeadingPlugin.read.canSetLevel` checking `main` instead of the selected named root in multi-root editors
  - Fix `HorizontalRuleRules.markdown` (`---`) refusing in Suggesting (`propose`) mode

- [`9dcba9d`](https://github.com/udecode/plate/commit/9dcba9dd4252a9a59a280ab65f24ed3382092f03) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `BaseCalloutPlugin` `wrap` and `toggle` on node-selected containers and cross-container text ranges

- [`9385cfd`](https://github.com/udecode/plate/commit/9385cfd21b564481e2c9493a7d5f5d2f94d187e7) by [@zbeyens](https://github.com/zbeyens) –

  - Collapse cross-editor non-void block drop selection inside the single transfer commit (`onDropResult` now observes the landed caret while `outcome.at` stays the landed `NodeSelection`), consolidate `drag-session` document state into one record, and unify Editable `onDragEnter`/`onDragLeave` under `useRuntimeDragEvents`.
  - Fix `checkTransfer` hover parity for schema-`readOnly` and void targets (preserving authored Suggesting-mode struck-content redirects) and include root scroll and border offsets in `Editable` drop-cursor positioning.
  - Remove dead/internal and redundant context exports from `platejs/dnd` (`readBlockSnippet`, `countBlocksText`) and `platejs/dnd/react` (`useDndGutterPosition`, `useDndBlockHover`, `writeDndGutterTop`, `DndTableSelectionProvider`, `useDndTableCellSelection`, `attachDragImage`, `readVisibleEditorRect`, `clearExternalDrop`).

- [`18a7676`](https://github.com/udecode/plate/commit/18a767638c7a1423a2ed5370378ff85eb98a3ed8) by [@zbeyens](https://github.com/zbeyens) –

  - Fix DOCX review round-trips dropping review bindings for custom-labeled or multi-level `listLevels` lists and fractional paragraph indents, spacing, or tab stops
  - Fix strict DOCX import rejecting header text watermarks (`PowerPlusWaterMarkObject`) as unsupported drawings
  - Preserve continuous list numbering for id-less reviewed lists across unedited siblings on DOCX import
  - Report a `property-dropped` (`tab-stops`) diagnostic when importing Word tab stops without `BaseIndentPlugin`

- [`843b37b`](https://github.com/udecode/plate/commit/843b37b7ba2e0f6fd6a274a3b591cfd9903de2ee) by [@zbeyens](https://github.com/zbeyens) – Re-export `plitejs/authored` conflict resolution and `plitejs/diff` `ConflictHunk` projections from `platejs/authored` and `platejs/diff`, and add `#30` `did:key` Ed25519 approval signing/verification (`signSectionApproval`, `verifySectionApproval`, `requireSignatures`) and exact bipartite owner matching to `platejs/approvals`.

- [`79e7e3f`](https://github.com/udecode/plate/commit/79e7e3f95f2287e7ffacf3383169a1e501e6bfe8) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/context` re-exporting `plitejs/context`, expose workspace context packing, multi-document structural patching, and causal-frontier named checkpoints through `platejs/workspace`, and share `hashBlock` in `platejs/ai`.

- [`940462d`](https://github.com/udecode/plate/commit/940462d37f9f22bbeaef19171a33cd12924d901b) by [@zbeyens](https://github.com/zbeyens) – Export `createDocShareClient`, `DocShareClient`, and `DocShareClientOptions` (with `listShareLinks`) from `platejs/doc-share`

- [`4188dc1`](https://github.com/udecode/plate/commit/4188dc15ad51ff792cf6f57f1caa37e34125aff0) by [@zbeyens](https://github.com/zbeyens) –

  - Move `ink-stroke-text` document records, `read.strokeText`/`read.strokeTexts`, `bindStrokeText`/`setStrokeTextMode`/`unbindStrokeText`, `encodeInkStrokePayload`, and stroke-text data types (`InkPlaybackStroke`, `InkStrokePlaybackPayload`, `InkStrokeTextBinding`, `InkStrokeTextBindingInput`, `InkStrokeTextMode`) onto `platejs/ink` (`BaseInkPlugin`) so headless and synced editors accept stroke-text documents without React
  - Remove 20 non-React `InkStrokeText` runtime exports from `platejs/ink/react` (keep `InkPlugin`, `InkContent`, and React anchor/playback types); call stroke-text playback and binding operations through `editor.plugin(InkPlugin)` or `editor.plugin(BaseInkPlugin)`, and import `encodeInkStrokePayload` and stroke-text data types from `platejs/ink`
  - Fix multi-view `InkPlugin` anchor host fallback across secondary unmounts and read-only previews, uniform coordinate projection in `renderInkPassageSvg`, and stroke-text widget rendering and click placement on inline-void, link, multi-leaf, and wrapped blocks

- [`6f90bfe`](https://github.com/udecode/plate/commit/6f90bfe1106c1f13a09c9b6114060e650bd759ce) by [@zbeyens](https://github.com/zbeyens) – Mirror `plitejs` outbox retry backoff, dead-letter quarantine (`OUTBOX_DEFAULT_MAX_ATTEMPTS`, `OUTBOX_MAX_ATTEMPTS`, `computeOutboxBackoffMs`, `outboxIntentStatus`, `nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, `nextOutboxDeadline`), named-root structural identity preservation, and two-way federated sync mount primitives (`defineFieldOwnershipLedger`, `createExternalMountTrigger`, `applyExternalMountInbound`, `deliverExternalMountOutbox`) across `platejs`, `platejs/sync/server`, and `platejs/workspace`.

  **Migration:**

  - Rename `OutboxIntent.attempts` to `OutboxIntent.attemptCount`.
  - Replace `SyncOutboxListOptions.includeAcked` with explicit `statuses?: readonly OutboxIntentStatus[]`.
  - Custom `SyncStorage` implementations must implement `nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, and `nextOutboxDeadline`.

- [`8a724d7`](https://github.com/udecode/plate/commit/8a724d70f69c3f9025bd7900d3c932134c846b0b) by [@zbeyens](https://github.com/zbeyens) –

  - Add opt-in `fitToContainer` support to `PaginationContent` in `platejs/pagination/react` to scale paged sheets on narrow viewports (including RTL layouts) without remounting `<EditorContent />`.
  - Derive DOCX export `<w:sectPr>` boundaries and story roots directly from top-level `sectionBreak` blocks (emitting a lossy `section-properties-change` diagnostic for tracked section-break changes in `review` mode), and preserve per-section `columns` and `size` in `platejs/page-chrome`.
  - Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, `DefinePageSettingsIndexOptions`, `PageSectionBreakEntry`, and `PageSectionOverride` from `platejs/pagination/react`.
  - Remove unused internal helper exports (`escapePageChromeHtml`, `escapePageChromeTypstMarkup`, `escapePageChromeTypstString`, `isPagelessWidthPreset`, `isValidTypstLabelSlug`, `normalizePagelessWidthPreset`, `isRepeatingHeaderRow`, and `splitTableHeaderRows`) from `platejs/page-chrome`.

- [`ab72505`](https://github.com/udecode/plate/commit/ab72505b5b43fb15cba359ef685bbf94f9e74d6f) by [@zbeyens](https://github.com/zbeyens) – Preserve attached document records across `createEditor` initialization, static view projection, HTML serialization, DOCX import, field filling, agent projection, and document migrations

- [`8e5dcd3`](https://github.com/udecode/plate/commit/8e5dcd322d552cba2d813f5b7f950931baeeecd1) by [@zbeyens](https://github.com/zbeyens) – Re-export `EditorRecordConstraintError`, `createRecordConstraintsAnalyzer`, `computeCriticalPath`, and the multi-key grouping, 2D `pivot`, Kanban `groupedTopK`, AVL `interval`, and Gantt `schedule` query types from `platejs`, `platejs/diagnostics`, `platejs/calc`, and `platejs/workspace/query`

- [`31db6a0`](https://github.com/udecode/plate/commit/31db6a0b9fab55b976145ac2aa99e74a1bf61ad6) by [@zbeyens](https://github.com/zbeyens) –

  - Export `platejs/spatial` mirroring `plitejs/spatial` by identity, and re-export `useSyncRemoteRecordSelectionIds` / `useSyncRemoteRecordSelection` from `platejs/sync/react`.
  - Migrate `platejs/board/react` spatial indexing and move/resize snapping onto `platejs/spatial` and remove the `rbush` dependency.

- [`c1aed33`](https://github.com/udecode/plate/commit/c1aed33cb182a226d4ddecd31e09881bb207f78d) by [@zbeyens](https://github.com/zbeyens) – Add `virtualized` prop (`boolean | EditorVirtualizationOptions`) to `EditorContent` and remove `VirtualizedEditorContent`.

  **Migration:** Replace `<VirtualizedEditorContent estimatedBlockSize={40} overscan={2} />` from `platejs/react/virtualized` with `<EditorContent virtualized={{ estimatedBlockSize: 40, overscan: 2 }} />` from `platejs/react`. 2D grid windowing (`useGridWindow`, `GridWindowMap`, `useSparseHeightMapViewport`) remains on `platejs/react/virtualized`.

- [`3c797e0`](https://github.com/udecode/plate/commit/3c797e0b7d96faf75aa0483e024bba62eaa2d0db) by [@zbeyens](https://github.com/zbeyens) –

  - Fix board clipboard shortcuts inside Shadow DOM and modal dialogs, skip arming the transient clipboard bridge on read-only or locked operations, and recover board keyboard input immediately when no clipboard event follows
  - Fix board Escape handling inside modal dialogs, multi-board clipboard fallback, and cross-realm iframe camera and toolbar guards

- [`6bcdfc8`](https://github.com/udecode/plate/commit/6bcdfc8d9ac6880779da77dcaf506772c90a98a3) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `BaseTablePlugin`, `InputRulesPlugin`, and plain-text paste target checks to handle `MultiRangeSelection` and empty single-cell `GridCellSelection` targets cleanly.

- [`e62440f`](https://github.com/udecode/plate/commit/e62440fb393b151160de3f01010b9755469bab2c) by [@zbeyens](https://github.com/zbeyens) – Add reactive per-block `config.extensions` support to `createCodeMirrorAdapter` so per-block options such as line wrap reconfigure in place without remounting CodeMirror

- [`2cca4db`](https://github.com/udecode/plate/commit/2cca4dbe9a762b9425e6761f4684cd92aeb6471b) by [@zbeyens](https://github.com/zbeyens) – Add declarative `render.domSpec`, `Component.domSpec`, and `wrapNodeChildren.domSpec` contracts across BlockFlow, React fallback, and `EditorStatic`, remove runtime component source sniffing, and emit heading, script, and list DOM specs natively.

- [`840588e`](https://github.com/udecode/plate/commit/840588effb8bb828e4f298d1c5e51025c1a8e750) by [@zbeyens](https://github.com/zbeyens) – Re-export flow pagination, page-bottom footnote/float slots, `LayoutIntrospector`, `convergePageLayout`, `usePageOfBlock`, `useRunningMarker`, `useLayoutIntrospector`, and `createPaginationLineBreakDecorations` from `platejs/pagination` and `platejs/pagination/react`, and forward `flow`, `budget`, `renderFootnotes`, and `renderFloat` on `PaginationContent`.

- [`3dcee39`](https://github.com/udecode/plate/commit/3dcee398db20a062baf2cc8788937e57bc799243) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `LIST_PRESETS`, `ListPreset`, `ListPresetId`, `LIST_STYLE_SCHEMES`, `createListLevels`, and `formatListOrdinal` from `platejs`; keep `ListLevel`, `ListLevels`, `ListStyleScheme`, `ListMarker`, `defaultLevelStyles`, `read.marker`, `read.ordinal`, and `set({ levels })`. **Migration:** Pass plain `ListStyleScheme` objects to `defaultLevelStyles`, plain `ListLevels` records to `list.update.set({ levels })`, and read formatted labels from `list.read.marker(...)`. Copy preset definitions into your toolbar UI if needed.
  - Fix live and detached compound list marker updates when ancestors are deleted, restyled, reconfigured, or separated by intervening items, and refresh DOM markers when `defaultLevelStyles` changes.
  - Scope `list.update.set({ levels })` to matching `(listId, listType)` runs, clear stale `listLevels` on cross-kind conversions, rebase `%N` compound labels on paste, and preserve explicit list styles across HTML, Markdown, and DOCX codecs.
  - Fix `BaseIndentPlugin` list-family detection, named-root cleanup, lock checks, and stranded paragraph-indent resets.

- [`3e585b5`](https://github.com/udecode/plate/commit/3e585b5770d0045b8c4deaee0419f9a60869e03a) by [@zbeyens](https://github.com/zbeyens) – Mirror `platejs/outline` 1:1 from `plitejs/outline`, re-export `revealTarget` and `revealEditorTarget`, and register `BaseDetailsPlugin` on `revealTarget` so generic `editor.api.dom.reveal` and `revealSearchMatch` unfold collapsed details blocks automatically.

- [`d3ae200`](https://github.com/udecode/plate/commit/d3ae200219ea6a26cbbb31f52c08404966b917b1) by [@zbeyens](https://github.com/zbeyens) – Mirror `platejs/sync/mesh` for P2P Negentropy V1 RBSR mesh sync over WebRTC, LAN, and BLE, plus multi-region `SyncServer` room federation (`createRoomFederationPeer`, `SyncServer.applyFederated`, `SyncServer.applyFederatedErasure`).

- [`a0e806d`](https://github.com/udecode/plate/commit/a0e806d48f002ded2777a432f3d4c4e5daec7d41) by [@zbeyens](https://github.com/zbeyens) – Render page-bottom footnotes in Paged mode via `footnotePageFlowIndex`, `createPageFootnotesLens`, and `PagedFootnotesBand` without changing the stored footnote schema, and emit CSS `@footnote` and Typst `#footnote[...]` in `compilePageChromePrintHtml` and `compilePageChromeToTypst`.

- [`b2e1556`](https://github.com/udecode/plate/commit/b2e15561794cfef97f7e766d4a5fa71dac0b872d) by [@zbeyens](https://github.com/zbeyens) –

  - Add paragraph tab stops: `IndentPlugin` stores sorted, deduplicated `tabStops` (`{ alignment: 'left' | 'center' | 'right', positionPx }`) through `tx.plugin(IndentPlugin).setTabStops(stops)`, and exports `normalizeParagraphTabStops`
  - Export and import paragraph tab stops as Word `w:tabs`
  - Add `lineNumbers` and `watermark` options to `exportDocx`, written as Word line numbering and a header watermark
  - Return imported Word line numbering and watermarks as `pageChrome` on `importDocx` results

- [`69a1b13`](https://github.com/udecode/plate/commit/69a1b13d754f6bd94951fe43ccf4029c54671530) by [@zbeyens](https://github.com/zbeyens) – Mirror `plitejs/template` 1:1 from `platejs/template` and route shared template path validation and condition evaluation through `plitejs/template`.

- [`2449c38`](https://github.com/udecode/plate/commit/2449c380ea63e67e053fe784d84f12c2a3f7af1e) by [@zbeyens](https://github.com/zbeyens) –

  - Add `platejs/search` mirroring `plitejs/search` (`compileSearchQuery`, `createSearchCursor`, `matchNodes`, `createSearchController`, `createSearchDecorationSource`, `revealSearchMatch`) and delegate `BaseFindPlugin` onto it
  - Re-export workspace streaming search, atomic multi-document replace, and hybrid vector RRF APIs from `platejs/workspace` and `platejs/workspace/query`

- [`9b58160`](https://github.com/udecode/plate/commit/9b58160b47d392199912de6a650a4ddc4a7d9297) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `useTableControls` column width measurement when a table without a `<colgroup>` starts with a full-width merged banner row
  - Fix `useTableControls` column resize and reorder indicator alignment inside padded table wrappers in LTR and RTL

- [`f3f9e23`](https://github.com/udecode/plate/commit/f3f9e23bc35f56bbf51568318ce96b50dcfecf0b) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export monotonic sensitivity lattices, `propagateTaint`, `createSensitivityLens`, WORM legal hold records, v2 DEK `cryptoShred`, `ErasureCertificate`, and `EDiscoveryManifest` verification across `platejs`, `platejs/sync/local`, `platejs/sync/server`, `platejs/calc`, `platejs/interchange`, `platejs/workspace`, `platejs/workspace/query`, and `platejs/workspace/blobs`

- [`4c5f036`](https://github.com/udecode/plate/commit/4c5f0366dba280e78d283abc44a11781edf5cf83) by [@zbeyens](https://github.com/zbeyens) – Append and focus an empty plain paragraph when clicking below the last block with `TrailingBlockPlugin` installed, reusing an existing trailing empty plain paragraph without mutating in read-only mode or after marquee drags.

- [`2314691`](https://github.com/udecode/plate/commit/23146917f226a8228d8d2bb8e644d1ef434c0615) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/worker` subpath mirroring `plitejs/worker` for worker-hosted editors and headless remote delta transport.

- [`2e27962`](https://github.com/udecode/plate/commit/2e27962a5137da40069853d99d0fb6c38a94eba1) by [@zbeyens](https://github.com/zbeyens) – Re-export `readTransclusionPortal`, `mergeTransclusionHosts`, `stampTransclusionSliceOrigin`, and `normalizeTransclusionPasteSlice` from `platejs/workspace`, and ignore self-origin synced block `docUrl`s in `extractPlateDocProjection`.

## 54.0.0-beta.36

### Patch Changes

- [`628fbf4`](https://github.com/udecode/plate/commit/628fbf4f4f92f91a1d6611e0eecfd75058d8fb95) by [@zbeyens](https://github.com/zbeyens) – Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, `GridContainerDOMProps`, `GridRowDOMProps`, `GridViewportJumpEvent`, `VirtualizedViewportJumpEvent`, and `announceViewportJump` across `platejs/pagination` and `platejs/react/virtualized`, and add O(K) `projectPageSettingsFromSectionBreaks`, `resolveEffectivePageSectionsFromBreaks`, and `collectPageChromePrintStoryRootKeys` helpers to `platejs/page-chrome`

## 54.0.0-beta.35

### Patch Changes

- [`c21e62c`](https://github.com/udecode/plate/commit/c21e62ca30cbcca47f46ef4606c1ed21a3ce54ff) by [@zbeyens](https://github.com/zbeyens) –

  - Add `platejs/calc` subpath for range-compressed incremental calculation graphs with exact-decimal reducer hooks, cycle recovery, and editor/workspace/query bridges.
  - Export `PN-Counter` and `OR-Set` CRDT aggregate helpers, `property.counter()`, and commutative `increment` deltas on record-set fields from `platejs`.

- [`5c64aac`](https://github.com/udecode/plate/commit/5c64aac773df370b0b1ac7fbed64ef04897121b0) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/interchange` mirror, delegate Plate URL and CSS safety to `platejs/interchange`, and preserve numbered list continuity when importing DOCX review bindings.

- [`51b18f7`](https://github.com/udecode/plate/commit/51b18f7410ffe7798c3adf818c1a546796ec18a3) by [@zbeyens](https://github.com/zbeyens) – Align `parseCommentSyncPayload` with canonical comment thread and anchor validation, converge live `storage: 'crdt'` anchors on remote thread-record updates, cache content revisions during local CRDT anchor refreshes, and avoid premature active-thread notifications on refused CRDT creates.

- [`ac664c9`](https://github.com/udecode/plate/commit/ac664c997f7d472fde4a911ae7ee1b570f1e61d4) by [@zbeyens](https://github.com/zbeyens) – Mirror `plitejs/testing/sim`, `createSimRng`, `shrinkCounterexample`, `SyncClock`, and `createMemoryLocks` across `platejs/testing/sim`, `platejs/testing`, and `platejs/sync`

- [`ed3e411`](https://github.com/udecode/plate/commit/ed3e41126b4fa4e49490a029e624c609629f45c4) by [@zbeyens](https://github.com/zbeyens) – Re-export `plitejs/diagnostics` at `platejs/diagnostics` and workspace diagnostic helpers at `platejs/workspace` and `platejs/workspace/react`, and back `BaseLintPlugin` (`platejs/lint`) with `platejs/diagnostics`.

- [`f0b458f`](https://github.com/udecode/plate/commit/f0b458fbf0118bbf7621795b131b9e628fe16726) by [@zbeyens](https://github.com/zbeyens) –

  - Added `resolvePageNumberDisplay`, `compilePageChromeBrowserPrintCss`, and `PageChromeNumbering` exports to `platejs/page-chrome` for `startAt`, `showOnFirstPage`, and browser `@media print` running headers, footers, and page counters.
  - Added DOCX `<w:pgNumType w:start="..." />` import and export round-trip support for `pageNumbering.startAt`.
  - Re-exported `PageNumbering` and `PageNumberPosition` from `platejs/pagination`.

- [`0d7134d`](https://github.com/udecode/plate/commit/0d7134d73ff6deb4e16ad1f4d96318200175e865) by [@zbeyens](https://github.com/zbeyens) –

  - Export `did:key` Ed25519 signing, C2PA-shaped `CommitProvenance`, attenuated `CapabilityToken` chains, audience-signed `CapabilityInvocation` proofs, convergent revocations, `SyncGrant.scope`, `createCapabilityAuthorizer`, and `HashChainDigest` audit chain APIs from `platejs/sync/local` and `platejs/sync/server`.

- [`fec2a7b`](https://github.com/udecode/plate/commit/fec2a7b8d5ae9ce8811e94b424c184322e081685) by [@zbeyens](https://github.com/zbeyens) – Support 1x1 table cell subdivision (`table.update.split({ rows, columns })`) in Suggestion mode

  - Enable `table.read.canSplit({ rows, columns })` and `table.update.split({ rows, columns })` while proposing, recording one `'split'` grid suggestion that preserves shown column widths and matches Editing on accept and restores cleanly on reject

- [`aa25d2e`](https://github.com/udecode/plate/commit/aa25d2e94f6bfd930d9d6f54a19903057bac0d34) by [@zbeyens](https://github.com/zbeyens) – Filter pending deleted suggestions when exporting `GridCellSelection` slices in `BaseTablePlugin` and decorate block, expanded, and multi-row table selection attributes in `TablePlugin`.

- [`adea77a`](https://github.com/udecode/plate/commit/adea77a5789b7b61d165fcdcad3895b9506fa1e6) by [@zbeyens](https://github.com/zbeyens) – Expose collaborative viewport, spotlight, follow, and soft reservation sync APIs and React hooks (`platejs/sync`, `platejs/sync/server`, `platejs/sync/react`), deterministic `MutationBudget` guards on `platejs`, and opt-in `budget` and `respectReservations` controls on `createSyncServerAgent` (`platejs/ai`)

## 54.0.0-beta.34

### Patch Changes

- [`eefa58f`](https://github.com/udecode/plate/commit/eefa58fff6b7b265dd4aba3b02844293d846c325) by [@zbeyens](https://github.com/zbeyens) – Re-export 2D `GridWindowMap` and `useGridWindow` virtualization helpers from `platejs/react/virtualized`, plus balanced `PageColumns` (`PageColumnFill`, `PageLayoutColumn`, `PageLayoutColumnSeparator`) from `platejs/pagination` and `platejs/pagination/react`.

- [`a430d97`](https://github.com/udecode/plate/commit/a430d97bee00a0a52bf5af097d674ad795cc0f7d) by [@zbeyens](https://github.com/zbeyens) – Throw an actionable install error in `platejs/markdown` when optional peer dependencies (`remark-parse`, `remark-stringify`, or `unified`) are missing instead of a raw module resolution error.

- [`6c5224f`](https://github.com/udecode/plate/commit/6c5224f8d2f143cc17883556a83040da95978ea4) by [@zbeyens](https://github.com/zbeyens) –

  - Emit `moveFrom` and `moveTo` tokens alongside `delete` and `insert` in `data-editor-authored-kind` for paired move suggestions
  - Enable Suggesting-mode table row moves, column moves, and stored-rectangular cell merge and unmerge in `BaseTablePlugin`
  - Export and import paired move suggestions as native Word `w:moveFrom` and `w:moveTo` ranges with bookmarks in `platejs/docx`
  - Support `move` and cell-unit `grid` authored change parts in `createEditorAgent`

- [`69408a3`](https://github.com/udecode/plate/commit/69408a3a3a0f13e47fcc529bbca8ad940bc125c6) by [@zbeyens](https://github.com/zbeyens) – Strip Markdown table alignment separators and raw Markdown markers from `evaluateSearchOrAskQuery` hit snippets.

- [`31a30bf`](https://github.com/udecode/plate/commit/31a30bfad5a54d29c3ef19f8836f5c9d0c93ee79) by [@zbeyens](https://github.com/zbeyens) – Expose `PendingComment.id` matching the pending composer's thread ID and refresh `storage: 'crdt'` stored comment anchors across `reverifyLiveMap`, local `value.replace`, and undo edits.

- [`f74b81b`](https://github.com/udecode/plate/commit/f74b81b31ce7bb6196be67cc3ca4d63e67a9439c) by [@zbeyens](https://github.com/zbeyens) – Decorate outer table cell selection edges (`data-table-cell-selection-edges`), full-row selection (`data-table-row-selected`), and selected column handles (`data-table-column-selected`) in `TablePlugin` and `useTableControls`

## 54.0.0-beta.33

### Patch Changes

- [`67d00b0`](https://github.com/udecode/plate/commit/67d00b0cbcf6373e96d52fedf0b2a958add40a4a) by [@zbeyens](https://github.com/zbeyens) – Add `key-info` and `keywords` autofill presets, `autoUpdate` on `DatabasePropertyAI`, and `createDatabaseAutoUpdateController` to `platejs/database`

- [`6530de5`](https://github.com/udecode/plate/commit/6530de587b0a20d8b8c66feab6508880640bfe29) by [@zbeyens](https://github.com/zbeyens) – Add non-destructive `focus` (`{ x, y }`) focal-point coordinates with HTML `object-position` round-trip support to `BaseImagePlugin`.

- [`e9ae879`](https://github.com/udecode/plate/commit/e9ae8794a393b9d5ed6763e2d6f8b47e096ee500) by [@zbeyens](https://github.com/zbeyens) – Fix pasting Notion to-do lists, toggles, and callouts from the clipboard so task checkboxes, toggle titles and bodies, and callout blocks with icons are preserved.

## 54.0.0-beta.32

### Patch Changes

- [`59d2bf7`](https://github.com/udecode/plate/commit/59d2bf72a61730cd90df8ac15d36e4408541a0a3) by [@zbeyens](https://github.com/zbeyens) – Add in-process `completeOptions.complete` callback support to `CopilotPlugin` (`platejs/ai/react`) for sync, async, and `AsyncIterable<string>` completions alongside HTTP `api` transport.

- [`c32c004`](https://github.com/udecode/plate/commit/c32c004524234e2882daf47e26135672a120bbda) by [@zbeyens](https://github.com/zbeyens) –

  - Add `BaseParagraphBorderPlugin` / `ParagraphBorderPlugin` and `BaseParagraphShadingPlugin` / `ParagraphShadingPlugin` with typed block-level paragraph borders (`top`, `bottom`, `left`, `right`, `between`, width, dash style, color, padding), full-width block shading distinct from inline highlight, adjacent-paragraph border and margin collapsing, and HTML/Markdown/static rendering parity

- [`56c7bec`](https://github.com/udecode/plate/commit/56c7bec90d95c5138651ce6dcf1657e829a68d75) by [@zbeyens](https://github.com/zbeyens) – Add 9 edge-safe headless subpaths (`platejs/approvals`, `platejs/doc-audio`, `platejs/doc-share`, `platejs/format-blocks`, `platejs/guardrails`, `platejs/meeting-docs`, `platejs/page-chrome`, `platejs/playbook`, `platejs/smart-chip`) for pure ES2023+DOM governance, audio, sharing, format-transfer, guardrails, meeting notes, page chrome, legal playbook, and smart-chip engines.

- [`be849c4`](https://github.com/udecode/plate/commit/be849c435680677752f8d528e7c8b9098787b16d) by [@zbeyens](https://github.com/zbeyens) – Promote the final 11 edge-safe headless AI and MCP Apps engines (`platejs/ai/{artifacts,automations,blocks,canvas,memory,policy,prompt,research,starter,workspace}` and `platejs/mcp-apps`) into single-source `platejs` subpaths with shared internal `edge-crypto` SHA-256/HMAC-SHA-256 primitives, zero Node/React dependencies, and strict ES2023+DOM isolation.

- [`257e8dc`](https://github.com/udecode/plate/commit/257e8dc8444b806676844cf0a4f15277bc44c43a) by [@zbeyens](https://github.com/zbeyens) – Re-export `isComposingKeyEvent`, `ComposingKeyEventLike`, and `ComposingEditorLike` from `platejs/react`, accept React keyboard events in `shouldHandleShortcut` and `matchShortcut`, and apply the unified IME composition guard across shortcut, combobox, table, ink, board, resizable, and CodeMirror handlers.

- [`69c1054`](https://github.com/udecode/plate/commit/69c1054db6f18ead8e898945adca3d6c212f3c09) by [@zbeyens](https://github.com/zbeyens) – Add continuous start/end and first-line/hanging paragraph indents (`indentStart`, `indentEnd`, `firstLineIndent`, `setParagraphIndent`), paragraph before/after spacing (`spaceBefore`, `spaceAfter`, `setSpacing`, `clearSpacing`), and first-party `BasePageFlowPlugin` / `PageFlowPlugin` (`keepWithNext` and pagination flow hints) with HTML and DOCX import/export round-trip.

- [`9482f79`](https://github.com/udecode/plate/commit/9482f794155d573a562353eda9fe7d367b66dbe5) by [@zbeyens](https://github.com/zbeyens) – Export headless `PromptEditorPlugin` (`PROMPT_EDITOR_RECEIVE_TAG`, `PromptEditorPluginState`, `PromptEditorDefinition`) from `platejs/prompt-editor` with plain/Markdown paste normalization, unknown mention chip stripping, active-trigger Copilot suppression, IME-safe plain Enter submission, and controlled value sync.

## 54.0.0-beta.31

### Patch Changes

- [`0203ca1`](https://github.com/udecode/plate/commit/0203ca11c0e7dc8695b3a433bed19c610b388bee) by [@zbeyens](https://github.com/zbeyens) – Cancel pending debounced `CopilotPlugin` auto-triggers when typing or selection moves before the debounce delay elapses.

- [`0d5e594`](https://github.com/udecode/plate/commit/0d5e594361412b8acb346cc97e37428ca23132d0) by [@zbeyens](https://github.com/zbeyens) – Add edge-safe `platejs/deck`, `platejs/emailpress`, `platejs/template`, `platejs/citations`, and `platejs/e2ee-vault` headless subpaths for slide deck projection, EmailPress web/email/RSS compilation, freeze-time template compilation and batch mail-merge, BibTeX/CSL citations, and sovereign E2EE vault recovery/pairing/escrow/archives.

- [`604882f`](https://github.com/udecode/plate/commit/604882fab7dddd58bed4da65e90defee132247ac) by [@zbeyens](https://github.com/zbeyens) –

  - Add edge-safe `platejs/database/records`, `platejs/database/automations`, and `platejs/explainer` subpaths for formula evaluation, relational workspaces, table I/O, portals, AI autofill/linked views, row automations, and live explainer diagrams

- [`cd77177`](https://github.com/udecode/plate/commit/cd7717784f2312a26da7c7f460df12116ead6e5a) by [@zbeyens](https://github.com/zbeyens) –

  - Add edge-safe `platejs/workspace/migrator`, `platejs/workspace/gitsync`, `platejs/workspace/supertags`, `platejs/workspace/synced-block`, `platejs/workspace/branch-inbox`, and `platejs/workspace/document-tabs` subpaths for workspace migration, GitSync, supertags, synced blocks, branch review inbox, and document tabs

- [`8ade6e1`](https://github.com/udecode/plate/commit/8ade6e19370cf363df0a635efe62cc28fd6b67d2) by [@zbeyens](https://github.com/zbeyens) – Speed up large-table row and column edits and large-document mounts by batching structural table mutations and trimming per-element React context and proxy overhead

- [`1268f0f`](https://github.com/udecode/plate/commit/1268f0f44ce34f1472ed87d1889103e00c9498ec) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export chunked document sync and skeleton hydration APIs (`extractDocumentSkeleton`, `workspace.openSkeleton`, `useDocumentSkeleton`, `createWorkspaceSocketCodec`, and `WorkspaceQueryStore` `storeBlocks`) from `platejs/sync*` and `platejs/workspace*`
  - Re-export chunked E2EE snapshot helpers (`sealChunkedEncryptedSnapshot`, `openChunkedEncryptedSnapshot`, `createChunkedSnapshotAssembler`, `maxSnapshotPlaintextChunkBytes`) from `platejs/sync/local` and sparse virtualized viewport APIs (`createSparseHeightMapViewport`, `useSparseHeightMapViewport`, `VirtualizedEditorContent` `heightHint`/`onViewportRangeChange`) from `platejs/react/virtualized`

- [`9f839db`](https://github.com/udecode/plate/commit/9f839dbff20980c65d0942d6edd77d9667d8771f) by [@zbeyens](https://github.com/zbeyens) – Ignore continuation table header mirrors and support `<thead>` to `<tbody>` page-break boundaries in `useTableControls`.

- [`cbdeeb7`](https://github.com/udecode/plate/commit/cbdeeb7b7de22f2a069ed86fcf9b8e2d892ddb71) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Shadow DOM table clipboard range matching and enforce editable-scoped DOM selection writes and clears across node selection, tables, and board clipboard bridges.
  - Preserve accurate caret placement when collapsing details blocks on lens and authored-preview views.

- [`0e53d17`](https://github.com/udecode/plate/commit/0e53d17736cbe7302d1dc7fd5fe3970ff231d141) by [@zbeyens](https://github.com/zbeyens) – Delete an empty paragraph adjacent to a table on Backspace or Delete and move the caret into the facing cell, while preserving a sole `TrailingBlockPlugin` trailing paragraph without extra undo or suggestion churn.

- [`04f3d8b`](https://github.com/udecode/plate/commit/04f3d8b28500b130851b347b97fd5800f3261456) by [@zbeyens](https://github.com/zbeyens) – Cache compiled plugin blueprints, schema declarations, and runtime validation bindings across editor instances, replace Proxy-wrapped frozen collections with native Map/Set subclasses, lazy-initialize plugin stores, and slim table row drag handle rendering.

## 54.0.0-beta.30

### Patch Changes

- [`6fc7971`](https://github.com/udecode/plate/commit/6fc7971c739b9e991e57f424997a90573bf03925) by [@zbeyens](https://github.com/zbeyens) –

  - Add `computeAIDraftDiff`, `extractAIPlainText`, `AIDraftSnapshot.sourceText`, and `AIPlugin` `showChanges` / `turnCount` state (`setShowChanges`, `toggleShowChanges`, `preserveShowChanges`) for live inline AI diff toggling without mutating `SpeculativeLane` or canonical document state.

- [`ce7aaa0`](https://github.com/udecode/plate/commit/ce7aaa02acd1c0b7ace25e985715c1a36cb52d03) by [@zbeyens](https://github.com/zbeyens) –

  - Add `FormattingPlugin.update.capitalize` (`lowercase`, `uppercase`, `title`) preserving inline marks across split text leaves and multi-block selections in one undo step
  - Add `BaseBookmarkPlugin` and `BookmarkPlugin` with Word `CT_Bookmark` slug validation, set/rename/remove/jump commands, and HTML/DOCX round-trip preservation

- [`e850a4c`](https://github.com/udecode/plate/commit/e850a4ceb9412dd5b9346d1d42ed314b87d3ce40) by [@zbeyens](https://github.com/zbeyens) – Add `storage: 'crdt'` option (`CommentStorageMode`) to `BaseCommentsPlugin` and `CommentsPlugin` to persist and sync comment threads, replies, resolve state, app data, and quote-verified anchors natively over `platejs/sync` while keeping `storage: 'external'` as the default.

- [`f4e2288`](https://github.com/udecode/plate/commit/f4e228886db0797149188c3006521ff611ab6992) by [@zbeyens](https://github.com/zbeyens) –

  - Fix typing slowdown in large documents with CRDT comments: refreshing a comment anchor after an edit now reads only the blocks around the comment.
  - Fix unresolved comments re-checking their block on every keystroke while their quoted text is still missing.
  - Fix every keystroke next to a CRDT comment syncing a rewritten comment record to all peers when the comment's anchor still resolves to the same text.

- [`104ec8e`](https://github.com/udecode/plate/commit/104ec8e75f56101f32f1179fb4baae895fa9b94c) by [@zbeyens](https://github.com/zbeyens) – Export `useActiveCommentIds`, `usePendingComment`, `useCommentThread`, and `useOpenCommentThreadIds` from `platejs/comments/react`, retain unchanged `useCommentThreadIndex` map references across range edits, and activate newly created comment threads atomically on `api.create()` composer handoff.

- [`03dbbb4`](https://github.com/udecode/plate/commit/03dbbb410139c6170f5f0a7f72179a53503c7682) by [@zbeyens](https://github.com/zbeyens) – Fix `useMemoryDatabase` crashing when a database block renders in a lens view, such as a live deck slide

- [`267b908`](https://github.com/udecode/plate/commit/267b908a203baa180207c4675367890eccc68f14) by [@zbeyens](https://github.com/zbeyens) – Add optional `wrap` (`'left' | 'right'`), `wrapMargin`, and non-destructive `crop` inset properties (`ImageWrap`, `ImageCrop`) to `BaseImagePlugin` with HTML and Markdown codec round-trip support.

- [`5a63c2b`](https://github.com/udecode/plate/commit/5a63c2b95c2a73eaf6a17e11dea0037ebf8d9cd1) by [@zbeyens](https://github.com/zbeyens) – Focus the editable after mouse and pen ink draw, erase, and lasso gestures when unfocused so `Cmd+Z` undo and typing keep working in Draw mode.

- [`f2c2634`](https://github.com/udecode/plate/commit/f2c2634fd4371e5d6187a90f97943adb31be25af) by [@zbeyens](https://github.com/zbeyens) –

  - Fix iOS Safari hardware-keyboard paste, copy, and cut when a board shape is selected
  - Fix iOS Safari hardware-keyboard copy and cut for multi-cell table selections

- [`fafe850`](https://github.com/udecode/plate/commit/fafe85004de7f668d9abe4268e6cd78abdc5be80) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/non-printing` and `platejs/non-printing/react` (`BaseNonPrintingPlugin`, `NonPrintingPlugin`, `useNonPrinting`) for a view-only non-printing characters toggle (`Mod+Shift+P`).

- [`467e933`](https://github.com/udecode/plate/commit/467e933798a8700975c03a76df5fb3469212b11a) by [@zbeyens](https://github.com/zbeyens) –

  - Forward the `anchored` query option in `useAuthoredGroups`.

- [`9e54a8d`](https://github.com/udecode/plate/commit/9e54a8dd16647ffd9e151970a8576bce6d7ac7ac) by [@zbeyens](https://github.com/zbeyens) – Re-export causal BeeKEM group E2EE (`verifyKeyEpochGraph`, `mergeEpochs`, `laggingWriters`) from `platejs/sync/local` and Cloudflare blind-relay Durable Object hosting (`blindRelayRoom`, `BlindRelayRoomHost`, `appendOnlySqliteStorage`, `BLIND_RELAY_PROTOCOL`) from `platejs/sync/cloudflare`.

  **Migration:**

  - Replace `verifyKeyEpochChain` with `verifyKeyEpochGraph`, pass `previousEpochs` to `rotateKeyEpoch`, and pass `epochs` or `verifiedGraph` to `unwrapEpochKey` and `decryptEnvelope`.
  - Replace `status.epochForked` with `status.needsEpochMerge`, `status.headEpochIds`, and `status.laggingWriterCount`.
  - Replace `rejectStaleEpochWrites` with `maxStaleEpochLag` on `createBlindRelay` and update relay subprotocols to `'blind-relay.2'`.

- [`1d0f65a`](https://github.com/udecode/plate/commit/1d0f65a502adbc2a601f0f015247e429f98c95ca) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `canonicalJsonString` and `canonicalDocumentDigest` from `platejs`
  - Re-export `LocalOplog` causal replay types (`checkout`, `diff`, `blame`, `revert`, `entries`) from `platejs/sync/local`
  - Re-export `createWorkspaceUndoManager` and workspace undo types from `platejs/workspace`

- [`34e3830`](https://github.com/udecode/plate/commit/34e38307fa331e276066914e8cc83c26045c51db) by [@zbeyens](https://github.com/zbeyens) – Clamp table column-resize, row-resize, and row-insert handles at pagination page-break boundaries so split-table controls do not overhang into page headers or footers.

- [`df209a1`](https://github.com/udecode/plate/commit/df209a130ab84fec4abc7c94d3677e8d5a52da33) by [@zbeyens](https://github.com/zbeyens) – Drop the `@tanstack/react-virtual` peer dependency from `platejs/react/virtualized`, export `requestMeasure` from `platejs/react`, expose `AnchorGeometry.estimated` and `PageLayoutSnapshot.settled`, and support windowed pagination composition with `VirtualizedEditorContent`

- [`0c110ba`](https://github.com/udecode/plate/commit/0c110ba9eac87de2097eb7173705950c5058ebe0) by [@zbeyens](https://github.com/zbeyens) – Add `InkPlugin.api.measureAnchor` and `InkPlugin.api.addAnchoredMark` on top of Plite's `AnchorGeometry` so ink marks and stroke-backed text stay locked to measured block, `[data-ink-box]` void, and text geometry across container widths, font sizes, CSS transform scale, and scroll offsets.

- [`b61bb90`](https://github.com/udecode/plate/commit/b61bb907bedd0654dd66b06b0495d13544177002) by [@zbeyens](https://github.com/zbeyens) – Support line-box geometry, `TextQuoteSelector` fuzzy relocation, and `RelativeAnchorOffset` targets in `InkPlugin` (`measureAnchor`, `addAnchoredMark`, and `renderInkPassageSvg`), and batch `InkContent` layout frames with `requestMeasure`

- [`75ad381`](https://github.com/udecode/plate/commit/75ad381ebc941c8f352c882b698c22d001bb9727) by [@zbeyens](https://github.com/zbeyens) – Add stroke-backed editable text bindings to `platejs/ink/react` so `InkPlugin` can render content-addressed, timeline-driven stroke playback directly over editable text blocks while keeping them selectable, editable, undoable, and exportable.

- [`6058697`](https://github.com/udecode/plate/commit/6058697db5b6980a9a902061dafd5975607fba19) by [@zbeyens](https://github.com/zbeyens) – Re-export multi-tab sync coordination APIs across `platejs/sync`, `platejs/sync/local`, `platejs/sync/server`, `platejs/workspace`, `platejs/workspace/server`, and `platejs/workspace/query`.

- [`b0e35bb`](https://github.com/udecode/plate/commit/b0e35bbc83fe708a2385d2dde47911436c89d281) by [@zbeyens](https://github.com/zbeyens) –

  - Auto-attribute Plate editor and view commits from `createEditor({ userId })` and `createEditorView(editor, { authorId })` so `editor.api.history.undo({ authors })`, `redo({ authors })`, and `revert` work across text, suggestions, and ink marks without manual `author` options.
  - Add `ignoredOrigins` and `trackedOrigins` to `HistoryPlugin` state, forward `filter` and `onMissingParent` in `useEditorHistory`, and re-export causal history types from `platejs/history` and `AuthoredRewindTarget` from `platejs/authored`.

- [`0d0f121`](https://github.com/udecode/plate/commit/0d0f1218721e07f9dc179a3bf4130db2e4ca8771) by [@zbeyens](https://github.com/zbeyens) – Re-export resilient range and line-box anchor primitives (`captureTextQuoteAnchor`, `relocateTextQuoteAnchor`, `isTextQuoteAnchor`, `isRelativeAnchorOffset`, `editor.read.authored.viewBlocks`) and rebound React hooks (`useRangeAnchorGeometry`, `useRangeAnchorGeometryFrame`, `useLineBoxAnchors`, `useLineBoxAnchorsFrame`)

- [`42466df`](https://github.com/udecode/plate/commit/42466df87634936cb46d2dfc561fb3bbbb0baee6) by [@zbeyens](https://github.com/zbeyens) – Export shared comment command helpers from `platejs/comments`, app shortcut guards and label formatting from `platejs/react`, and workspace search text helpers from `platejs/workspace/query`

- [`396aa63`](https://github.com/udecode/plate/commit/396aa63a30ad026b0d7c473d8610eecbe404bdbb) by [@zbeyens](https://github.com/zbeyens) – Cache projected static editor views across structurally identical `{ children, roots, records, meta }` document wrappers in `platejs/static`.

- [`e17e345`](https://github.com/udecode/plate/commit/e17e3451a658682d774230d3eacdbcf00cebeb6e) by [@zbeyens](https://github.com/zbeyens) – Re-export structured selection and bookmark APIs and migrate `TablePlugin` cell selection to `GridCellSelection`

  - Re-export `MultiRangeSelection`, `GridCellSelection`, `SelectionBookmark`, `NodeDecoration`, and `createSelectionBookmark` / `mapSelectionBookmark` / `resolveSelectionBookmark` / `isSelectionBookmark` from `platejs`.
  - Migrate `BaseTablePlugin` and `TablePlugin` rectangular table cell selection onto `GridCellSelection` and zero-re-render `NodeDecoration` painting.
  - Remove `MultiBufferSelection` from `platejs/workspace` in favor of `MultiRangeSelection | TextSelection | null`.

  **Migration:** Code inspecting `editor.read.selection.value()` for table cell selections should handle `SelectionApi.isGrid(selection)` alongside `SelectionApi.isNode(selection)` (or read `editor.read.selection.nodes()` / `editor.read.selection.grid()`). Replace `MultiBufferSelection` imports from `platejs/workspace` with `MultiRangeSelection | TextSelection | null` from `platejs`.

- [`411486a`](https://github.com/udecode/plate/commit/411486a417b45bf696f25b38827b1e41d4024626) by [@zbeyens](https://github.com/zbeyens) –

  - Add `platejs/timeline` deterministic scrubbable 60-fps timeline clock, keyframe track evaluator, and session/document record-set keyframe binding APIs.
  - Add `platejs/react` zero-re-render timeline hooks (`useTimeline`, `useTimelineFrame`, `useTimelineSelector`, `useTimelineTrack`) and layout-stable node/toolbar anchor geometry hooks (`useAnchorGeometry`, `useAnchorGeometryFrame`, `useRegisterAnchor`).

- [`b2270c8`](https://github.com/udecode/plate/commit/b2270c8907bb6511f0e6ac32a89d86375cf16ace) by [@zbeyens](https://github.com/zbeyens) – Skip `TrailingBlockPlugin` corrections during remote collaboration and history replay updates so synced editors stay aligned with the confirmed room document and can apply kept offline edits without stale refusals.

- [`859a329`](https://github.com/udecode/plate/commit/859a329fe50684926b3a632dffc7e6380f9ce032) by [@zbeyens](https://github.com/zbeyens) – Mirror `defineTrigger`, `commitOrigin`, transactional sync outbox, durable projection cursors, durable TTL-leased actor presence, and fenced idempotent server turns from `plitejs` across `platejs`, `platejs/sync/server`, `platejs/sync/cloudflare`, and `platejs/ai`.

- [`d517524`](https://github.com/udecode/plate/commit/d517524327726a9d13c26c41050dc047b770b15d) by [@zbeyens](https://github.com/zbeyens) – Add opt-in `cascade: true` to `AuthoredDecision` (`at`, `changes`, and `groups`) on `AuthoredPlugin.update.decide` to decide requested cards or changes together with required same-author dependencies atomically in one commit and undo step while failing closed as `blocked` on foreign-author or opposite-verdict dependencies.

- [`4a10252`](https://github.com/udecode/plate/commit/4a10252ba8a75a3037cce0b21d37db4b8476a267) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `kind: 'grid'` on `AuthoredChangePart` and `AuthoredGroupPart` from `platejs/authored` and handle `kind: 'grid'` in `editorAgent` stored-document visibility checks and suggestion summaries.
  - Guard `TablePlugin`'s iOS Safari clipboard bridge cleanup timer so it clears the DOM selection only if the selection still matches the bridged cell range.

- [`576e484`](https://github.com/udecode/plate/commit/576e4844fd0a0c383a7858ec9d7a4d5ee34f1110) by [@zbeyens](https://github.com/zbeyens) – Scope combobox store notifications to the active popup and skip selection reads while closed

- [`e9b33d9`](https://github.com/udecode/plate/commit/e9b33d9f8c68a2dba7cb5f145483cbb4f1e7671b) by [@zbeyens](https://github.com/zbeyens) –

  - Fix a comment thread stretching over replacement content when its text is replaced as part of a larger edit, such as `tx.value.replace` or a remote peer's replace. The thread now re-attaches to its quoted text when the new content still has it, and otherwise reads `status: 'unavailable'` until its text comes back, so typing in the new content no longer rewrites and syncs its comment record on every keystroke.

- [`fa93647`](https://github.com/udecode/plate/commit/fa93647a04ee4cf461fd4e866044eef46ab703ec) by [@zbeyens](https://github.com/zbeyens) – Export `isComposingKeyEvent` from `platejs/dom` and unify Plate IME shortcut guards onto it.

- [`396e7df`](https://github.com/udecode/plate/commit/396e7dff3d5f611d66a90386a910baadb6a1999e) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/database` and `platejs/database/react` entrypoints with database schema, query, calculation, clipboard, history, in-memory store, and React view controller primitives.

- [`4c1053b`](https://github.com/udecode/plate/commit/4c1053b18ff25d6dda30b6ad56c459f5fbce4f2c) by [@zbeyens](https://github.com/zbeyens) – Add `gallery`, `list`, `calendar`, `timeline`, and `chart` database layouts, `status`, `person`, `files`, `created-time`, and `edited-time` property types, `groupRowsByProperty` grouping, row template helpers, `useDatabaseList`, and property AI autofill configuration on `platejs/database` and `platejs/database/react`.

- [`a5e4905`](https://github.com/udecode/plate/commit/a5e49055170a42507e4aaa86f7589870107882f0) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/dnd` (`BaseDndPlugin`) and `platejs/dnd/react` (`DndPlugin`, `DndExternalDropProvider`, `useDndDropIndicator`, `useDndGutterPosition`, `useDndBlockHover`, `startNativeBlockDrag`, `setExternalDragGhost`, `copyBlockLink`) for shared block drag-and-drop and external drop routing

- [`3d3de0d`](https://github.com/udecode/plate/commit/3d3de0d7c29446bfe0bf2970ce9a130f20f37905) by [@zbeyens](https://github.com/zbeyens) – Add DOCX round-trip support for user-named bookmarks, paragraph pagination flow (`keepNext`, `keepLines`, `widowControl`, `pageBreakBefore`), `TOC \c` caption tables, and ordered fallback DOCX element decoders.

- [`e54338e`](https://github.com/udecode/plate/commit/e54338e24259d4b87e4701dc6182254147657b26) by [@zbeyens](https://github.com/zbeyens) – Reduce React wrapper nesting in element, text, leaf, and content renderers to prevent deep-tree SSR stack overflows and hydration mismatches in React 19

- [`2d7de0f`](https://github.com/udecode/plate/commit/2d7de0f3d630f8d13e9150910268d8c9925abed3) by [@zbeyens](https://github.com/zbeyens) – Route internal deep clones across comments, footnotes, AI context, and DOCX through Plite's Hermes-safe clone helper.

- [`4fee183`](https://github.com/udecode/plate/commit/4fee183455c0b47330198f30fc9afcd66f43c34a) by [@zbeyens](https://github.com/zbeyens) – Skip redundant `InkContent` layout re-measurement on text keystrokes in unmarked blocks when no ink marks changed or moved.

- [`76dbc62`](https://github.com/udecode/plate/commit/76dbc62607a4167699a382000fe2eaf146b71631) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `plitejs` schema-lens combinators, `defineSchemaLensGraph`, translation helpers, and `SyncSchemaBoundary` types from `platejs` and `platejs/sync/server`
  - Accept `SchemaLens` values directly as steps in `defineDocumentMigrations` while preserving detached selections and comment anchors

- [`56d08cf`](https://github.com/udecode/plate/commit/56d08cf2649ffede11a2864310a7c93c5a556cfe) by [@zbeyens](https://github.com/zbeyens) – Prefer `sourceUrl` in `BaseVideoPlugin` plain-text serialization, omit empty URL parentheses across media plain-text encoders, and guard zero or non-integer pixel dimensions in `BaseImagePlugin` DOCX import and export.

- [`c5f16e9`](https://github.com/udecode/plate/commit/c5f16e9db052799a69fd2cf70bdbcf6b89675d79) by [@zbeyens](https://github.com/zbeyens) – Add configurable multi-level list style schemes (`defaultLevelStyles`, `ListLevel.style`, `LIST_STYLE_SCHEMES`, `LIST_PRESETS`, `createListLevels`), live compound outline label resolution (`read.marker`, `formatListOrdinal`), and DOCX multi-level style/glyph round-trip support to `BaseListPlugin` and `ListPlugin`

- [`3ce314e`](https://github.com/udecode/plate/commit/3ce314e9d3b2183a215e0b6d7bdf6d1f1b0065ef) by [@zbeyens](https://github.com/zbeyens) – Dispatch persisted named envelopes in `migrateDocument` by lineage `id` and `version`, running the ordered step chain for older versions without fingerprint matching and admitting lossless same-version additive schema changes while failing closed with a schema mismatch error on lossy repairs, set canonicalization takeovers, unique-value rewrites, lost authored members, dropped records, or validation errors. Remove `sourceFingerprints` from `defineDocumentMigrations`.

  **Migration:** Delete `sourceFingerprints` from every `defineDocumentMigrations({ ... })` call and remove any `import { fingerprint } from './migrations/.../from'` imports used only for it.

- [`08e1dce`](https://github.com/udecode/plate/commit/08e1dce59d03d9a8d8379be4a49d41876c100107) by [@zbeyens](https://github.com/zbeyens) –

  - Mirror `projectDocumentChange`, `liftLensChange`, sub-block `text.mask` lens types, and `SyncServerOptions.lens` from `plitejs`

- [`00623db`](https://github.com/udecode/plate/commit/00623dbf43d121e919fe6b805e15120c7dd511ed) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `plitejs` spatial pointer presence types, hooks (`useSyncRemotePointerIds`, `useSyncRemotePointer`), and lifted sync-grant delegation constants and `{ prefix, access? }` matchers from `platejs/sync`, `platejs/sync/server`, and `platejs/sync/react`. Note: grants with more than 32 entries or `{ prefix }` entries require upgraded v2 clients, and `SyncPlugin.create({ delegatedActors })` throws `TypeError` on invalid entries.

- [`52dfcb0`](https://github.com/udecode/plate/commit/52dfcb0129e0c71046c0bb0d1fdf9069f481f143) by [@zbeyens](https://github.com/zbeyens) – Re-export reactive workspace IVM queries (`WorkspaceQueryStore.watch`, `queryHierarchy`, `evaluateRecordFilter`, FTS5 `fields`/`orderBy`/`offset`, `countDistinct`) from `platejs/workspace/query` and `useWorkspaceQuery` from `platejs/workspace/react`.

- [`bd2e1be`](https://github.com/udecode/plate/commit/bd2e1befadc9af6b814314cef82f08fec93b1fd0) by [@zbeyens](https://github.com/zbeyens) –

  - Extend `BaseTablePlugin` `read.canSplit` and `update.split` (`TableSplitOptions`) to batch-unmerge all merged cells in multi-cell selections and subdivide an unmerged 1x1 cell into `rows` and `columns` while updating sibling spans and column widths.
  - Keep body rows as `<td>` cells when unmerging a merged cell that spanned a header row and body rows.

- [`825dc84`](https://github.com/udecode/plate/commit/825dc8458acb2bff80a7ac37d1e573d5fe2ca485) by [@zbeyens](https://github.com/zbeyens) –

  - Land the caret in an editable block after inserting or upserting a table of contents with `{ select: true }`, keeping the TOC selected when no writable block can follow.

- [`50cc3c9`](https://github.com/udecode/plate/commit/50cc3c98d63db930c1aac835586bec25cd0a19fc) by [@zbeyens](https://github.com/zbeyens) – Re-export live multi-document `MultiBuffer` excerpt primitives (`createMultiBuffer`, `WORKSPACE_MULTIBUFFER_ORIGIN`, `useMultiBuffer`, `createMultiBufferDecorationSource`, `resolveMultiBufferAnchorTarget`, `useMultiBufferAnchorGeometry`) and `WorkspaceUndoManagerOptions.mergeWindowMs` from `platejs/workspace` and `platejs/workspace/react`.

- [`0beffb5`](https://github.com/udecode/plate/commit/0beffb51fad8edda5f933d21d0764383104ad584) by [@zbeyens](https://github.com/zbeyens) – Re-export shared-subtree workspace transclusion primitives (`createWorkspaceTransclusion`, `useWorkspaceTransclusion`, `attachTransclusionPortal`, `detachTransclusionPortal`, `flattenTransclusions`, `validateTransclusionGraph`, and document/slice codecs) from `platejs/workspace` and `platejs/workspace/react`.

## 54.0.0-beta.29

### Patch Changes

- [`984c23e`](https://github.com/udecode/plate/commit/984c23e7a11312adb8493c0d1dd487ebadacd90d) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `EditorStatic` and `renderStaticHtml` hiding the empty line when the last text of a block ends with a line break, and preserve root `style` attributes such as `white-space: pre-wrap` when parsing static HTML documents.

- [`ed747f3`](https://github.com/udecode/plate/commit/ed747f30fbb04ecbc7935b6e4f8fa689f56f371d) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/workspace/blobs` with `createBlobUploadHandler`, accept canonical `blob:<sha256>` URIs natively in `platejs/media` and `platejs/upload`, and add optional `blobs` offload and read support to `importDocx` and `exportDocx`.

- [`6202bcf`](https://github.com/udecode/plate/commit/6202bcf1ebf9fe06bc1c1dc1804cd06e15945c45) by [@zbeyens](https://github.com/zbeyens) – Keep table controls visible briefly after the pointer leaves the table, and mark the wrapper with `data-table-hovered` meanwhile

## 54.0.0-beta.28

### Patch Changes

- [`65137eb`](https://github.com/udecode/plate/commit/65137eb6cc9c4070a915cb0457b44bce5fb46270) by [@zbeyens](https://github.com/zbeyens) – Fix `CopilotCompleteOptions['fetch']` to accept standard `(input, init) => Promise<Response>` functions without requiring Bun's `fetch.preconnect`

- [`29cfaa9`](https://github.com/udecode/plate/commit/29cfaa9e2217f1ba7537271f16310807562d270d) by [@zbeyens](https://github.com/zbeyens) – Re-export `directoryHandleFileSystemAdapter` and its structural directory handle types from `platejs/workspace`

- [`d29e880`](https://github.com/udecode/plate/commit/d29e8806518eb1f5d5e8b7c396c8290792f22029) by [@zbeyens](https://github.com/zbeyens) – Re-export `SpeculativeLane` core APIs and React hooks (`useSpeculativeLanes`, `useSpeculativeLane`) and back `CopilotPlugin` inline ghost completions with `SpeculativeLane` for zero-history-pollution streaming

- [`670076f`](https://github.com/udecode/plate/commit/670076fee4e1861f7c591ddc0ee97e6cc5f87042) by [@zbeyens](https://github.com/zbeyens) – Add optional `granularity: 'block'` mode to `AuthoredPlugin.api.proposeComparison` to emit one independently decidable change ID per changed top-level block in a single atomic commit while preserving locked blocks.

- [`f32b774`](https://github.com/udecode/plate/commit/f32b774ecfce1d8b9bb90c59cc03b1e3a52c5387) by [@zbeyens](https://github.com/zbeyens) – Re-export widened `WorkspaceCreateEditorContext.initialValue` (`EditorDocumentValue | PersistedDocument`) and fail-closed `WorkspaceErrorCode` (`'corrupt-storage'`, `'schema-mismatch'`) from `platejs/workspace` so `openWorkspace({ storage })` composes directly with `migrateDocument(..., { source: 'current' })`.

## 54.0.0-beta.27

### Patch Changes

- [`915bf92`](https://github.com/udecode/plate/commit/915bf92c806f50f008796d3fde8e82ebc4abb048) by [@zbeyens](https://github.com/zbeyens) –
  - Add `platejs/workspace/query` re-exporting the disposable SQLite `WorkspaceQueryStore`, SQL filter compilers, FTS5 query compiler, and Web Worker RPC helpers (`createWorkspaceQueryStore`, `createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`, `compileShapeFilterToSql`, `compileRecordFilterToSql`, `compileFts5Query`, `extractDocumentBodyText`, `WorkspaceQueryError`).
  - Re-export `WorkspaceDelta`, `WorkspaceDocDelta`, `WorkspaceRecordDelta`, and `WorkspaceRemoveReason` from `platejs/workspace`.

## 54.0.0-beta.26

## 54.0.0-beta.25

### Patch Changes

- [`6d52a70`](https://github.com/udecode/plate/commit/6d52a70331b17c5c22e2b561f1d1a627af6122c4) by [@zbeyens](https://github.com/zbeyens) – Add native `[[wikilink]]`/`![[embed]]` Markdown support to `BaseReferencePlugin`, span-preserving Markdown parse/serialize APIs (`parseMarkdownWithSpans`, `serializeMarkdownPreservingSpans`, `createMarkdownBridgeCodec`) to `platejs/markdown`, and filesystem bridge re-exports with frontmatter/embed projection to `platejs/workspace`

## 54.0.0-beta.24

### Patch Changes

- [`2854149`](https://github.com/udecode/plate/commit/2854149593d7880cb42624bb1502c970213f5411) by [@zbeyens](https://github.com/zbeyens) –
  - Add `platejs/sync/local` exporting `LocalSyncPlugin` and re-exporting `plitejs/sync/local` storage, oplog, E2EE, and blind-relay APIs.
  - Re-export `createWebLocks` and durable `storage`/`locks` options on `SyncPlugin` (`platejs/sync`), and `openWorkspace` on `platejs/workspace`.

## 54.0.0-beta.23

### Patch Changes

- [`76e463f`](https://github.com/udecode/plate/commit/76e463fc73aacbf69c717122b9a58ed9bd8cc813) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/workspace`, `platejs/workspace/server`, and `platejs/workspace/react` re-exporting `plitejs/workspace*` along with `extractPlateDocProjection` and `createPlateDocProjection` for Plate documents.

## 54.0.0-beta.22

### Patch Changes

- [`540b348`](https://github.com/udecode/plate/commit/540b348e5c78456a7023b6ba46f11201e0ba911c) by [@zbeyens](https://github.com/zbeyens) – Support inline and block widget, replace, and atomic decorations in plugin `decorate` and `EditorStatic` (skipping non-mark and `static: false` decorations in DOCX export), and render `CopilotPlugin` ghost text through native inline widget decorations.

## 54.0.0-beta.21

### Patch Changes

- [`3263784`](https://github.com/udecode/plate/commit/3263784e029063fd39f7d15e49599de290ebc638) by [@zbeyens](https://github.com/zbeyens) –
  - Re-export Plite writable bidirectional lens APIs (`defineLens`, `defineRecordLens`, `composeLenses`, `EditorLensError`) and support `<EditorRoot lens>` and lens-confined `createEditorAgent` views

## 54.0.0-beta.20

### Patch Changes

- [`0d86b26`](https://github.com/udecode/plate/commit/0d86b26e19a64e98b0a24824f863bd3d6f7730c7) by [@zbeyens](https://github.com/zbeyens) –

  - Add optional library-agnostic structured-block payloads (`blocks`, `EditorBlockToolSchema`, `EditorBlockToolAdapter`, `EditorReadBlock.data`) to `getEditorTools`, `createEditorAgent`, `createSyncServerAgent`, `registerEditorTools`, and `useEditorAgent` while preserving WebMCP `'suggest'` confinement and default-deny `allowRemoteMediaUrl` checks
  - Allow Plate `definePlugin` schemas to declare typed `schema.records` sets and enforce `BaseLockPlugin` admission checks on locked document-scoped record mutations

- [`b37a7d5`](https://github.com/udecode/plate/commit/b37a7d5d410b8c5110b6d0dad2ab743b03d13758) by [@zbeyens](https://github.com/zbeyens) – Wire Plate `editor.branch()` runtime cloning (preserving `userId`, plugin stores, dynamic runtime installs, and structural sharing), re-export `isEditorBranch()` and `EditorBranch*` types from `platejs`, and allow direct `createEditorAgent` edits on isolated document branches without pending-suggestion aborts.

- [`4913782`](https://github.com/udecode/plate/commit/49137823e614c0ef02165eea0f61391e026d6820) by [@zbeyens](https://github.com/zbeyens) –
  - Forward `schema.records` declarations from `definePlugin` into the compiled editor schema so plugins can register typed CRDT record sets with `defineRecordSet`.

## 54.0.0-beta.19

## 54.0.0-beta.18

### Patch Changes

- [`00f2e7d`](https://github.com/udecode/plate/commit/00f2e7d33a48eaee4fdbdbef9bb1893af0d6cfee) by [@felixfeng33](https://github.com/felixfeng33) –
  - Show `BlockPlaceholderPlugin` placeholders on a focused single empty block when `EditorContent` does not set a `placeholder` prop.

## 54.0.0-beta.17

### Patch Changes

- [`8ee72e7`](https://github.com/udecode/plate/commit/8ee72e795429f52fee828992188a3c20d3419575) by [@zbeyens](https://github.com/zbeyens) –
  - Re-export `defineIndex`, `EditorIndexCycleError`, `useEditorIndex`, and reactive index types from `platejs` and `platejs/react`.
  - Export `tocHeadingsIndex` from `platejs/toc`, and back `BaseTocPlugin` and `BaseFootnotePlugin` reads with incremental reactive indexes.

## 54.0.0-beta.16

### Patch Changes

- [`0e9bd17`](https://github.com/udecode/plate/commit/0e9bd172b2101466d65bd1556ae4d5939d99ec75) by [@zbeyens](https://github.com/zbeyens) –

  - Admit real Microsoft Word for Mac `0xa220` zero-padded ZIP growth hints, Central-Directory-verified bit-3 data descriptors, canonical Transitional and Strict passive OOXML namespaces, allowlisted Word fields, and XML-only charts and SmartArt under `importDocx(..., { retainSource: true })` while keeping `word/embeddings/*` and active payloads refused.
  - Preserve untouched Word body units, custom paragraph styles and legal numbering on in-place edited clauses, `styles.xml`, `theme1.xml`, `numbering.xml`, `settings.xml`, `fontTable.xml`, multi-section headers and footers, and surviving `endnotes.xml` entries when exporting edits with a retained Transitional `DocxSource`, while enforcing non-review disclosure checks on `accepted` and `proposed` exports.
  - Add optional symmetric `getAuthor` (sharing `DocxCommentAuthor`) to `exportDocx` and `importDocx` so tracked changes display human author names in Word and verify back to canonical user IDs on re-import without trusting `word/people.xml`.
  - Round-trip multiple Word table row revisions (`w:trPr/w:ins`, `w:trPr/w:del`), contiguous whole-column revisions (`w:cellIns`, `w:cellDel`, `w:tblGridChange`), non-crossing row revisions in merged tables, cell vertical alignment (`w:vAlign`), and table, row, and cell property revisions (`w:tblPrChange`, `w:trPrChange`, `w:tcPrChange`, and standalone `w:tblGridChange`) across `exportDocx` and `importDocx`.
  - Round-trip editable Word dynamic fields (`PAGE`, `NUMPAGES`, `REF`, `MERGEFIELD`, `DATE`, `SEQ`) through `BaseFieldPlugin` (`wordInstruction`), body and comment `@mentions` through `BaseMentionPlugin` (using native `mailto:` hyperlinks in `word/comments.xml` for Word 365 Modern Comments compatibility), and `w16cex` comment reactions (`DocxComment.reactions` in `word/commentsExtensible.xml`).
  - Export headless `BasePaginationPlugin` from `platejs/pagination` and unify `BasePaginationPlugin`/`PaginationPlugin` `layout.page` multi-section page settings (`orientation`, `customSize`, `columns`, `sections`, `differentFirstPage`, `differentOddEven`) and editable `header:*`/`footer:*` named roots with `exportDocx` and `importDocx`, supporting tracked changes, comments, and dynamic fields inside headers and footers.

- [`8de9758`](https://github.com/udecode/plate/commit/8de97587cc9183826a564f34e149e8f239e4253a) by [@zbeyens](https://github.com/zbeyens) – Add Shift-drag and hold-to-straighten snapping plus Escape-to-exit in `platejs/ink/react`

- [`36e5a27`](https://github.com/udecode/plate/commit/36e5a2715e33df015b76e4c43214028858e3b744) by [@zbeyens](https://github.com/zbeyens) – Improve Word `.docx` tracked changes and comments fidelity:

  - Export full 5-part modern Word comment packages (`comments.xml`, `commentsExtended.xml`, `commentsIds.xml`, `commentsExtensible.xml`, and `people.xml`) with valid MS-DOCX relationships, UTC timestamps, valid 3-entry `theme1.xml` style lists, and Word `compatibilityMode="15"` so exported `.docx` files open cleanly in Microsoft Word Desktop without recovery prompts or Compatibility Mode.
  - Import Word `commentsExtensible.xml` UTC dates (`w16cex:dateUtc`), native run/paragraph format revisions (`w:rPrChange`, `w:pPrChange`), paired move revisions (`w:moveFrom`/`w:moveTo`), point-anchored comments, and lossless table row revisions (`w:trPr/w:ins|w:del`).
  - Retain the `.docx` source on round-trip when multiple authors share one editor instance.

- [`e20d5ff`](https://github.com/udecode/plate/commit/e20d5ff5e9b69944f75aabf6e913c48a4122e5e7) by [@zbeyens](https://github.com/zbeyens) – Add `FindReplaceOptions` (`preserveCase` and opt-in `expandCaptures`) to `BaseFindPlugin`'s `update.replace` and `update.replaceAll`, resolving regex captures against each match's pre-mutation text run and skipping identical multi-leaf replacements without mutating marks or history

- [`ff9f40a`](https://github.com/udecode/plate/commit/ff9f40abf33d01a178a26864d39348d4cbaa8148) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `defineRecordSet`, fractional-index helpers, and record CRDT primitives from `platejs`.
  - Declare `BaseInkPlugin` `ink-digitized` as a typed `mutable: true` record set and update digitized metadata atomically without dropping and recreating records.

- [`b0e7e42`](https://github.com/udecode/plate/commit/b0e7e427a2323a586741aee4e1270395640081c7) by [@zbeyens](https://github.com/zbeyens) –

  - Add automatic table creation and single-cell fill or expansion when pasting uniform multi-row tab-separated text into `TablePlugin`
  - Decode RFC 4180 escaped internal quotes in tab-separated text and refuse structural table paste expansion on grid-locked tables

- [`3c4e8bf`](https://github.com/udecode/plate/commit/3c4e8bf4c3552ec476bb6ba8cee7811de5522560) by [@zbeyens](https://github.com/zbeyens) – Replace `BlockPlaceholderPlugin` `placeholders` and `query` state with a single `placeholder` string or resolver callback, rename `BlockPlaceholderQueryContext` to `BlockPlaceholderContext`, export `BlockPlaceholderResolver`, and suppress double placeholders on single empty container blocks when `EditorContent` has a `placeholder` prop.

  **Migration:** Replace `placeholders` and `query` with `placeholder`:

  ```tsx
  BlockPlaceholderPlugin.configure({
    initialState: {
      placeholder: ({ path, type }) =>
        path.length === 1 && type === 'paragraph'
          ? 'Type something...'
          : undefined,
    },
  });
  ```

- [`b8a089d`](https://github.com/udecode/plate/commit/b8a089def1152f92dccf2dd0c096fde0b8669f60) by [@zbeyens](https://github.com/zbeyens) – Add table presentation properties (`borderStyle`, `density`, `layout`, `striped`, `stickyHeader`, `stickyColumn`, cell `verticalAlign`), headless column sorting (`read.canSortColumn`, `update.sortColumn`), tabular serialization (`read.serialize` for CSV, Markdown, and TSV), and `useTableControls` double-click column auto-fit plus between-axis `+` insert buttons (`getInsertButtonProps`).

## 54.0.0-beta.15

### Patch Changes

- [`3566084`](https://github.com/udecode/plate/commit/3566084e482a91b4484d86480d73e0e307911d79) by [@zbeyens](https://github.com/zbeyens) – Allow `extractDocumentReferences` and `evaluateReferenceDrift` in `platejs/reference` to recognize custom inline element types via `inlineTypes` (plus built-in `field` inline elements), and move `BaseReferencePlugin` HTML decode priority from `11` to `15` so `BaseReferencePlugin` and `BaseInlineEquationPlugin` coexist without HTML priority collision.

- [`5f5f2ff`](https://github.com/udecode/plate/commit/5f5f2ff72d7aa033f9acf00b86f7b6719e5c66a8) by [@zbeyens](https://github.com/zbeyens) –
  - Forward `schema.roots` in `definePlugin` (`PluginSchemaDeclaration`) so plugins can declare closed-schema named secondary document roots alongside element-owned `contentRoots`.
  - Add optional `enabled` and `matchRoot` props to `PaginationContentProps` in `platejs/pagination/react` so multi-root documents can paginate matched named roots (such as document tabs) with zero-remount Pageless/Paged toggling while keeping unmatched sub-roots unpaginated.

## 54.0.0-beta.14

### Minor Changes

- [`d8a67ef`](https://github.com/udecode/plate/commit/d8a67ef3bdb114d8a02e067cb3ef1bbb7d5392a4) by [@zbeyens](https://github.com/zbeyens) – Add stateless `platejs/reference` entrypoint (`BaseReferencePlugin`, `extractDocumentReferences`, `evaluateReferenceDrift`) unifying rename-safe wikilinks, block references, and version-pinned citations with RFC 3986 Markdown, HTML, DOCX, and plain-text codecs.

### Patch Changes

- [`dbbb189`](https://github.com/udecode/plate/commit/dbbb189c81acdf72978d8e356feefe46432a2f79) by [@zbeyens](https://github.com/zbeyens) – Add optional `actions` (`CalloutAction[]`) schema property and HTML, Markdown, and Word export support to `BaseCalloutPlugin` in `platejs/callout`.

  **Migration:** Editors installing `BaseCalloutPlugin` get an updated compiled schema fingerprint; regenerate schema artifacts with `plate generate` if your app pins fingerprints.

- [`1621244`](https://github.com/udecode/plate/commit/1621244a408833dae66e379cf11f86a4794a7db7) by [@zbeyens](https://github.com/zbeyens) – Harden HTML CSS serialization and server style parsing, fix `<template><math>` namespace handling, and compile detached `renderStaticHtml` plugins once with upfront `document`, `props`, and `presentation` validation.

- [`cd7a514`](https://github.com/udecode/plate/commit/cd7a514c371a4ee6b347e389ef89a44402159e31) by [@zbeyens](https://github.com/zbeyens) –

  - Skip elements and marks declaring `inputRuleVeto` (such as code blocks and inline code) in `useCombobox` across trigger opening, active query refreshes, straddling marks, and completion.
  - Fix `useCombobox` trigger offset resolution at formatted leaf boundaries and multi-trigger typed chunks.
  - Skip idle DOM reads in `useCombobox` ARIA sync when no popup is active.

- [`7fe1a53`](https://github.com/udecode/plate/commit/7fe1a53602b1f2bbd6eb735b53016e4aa56a82a2) by [@sin6626](https://github.com/sin6626) – Keep active inline combobox queries open and completing cleanly when toggling marks such as bold splits the query across adjacent text leaves.

- [`e151464`](https://github.com/udecode/plate/commit/e1514645977ba95f1daaf06542c6f22b03d96379) by [@zbeyens](https://github.com/zbeyens) –

  - Refuse mirrored field fills atomically across default, mixed, post-patch, same-transaction, and exclusive child-root `editor.update` commits when a field or same-name sibling holds a pending authored deletion, while keeping `collaboration`-tagged peer commits and standalone or batch authored review decisions unblocked.

- [`a049409`](https://github.com/udecode/plate/commit/a049409362d3910ce249ab6ab678bf51c9ba4bf7) by [@sin6626](https://github.com/sin6626) – Keep list items intact when Backspace deletes a leading inline void or atom such as a mention directly after it.

- [`d8b49a8`](https://github.com/udecode/plate/commit/d8b49a85fb4dea453e3088358952ce7b8adf4910) by [@zbeyens](https://github.com/zbeyens) –

  - Validate stored CSS values on `BaseFontColorPlugin`, `BaseFontBackgroundColorPlugin`, `BaseFontFamilyPlugin`, and `BaseFontSizePlugin` (`validationVersion: 1`, which updates compiled schema fingerprints for editors installing those plugins) and strip unsafe legacy v53 style values in `migrateV54`
  - Enforce CSS safety across Markdown `<span style="...">` parsing and serialization (`markdown-unsafe-content`) and `inject.nodeProps` inline styles while preserving quoted font names and escaped CJK font families
  - Confine `BaseFormattingPlugin` (`clear` and `apply`) to writable nodes so locked and `readOnly` elements stay untouched while unlocked siblings still update
  - Veto input rules inside `BaseKbdPlugin`, guard `BaseStylePlugins` Docs paste detection when `document.body` is null, and release `FormatPainterPlugin` anchors on presentation release while disarming `once` brushes only after commit

- [`d6ba8a6`](https://github.com/udecode/plate/commit/d6ba8a642f908262a4b9fc1c154c31822ec33144) by [@zbeyens](https://github.com/zbeyens) – Extend `EditorVisibilityFilter` in `platejs/ai` with `{ forDocument }` for once-per-revision document-scoped visibility predicates and export `EditorVisibilityPredicate`.

- [`47bfde0`](https://github.com/udecode/plate/commit/47bfde0f9c96ce16be0a8bdd2d152e3a6bac2fb8) by [@zbeyens](https://github.com/zbeyens) – Add detached `renderStaticHtml(document, { plugins, schema? })` overload to `platejs/static` so server and worker callers can render static HTML without constructing an activated editor.

## 54.0.0-beta.13

### Patch Changes

- [`7126f37`](https://github.com/udecode/plate/commit/7126f37b76828cf800acdccad4c95b2fe2af0123) by [@zbeyens](https://github.com/zbeyens) – Add optional `onTrace` lifecycle hook and `EditorAgentTraceEvent` type to `platejs/ai` (`createEditorAgent`, `createSyncServerAgent`, and `useEditorAgent`).

- [`79c2f03`](https://github.com/udecode/plate/commit/79c2f031b16d4ed3bebcee470ab035368fa4382e) by [@zbeyens](https://github.com/zbeyens) – Report invalid HTML DOM attribute names as lossy unsupported-content warnings, enforce `<style>` stylesheet budgets in UTF-8 bytes, preserve schema validation details on DOCX `decode-failed` errors, and remove module-global DOM caching from `WordPastePlugin`

- [`22d2df5`](https://github.com/udecode/plate/commit/22d2df5d29d2f84e5a11e2e13eecd8c62be3b6d0) by [@zbeyens](https://github.com/zbeyens) – Harden DOCX `customXml` review-record verification against forged or orphaned `authored-*` records and causal clock jumps (also refusing `retainSource` when a review part fails verification), bound `<style>` inlining matched declarations and merged style bytes in HTML parsing, clamp `mso-tab-count` to `[0, 32]` and strip CSS comments in Word table style cleanup, and detect Excel `Generator` meta tags in `WordPastePlugin`.

- [`8e65a20`](https://github.com/udecode/plate/commit/8e65a20b24d544f8701570e8733d629de1a41f92) by [@zbeyens](https://github.com/zbeyens) – Add unified 6-action comment lifecycle (`create`, `reply`, `edit`, `delete`, `resolve`, `reopen`), filtered `editor_list_comments`, `EditorReadBlock.openComments`, neutral `meta.tool: 'read_ink'` presence metadata, and confinement/hook fixes in `platejs/ai` and `platejs/ai/react`

- [`c06e164`](https://github.com/udecode/plate/commit/c06e164ccb84d164fb9703a554b46cbc5976b4d2) by [@zbeyens](https://github.com/zbeyens) –

  - Isolate `BaseFindPlugin` in-transaction updates so rolled-back composed transactions never leak draft matches, skip advances, or clear live highlights
  - Advance `BaseFindPlugin` `update.replace()` past locked, void, and struck-suggestion active matches without mutating the document or pushing undo steps
  - Paint `BaseFindPlugin` highlights in `AuthoredPlugin` preview views and invalidate cached searches after schema swaps

- [`6891e1c`](https://github.com/udecode/plate/commit/6891e1cfffb8d03fad8365d884c751b2b070aa3a) by [@zbeyens](https://github.com/zbeyens) – Harden DOCX `reviewPart` admission against non-authored records, DOCX-dropped properties (`locked`), disallowed link schemes, and hidden deletions, and enforce schema admission in `WordPastePlugin` equation materialization.

- [`7d21662`](https://github.com/udecode/plate/commit/7d216628a5d31588f92c1e8ab2304585601f6d4f) by [@zbeyens](https://github.com/zbeyens) –

  - Validate `parseHtml` options before browser DOM or `linkedom` setup and validate `importDocx` options before `AbortSignal` checks so invalid `lossPolicy` and `limits` always throw `TypeError`.
  - Report `schema-repair` and `decode-failed` diagnostics when fitting imported DOCX `word/comments.xml` bodies instead of repairing silently or throwing uncaught schema errors, and clarify the DOCX omitted-image diagnostic message.
  - Skip `DOMParser` in `WordPastePlugin` for non-Office HTML clipboard payloads and classify `platejs/docx/import` and `platejs/docx/export` as headless Node entrypoints.

- [`4f47b9f`](https://github.com/udecode/plate/commit/4f47b9f40c652f0509e02e12af7203d2a9a72bcf) by [@zbeyens](https://github.com/zbeyens) –

  - Round-trip paragraph `lineHeight` and non-list `indent` through DOCX import and export.
  - Decode pasted HTML margin indentation across `px`, `pt`, `em`, `rem`, `in`, `cm`, and `mm` units.
  - Reject direct nested `columnGroup` nodes inside `column` elements in the schema.

- [`31c2691`](https://github.com/udecode/plate/commit/31c2691aa8ec47e41db888c148a627a220b1968d) by [@zbeyens](https://github.com/zbeyens) – Keep `Alt`, `Ctrl`, and `Meta` arrow shortcuts browser-owned on `ResizeHandle` and skip already-prevented file drags and drops in `UploadPlugin`

- [`5374e45`](https://github.com/udecode/plate/commit/5374e4536435113fdfced95ebf1a7f98004cee5f) by [@zbeyens](https://github.com/zbeyens) – Leave `Ctrl+Tab`, `Alt+Tab`, and `Meta+Tab` to the browser instead of moving focus in `TabbablePlugin`

- [`ab56885`](https://github.com/udecode/plate/commit/ab5688567c66b17025717cbbd3f04697808e187b) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `BaseCommentsPlugin` `applyRemote` upserts to promote live orphan and pending composer anchors instead of detaching or Tier-3-teleporting them, and retire matching pending composers on remote commit handoff.

- [`a5d6548`](https://github.com/udecode/plate/commit/a5d6548f6aa92e2d6929cab73af970d3600b32ef) by [@zbeyens](https://github.com/zbeyens) –

  - Export `fitCommentBody(body, { to, from? })` and `FitCommentBodyOptions` from `platejs/comments` to adapt comment values to a target editor schema while projecting foreign void elements from the source editor's plain-text formats.
  - Export `SyncRefusal` and `isSyncRefusal` from `platejs/sync`.
  - Rename `CommentThreadIndex.changeThreads` to `CommentThreadIndex.groupThreads` in `platejs/comments/react`, keyed by every pending authored group ID across split suggestion groups.
  - Fix unresolved comment anchor retries after adjacent block edits or interior block deletions and report `'ambiguous-quote'` for overlapping repeated quotes when `occurrence` is omitted.

  **Migration:** Replace `index.changeThreads` with `index.groupThreads` keyed by `AuthoredChangeGroup.id`:

  ```tsx
  const threadIds = index.groupThreads.get(group.id) ?? [];
  ```

- [`821fb39`](https://github.com/udecode/plate/commit/821fb39133e4e2ce8d7e64e0b955f2297455d54a) by [@zbeyens](https://github.com/zbeyens) –

  - Fix DOCX export comment anchoring on void blocks (`horizontalRule`, `equation`, captionless `image`, and `toc`), mark preservation on markable `{ dropped, text }` inline voids, `CommentReference` style emission, and JPEG dimension parsing with standalone markers
  - Fix DOCX import security and loss-policy gaps: enforce XML/relationship limits and lossy inventory on uppercase `.XML`/`.RELS` part names, block smuggled non-decoded media elements and spoofed hyperlink URLs in `customXml` review parts, report dangling endnote references, reject duplicate review parts, preserve end-of-paragraph to void-block comment anchors, split review-part fallback diagnostics from native revisions, and normalize pre-aborted signals without `.reason`
  - Fix Word paste hidden-text detection (`mso-hide: all` and stylesheet `display: none` on elements with resource-bearing inline CSS without inverting `!important` cascade order), container-block HTML wrapping, newline-delimited RTF image hex parsing, and redundant DOM parsing

- [`3394f6c`](https://github.com/udecode/plate/commit/3394f6c999f581fded5a8c3f31fed4b0e22c6480) by [@zbeyens](https://github.com/zbeyens) –

  - Reject duplicate ZIP entry names (exact and case-insensitive) in `importDocx`, enforce XML depth/node limits and loss inventory across all OPC-linked XML parts regardless of filename case or extension, tighten `customXml` review-part verification across stored, proposed, and accepted views (blocking link, equation, void, and `authored` mark smuggling), strip dropped properties from exported review parts, and report unresolved `<w:hyperlink>` targets as lossy under `lossPolicy: 'reject'`
  - Synthesize Word `w:rPrChange` revisions through the canonical run-property compiler so pending formatting suggestions preserve color, background, font, highlight, code, and keyboard marks, stamp `w14:paraId` on the last paragraph of multi-paragraph comments per `[MS-DOCX]`, parse `mm` dimensions and reject non-positive `margins`/`pageSize` values, attach comments on void blocks, preserve `rowSpan` table review bookmarks and detached review `records`, scale wide-table cell widths to match `w:tblGrid`, resolve `highlight` + `backgroundColor` without conflicting Word fills, and apply `styles.taskChecked` to checked task headings and image captions
  - Fix retained-source preservation limits and case-insensitive part matching, Word table `<w:bidiVisual w:val="0"/>` detection, native `w:pPrChange` image and list restoration, package-wide `maxRevisions`, non-combining `m:acc` math accents, nested OMML revision counting, `renderLatexToOmml` fallback reporting, `numStyleLink` `basedOn` inheritance, code-block indent warnings, named-root table review diagnostics, `toDocxComments` empty-message counts and reply targets, `decodeIrBlocks` block coverage, XML 1.0 unpaired surrogate stripping, and Word clipboard paste prototype-key crashes and RTF hex memory spikes

- [`eb95bab`](https://github.com/udecode/plate/commit/eb95bab715925ac2d861e4be5259c9690bba48c9) by [@zbeyens](https://github.com/zbeyens) –

  - Remove the optional `jszip` peer dependency from `platejs/docx/export` so DOCX export and import both use `@zip.js/zip.js` directly without extra packages
  - Decode embedded raster body images through `BaseImagePlugin` (bounded by `DocxImportLimits.maxImageBytes` and `maxTotalImageBytes`) and round-trip `codeBlock` nodes through Word `HTML Preformatted` styles
  - Report unresolved Word footnote references as lossy diagnostics, reject duplicate root metadata relationships and uninspected ZIP metadata during source retention, classify dropped endnotes as invalidated, and cap Word RTF clipboard images at 5 MiB per image / 20 MiB total

- [`e151054`](https://github.com/udecode/plate/commit/e151054b5f655dd4c7ea14f9c5b7a66ddf92f9b1) by [@zbeyens](https://github.com/zbeyens) – Inline safe `<style>` CSS rules (including in-body style blocks and unconditional `@media screen`/`all` rules) during HTML parsing in both browser and server entrypoints while preserving inline-style precedence, `!important`, resource-bearing CSS filtering (including CRLF hex escapes), and linear-time CSS/URL parsing.

- [`f8d0bdf`](https://github.com/udecode/plate/commit/f8d0bdf2c61ee2fef6943932a76208097147fadd) by [@zbeyens](https://github.com/zbeyens) –

  - Enforce `BaseLockPlugin` block and content-root lock rules during `SyncServer` peer admission while preserving client remote replay, `server.run` turns, `lockWriteExemption` fills, and authorized lock/unlock commits

- [`b9ae8ae`](https://github.com/udecode/plate/commit/b9ae8ae02f322b3b986598ff8bceee1e6ee5ac6b) by [@zbeyens](https://github.com/zbeyens) –

  - Serialize non-paragraph list items admitted by `BaseListPlugin`'s configured `targetPlugins` (such as headings, blockquotes, code blocks, and `<details>`) as Markdown list items (including inside GFM table cells) while checking `BaseListPlugin` property ownership so custom plugins with their own `listType` property are never hijacked on serialize or parse.
  - Preserve list numbering, nesting, headings, and multi-paragraph containers when copying multi-block open selections as `text/markdown` while keeping single-block partial-selection unwrapping.
  - Split custom block elements decoded from inline Markdown nodes out of paragraphs using schema block/inline metadata instead of hardcoding `image`.
  - Elide key-reordered `omitDefault` JSON tag attributes on Markdown serialize, escape attributes and preserve enclosing marks on refused inline tag fallbacks, skip synthetic emoji probes for non-`remark-emoji` custom plugins on serialize, preserve leading spaces after a BOM on plain-text Markdown paste, and halt tail-healing cleanly on unclosed `<https://...` autolinks without poisoning later inline code.

- [`e0815bb`](https://github.com/udecode/plate/commit/e0815bb28df33bc7f470c4404512039e4a5c91e7) by [@zbeyens](https://github.com/zbeyens) –

  - Stop preventing default on `Shift` and `keyup` events in `NodeSelection` keyboard navigation and reuse Plite's Shadow DOM composed-range helper

- [`1a24219`](https://github.com/udecode/plate/commit/1a242195333bec426223b99238010bf8832e1a9a) by [@zbeyens](https://github.com/zbeyens) –

  - Keep incomplete streaming Markdown links inert (`#`) in `incompleteLinks: 'placeholder'` mode (including nested-bracket links and linked badges), hold unclosed streaming images until `)` closes in both `'placeholder'` and `'text'` modes, preserve outer emphasis in `incompleteLinks: 'text'` when labels contain balanced markers, support balanced parentheses inside streaming URLs, suppress partial 1-2 character setext underline heading flashes (including trailing space/tab and blockquotes), and keep incremental GFM table row streaming active across 1-3 leading spaces.
  - Reuse unchanged leading child rows inside growing containers in `EditorStatic` (both plain and decorated) so streaming tables stay O(N) instead of re-rendering every prior row on each tick.

- [`87d20bd`](https://github.com/udecode/plate/commit/87d20bd7ecd3715e49bc10fa3be9f0b4abfabe26) by [@zbeyens](https://github.com/zbeyens) – Change `useAuthoredGroups` in `platejs/authored/react` to accept an optional `AuthoredGroupQuery` (`{ at?, authorId? }`) matching `AuthoredPlugin.read.groups`, and re-export `AuthoredGroupQuery` from `platejs/authored/react`.

  **Migration:** Replace positional `useAuthoredGroups(blockKey)` calls with `useAuthoredGroups({ at: blockKey })`, or call `useAuthoredGroups()` to read all pending groups in document order.

- [`218d65a`](https://github.com/udecode/plate/commit/218d65af87ddff58635958062241bbcacdd6905f) by [@zbeyens](https://github.com/zbeyens) – Clamp extreme and staircase raw `rowSpan`/`colSpan` overflow during table paste, ignore `cut` in read-only and authored-preview table views, preserve IME composition during table arrow and select-all keys, return `false` from `useTableResize` on grid-locked or authored-preview tables, and guard column-handle drag start and click-suppression timers in `useTableControls`.

## 54.0.0-beta.12

### Minor Changes

- [`af255eb`](https://github.com/udecode/plate/commit/af255ebe1904a606f103204d3e268aea8daa0ce4) by [@zbeyens](https://github.com/zbeyens) – Enable remote sync server ink agents, richer `platejs/ai` ink/comment tools, SVG-first WebMCP outputs, and automatic ink restore on suggestion rejection:

  - Add `ink?: boolean` to `SyncServerAgentOptions` (`createSyncServerAgent`), exposing synchronous single-revision `<prefix>_read_ink` (with `svg`, `clusters`, `suggestions`, and `blockRevisions`) and `<prefix>_set_ink_digitized` under `suggest` and `edit` grants.
  - Widen `<prefix>_read_ink` with `author`, `roundId`, and `includePrior` filters, attach `clusters`, `priorMarkIds`, leaf-level `suggestions`, and pure-JS `svg` to `EditorInkPassage`, and return `code: 'denied'` when `BaseInkPlugin` is not installed.
  - Widen `<prefix>_set_ink_digitized` with `roundId`, `changeIds`, and `threadIds` stored in `InkDigitizedMeta`, and automatically restore digitized ink when a mounted ink agent observes all linked `changeIds` rejected and no linked `threadIds` remain.
  - Widen `<prefix>_comment` with `kind?: 'answer' | 'note' | 'question'` (explicit `kind` wins over `question`'s `'answer'` default) and surface `CommentInvalidReason` on invalid comment mutations.
  - Strip raw base64 PNG data URLs from WebMCP `<prefix>_read_ink` tool results in `registerEditorTools`.

### Patch Changes

- [`842897a`](https://github.com/udecode/plate/commit/842897a5da759a00589985c3b65fc95c3656dcd6) by [@zbeyens](https://github.com/zbeyens) –

  - Add `BaseDetailsPlugin.update.toggle()`, return `boolean` atomically from `wrap` and `unwrap` with schema and lock pre-checks, and defer `reveal`, `insert`, and `wrap` view-store opens until transaction end without leaking guards or mutating during `editor.can` dry runs.
  - Forward `callout.variant` through DOCX export and add `DocxCalloutVariantStyle` (`DocxExportStyles['callout']['variants']`) for neutral caller-supplied callout variant shading and left accent borders.

- [`2e533f7`](https://github.com/udecode/plate/commit/2e533f7dbfed76360f15ca2ef9d2f1ec7f735989) by [@zbeyens](https://github.com/zbeyens) –

  - Validate `lossPolicy` and parse `limits` upfront before plugin compilation, browser DOM lookup, projection, or document assertion across HTML and Markdown serializers, parsers, and `parsePlaceholders`
  - Accept `EditorView` instances in `exportDocx` alongside root `Editor` instances
  - Project editor state during `editor.api.markdown.serialize()` so serializer callbacks observe the requested document and authored projection
  - Enforce `maxBytes` on untrimmed input in `editor.api.markdown.parseInline()` and inline `editor.api.markdown.stream()`, and validate both preview and final inline output against the editor schema (`markdown-schema-invalid`)
  - Avoid false `named-root` omission warnings when `exportDocx` reuses an exact retained DOCX source
  - Unwrap malformed navigation URLs and trim link URLs before custom link decoders run during `importDocx`
  - Compare Markdown default property values structurally in property-omission diagnostics

- [`31ff880`](https://github.com/udecode/plate/commit/31ff88051d6af377aabe87bf8cd2d75b853a8e7f) by [@zbeyens](https://github.com/zbeyens) – Remove `platejs/excalidraw` and `platejs/excalidraw/react` in favor of `platejs/board`, and convert legacy v53 `excalidraw` drawings in `migrateV54`

  - Remove the `platejs/excalidraw` and `platejs/excalidraw/react` entrypoints, the `@excalidraw/excalidraw` optional peer dependency, and `PLUGINS.excalidraw` (replaced by `PLUGINS.board`).
  - Convert legacy v53 `excalidraw` elements on a best-effort basis to `board` blocks with an exclusive `shapes` content root inside `migrateV54` whenever the target schema installs `BaseBoardPlugin` and does not declare a custom `excalidraw` element (rotation angles, unsupported element types such as embeds/iframes, and schema-rejected image URLs such as SVG data URLs are dropped).

  **Migration:** Replace `platejs/excalidraw` and `platejs/excalidraw/react` with `platejs/board` and `platejs/board/react`, and run `migrateDocument` with `migrateV54` on stored v53 documents. Apps that keep Excalidraw's file format can define a custom `excalidraw` void element plugin, which `migrateV54` leaves untouched.

- [`fafcb2b`](https://github.com/udecode/plate/commit/fafcb2bccc81a1a1b2cefc1ac66764a0b8d12704) by [@zbeyens](https://github.com/zbeyens) –

  - Remove the optional `jszip` peer dependency from `platejs/docx/import` so import-only apps load without installing `jszip`
  - Validate `lossPolicy` and `limits` objects consistently across HTML, Markdown, and DOCX import and serialization APIs
  - Order failed Markdown stream snapshots with errors before warnings, report canonical schema property keys on invalid aliased Markdown attributes, route DOCX footnote definition diagnostics through `lossPolicy` and `property-dropped` aggregation, and fix Word HTML paste `fontStyle`, shaded-cell span wrapping, and RTF hex decoding

- [`2de5d39`](https://github.com/udecode/plate/commit/2de5d39208a8263398a2055152ee04f29e622a05) by [@zbeyens](https://github.com/zbeyens) –

  - Fix plain-text paste dropping leading and trailing spaces when `MarkdownPlugin` is installed, preserving active marks and inline containment for single-line plain text and keeping edge spaces on Markdown-parsed paragraphs.

- [`2d67216`](https://github.com/udecode/plate/commit/2d67216ad31ea27e8ba73bb3e7632aec3161ee36) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `CreateCommentThreadInput.withHistory`, `resolveCommentChangeTarget`, `ResolvedCommentChangeTarget`, and `BaseCommentsPlugin.api.encodeAnchor` from `platejs/comments`.
  - Replace `BaseCommentsPlugin.api.encodeAnchor(range)` with stateless `encodeCommentAnchor(editor, range)` from `platejs/comments`, returning `null` when destroyed, cross-root, invalid, or empty.
  - Resolve `{ type: 'change' }` targets directly in `api.attachment(id)` with `status` (`'pending' | 'accepted' | 'rejected' | 'contested' | 'deleted' | 'unavailable'`), `activeChangeId`, `groupId`, `ranges`, and `locations` (clearing stored coordinates under authored preview).
  - Enforce `document` and `propose-only` view write and composer confinement on comment mutations, `applyRemote`, and `discardOrphan`.
  - Fix collapsed live anchor preservation with Tier-1/2 remote recovery, Redo local-undo tombstone and anchor persistence, `settledMutationIds` version upgrades, collaboration snapshot block-deletion handling, and `activeStores` presentation cleanup.
  - Eliminate per-thread metadata serialization and cloning in `useCommentThreadIndex`.
  - Fix DOCX comment import empty-root author and date promotion without phantom users and guard `getStoredDocxCommentEditor` on `document` views.

- [`27232f2`](https://github.com/udecode/plate/commit/27232f29632815b58fd26141736e492396acbe2e) by [@felixfeng33](https://github.com/felixfeng33) –

  - Fix typing over a DOM selection spanning multiple table cells throwing `RangeError` in Editing and Suggesting modes, and prevent multi-cell text inserts from clearing read-only cells or clobbering unrelated explicit targets.

- [`a4811c9`](https://github.com/udecode/plate/commit/a4811c95a5e6a1dc1c61bc0c01fa9875185ad069) by [@zbeyens](https://github.com/zbeyens) –

  - Resolve Shadow DOM targets via `event.composedPath()` in `NodeSelection` keydown and pointer-end listeners so arrow navigation and `lostpointercapture` work inside a `ShadowRoot`.
  - Route `NodeSelection` arrow selection updates through `setShownSelectionAsView` so authored preview views lift projected paths to stored targets.

- [`b7b5f91`](https://github.com/udecode/plate/commit/b7b5f91fc01a263057a345dccc5da389dcbc4941) by [@zbeyens](https://github.com/zbeyens) –

  - Fix table `Backspace` after a table with a node-selected empty paragraph and route table `NodeSelection` reads directly through `state.selection.value()`
  - Fix Shadow DOM and nested-editor pointer and right-click containment in `NodeSelection`
  - Remove internal `EditorTargetRuntime` and `TargetFreshnessRequest` re-exports from root barrels

- [`caeaa41`](https://github.com/udecode/plate/commit/caeaa41bd879e3700fdf87e5184e41ddb53c95cb) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `SyncConnectedPeer` from `platejs/sync/server` and `SyncTokenResult` from `platejs/sync`.

- [`9c0cbe6`](https://github.com/udecode/plate/commit/9c0cbe6af3929978d636d2839db0b99ec6272dd6) by [@zbeyens](https://github.com/zbeyens) – Harden `platejs/ai` and `platejs/ai/react` agent tools, pagination, and lifecycle

  - Remove `createAIDraftSession` and its draft-session types from `platejs/ai` and re-export `AIPlugin`'s draft types (`AIDraftActionResult`, `AIDraftCommentMatch`, `AIDraftMode`, `AIDraftSnapshot`, `AIDraftTableCellRecord`, `AIPluginStatus`) from `platejs/ai/react`.
  - Return `nextCursor: string | null` from `editor_list_suggestions` and `editor_list_comments`, return the created message ID as `commentId` in `editor_comment`, and map `block-locked` / `node-write-veto` update refusals to `'locked'` in `editor_suggest_edit` and `editor_set_ink_digitized`.
  - Reject invalid or mismatched `editorId` inputs on unnamed agents before calling `allow` in `registerEditorTools` and `createEditorAgent`.
  - Revive `useEditorAgent` in layout effect on React StrictMode remounts and apply runtime `debounceDelay` changes in `CopilotPlugin`.

- [`46d35cc`](https://github.com/udecode/plate/commit/46d35ccd392d2910f9ecbf0222201a1efdf4a497) by [@felixfeng33](https://github.com/felixfeng33) – Promote AI agents to first-class collaborative authors in `platejs/ai` and `platejs/ai/react`: unify `editor_suggest_edit` into `editor_edit` with decoupled `access: 'suggest' | 'edit'`, enforce an unconditional `'suggest'` ceiling across WebMCP contexts, publish anchor-mapped live agent presence (`presence`, `setPresence`, `subscribePresence`, `useEditorAgentPresence`, `useEditorAgentCaretGeometry`), and wire `createSyncServerAgent` to `server.setPresence` leases.

- [`16c6afc`](https://github.com/udecode/plate/commit/16c6afca8d2f1f16c083aa6a50b9975804206f76) by [@zbeyens](https://github.com/zbeyens) – Re-export `AuthoredGroupQuery` and expose place-scoped `decide({ action, at, authorId? })`, optional `read.groups(query?)`, and `read.changes({ kind })` on `platejs/authored`.

- [`bc54649`](https://github.com/udecode/plate/commit/bc54649cc5f4ea1319e5bbe4725a91de2cf2a23e) by [@zbeyens](https://github.com/zbeyens) – Re-export `SyncRoomEvent`, `SyncBroadcastMatch`, `SYNC_MAX_EVENT_BYTES`, `SyncPresenceMeta`, and `SYNC_MAX_PRESENCE_META_BYTES` from `platejs/sync` and `platejs/sync/server`. Upgrade `createAIDraftSession` to per-block revision anchoring, atomic single-commit `withdraw + propose` replacement, and direct refusal handling.

- [`5a19ae4`](https://github.com/udecode/plate/commit/5a19ae451e66d26fedbbed246830ffd98dbf2448) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `clearSyncCache`, `SyncPersistenceMode`, `SyncPluginOptions.persistence`, and `SyncStatus.saveFailed` from `platejs/sync`, rename `SyncApi.resetOutbox()` to `recover()`, and remove `remoteCursorDecoration` from `platejs/sync/react`
  - Add view-bound `useSyncApi()` and `AnyEditor | null` safety across `platejs/sync/react` hooks, expose `SyncStatus.decide`, re-export `SyncPresenceMeta` and `SYNC_MAX_PRESENCE_META_BYTES` from `platejs/sync/server`, and support synced-room conditional-head `applyDiff()` via `platejs/diff`

- [`675f4a0`](https://github.com/udecode/plate/commit/675f4a0f4619c501cb1d22af7c7453f2796a6e53) by [@zbeyens](https://github.com/zbeyens) –

  - Add `reason: CommentInvalidReason` to `{ status: 'invalid' }` results returned by `BaseCommentsPlugin` mutations, and return `{ status: 'stale' }` for calls against a destroyed editor.
  - Move `resolveCommentChangeTarget`, `CommentChangeTargetStatus`, and `ResolvedCommentChangeTarget` from `platejs/comments/react` to `platejs/comments`.
  - Add `fromDocxComments` to `platejs/docx/import` and `toDocxComments` to `platejs/docx/export` to map Word comments to and from `BaseCommentsPlugin` with exact source reuse, reopened-comment export, and pending suggestion-comment export.

- [`bf86051`](https://github.com/udecode/plate/commit/bf860515c45296c04bfa27be5c5409f5310d403d) by [@zbeyens](https://github.com/zbeyens) –

  - Hydrate unresolved comment anchors via quote verification and re-verify touched live comment anchors on `'collaboration-snapshot'` sync commits in `BaseCommentsPlugin`.

- [`122ae04`](https://github.com/udecode/plate/commit/122ae04bb97815991f50f64eda81af09a297b16e) by [@felixfeng33](https://github.com/felixfeng33) – Re-export three-way `merge()` and `MergeConflict` / `MergeResolution` / `MergeResult` types from `platejs/diff`.

- [`76ae983`](https://github.com/udecode/plate/commit/76ae983bb5aa31a2e8aae363bec24b4cf51bfe50) by [@felixfeng33](https://github.com/felixfeng33) – Re-export `prepareDiff`, `applyDiff`, and `compare({ identity: 'authoritative' })` from `platejs/diff` for checked selective direct application without suggestions.

- [`b2a6d3f`](https://github.com/udecode/plate/commit/b2a6d3f682b60b3f70062f54e5359f27e16882a0) by [@felixfeng33](https://github.com/felixfeng33) – Add `presentation`, `fragment`, and `inertRemoteMedia` props to `EditorStatic` and `EditorPreview` in `platejs/static`, allowing live editors to render static previews and block fragments without schema drift while keeping remote media inert, and reject those reserved keys on `renderStaticHtml` `props`.

- [`2de2c33`](https://github.com/udecode/plate/commit/2de2c33f9e17ce053ef09a74795d801adbb0c67a) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `normalize.removeEmpty` deleting elements that contain inline voids, atoms, objects, or content roots, and skip removal on locked or read-only nodes
  - Delegate `insertBreak` on locked or read-only blocks from `OverridePlugin` so `BaseLockPlugin` can insert an escape paragraph cleanly
  - Fix `AffinityPlugin` trapping arrow-key movement at block boundaries on single-mark `hard`-affinity text and leaking metadata text properties such as `authored` into pending marks
  - Prevent plugin keyboard shortcuts and `editOnly` DOM handlers from running or throwing in `AuthoredPlugin` preview views
  - Pass a root-scoped editor to `BlockPlaceholderPlugin` `query` callbacks inside named content roots

- [`e02d156`](https://github.com/udecode/plate/commit/e02d1564a354f988ca6379878b43bdf5cb4ef9b4) by [@zbeyens](https://github.com/zbeyens) – Export `BrowserHandleRead` from `platejs/testing` for typed read access to the browser handle attached under `BROWSER_HANDLE_KEY`.

- [`a266833`](https://github.com/udecode/plate/commit/a26683346efe7689acc2a8f69c0e221dee04d0e9) by [@zbeyens](https://github.com/zbeyens) –

  - Add `ink-rounds` (`submitRound`, `read.round`, `read.rounds`) with `ownerField: 'author'` on `ink-marks` and `ink-rounds` plus client `read.canRemoveMark` filtering
  - Widen `setDigitized` to store structured `InkDigitizedMeta` (`read.digitized`) and enrich `InkPassage` with spatial `clusters` and `{ author, kind, roundId?, shape }` on `InkPassageMark`
  - Export pure-JS zero-DOM `renderInkPassageSvg` from `platejs/ink`

- [`c00a868`](https://github.com/udecode/plate/commit/c00a868b8c8ba745c6d12c486adb044a0186464c) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve bare URL serialization and incremental Markdown streaming fast paths in minified production bundles.
  - Parse GitHub-style same-line `<details><summary>...</summary>` openers with their body and closing tag cleanly, and report loss instead of silently dropping void/media blocks inside `<summary>`.
  - Round-trip GFM table column alignment (`:---`, `:---:`, `---:`) via `textAlign` when `BaseTextAlignPlugin` is installed, and report `markdown-property-omitted` when the schema cannot store it.
  - Strip leading BOM and align diagnostic source offsets in `editor.api.markdown.parseInline` and inline streams, and preserve leading/trailing spaces on plain-text paste surrounded by blank lines.

- [`d4437a6`](https://github.com/udecode/plate/commit/d4437a6b3a25132cf769acad5821b137ccf8da02) by [@zbeyens](https://github.com/zbeyens) –

  - Simplify `MarkdownStream`: remove `MarkdownStreamDelta`, `revision`, `baseRevision`, `stableCount`, `done`, optional `slice?`, and `stream.snapshot`; narrow `MarkdownStreamSnapshot` to a discriminated union (`ok: true` with frozen `nodes` and warning diagnostics, `ok: false` with error-first diagnostics and no `nodes`); return `MarkdownSliceParseResult` directly from `stream.finish()`.
    - Migration: check `snapshot.ok` before reading `snapshot.nodes`, read `final.slice.content` from `stream.finish()` when `final.ok`, and reconcile live previews from frozen `===` object identity on committed blocks and table rows instead of `snapshot.delta` or `snapshot.revision`.
  - Fix `MarkdownStream` inline-mode BOM/whitespace handling and surface `stream.finish()` parse errors in `createAIDraftSession`.

- [`7a2234c`](https://github.com/udecode/plate/commit/7a2234cd2bf26a709c0644e46c59c39466bb1f17) by [@zbeyens](https://github.com/zbeyens) –

  - Refuse combining legacy `suggestion_*` marks with native node `.authored` marks or `authored-*` document record sets in `migrateV54` instead of silently overwriting native marks.
  - Preserve `fill.*` element IDs when `migrateDocument` validates an already-current envelope with no migration steps or comment anchor/range mappings, restoring strict idempotency for `plate migrate run --check`.

- [`04d0e75`](https://github.com/udecode/plate/commit/04d0e759eed0c44902c6eb77f2bbc6ea1d509528) by [@zbeyens](https://github.com/zbeyens) –

  - Export `Editor` as an interface on `platejs` and `platejs/react` and inline internal return aliases on `toReactPlugin` and `.extend()` so consumer `.d.ts` files emit without `TS2883` errors
  - Preserve base plugin `dependencies` in `toReactPlugin` (replacing same-family entries with React descriptors and appending new dependencies), freeze returned descriptors, and throw when passing adapter options to a configured base plugin
  - Keep `TransferPlugin` required in React `createEditor` (only `HistoryPlugin` and `AffinityPlugin` are optional on React)
  - Remove `applyDeepToNodes`, `ApplyDeepToNodesOptions`, `defaultsDeepToNodes`, `mergeDeepToNodes`, and `PluginName` from `platejs`

- [`1afc3a5`](https://github.com/udecode/plate/commit/1afc3a5dbde21360182c72b00015d5036753ffb6) by [@felixfeng33](https://github.com/felixfeng33) – Pin the current user's own suggestions to palette slot 0 and map other authors to slots 1 through 6 via `suggestionColorOf(authorId, { userId })`

- [`8639d6e`](https://github.com/udecode/plate/commit/8639d6e1c854b1f01ef19f9b78117bb8eebc4245) by [@zbeyens](https://github.com/zbeyens) – Remove duplicate `editor.plugin(UploadPlugin).api.accept(kind)` in favor of `editor.plugin(UploadPlugin).store.get('accept', kind)` (and `usePluginStore(UploadPlugin, 'accept', kind)` in React). Reject pending-deleted drafts in `admit().fill()` and `submit({ slot })`, and fix the `.odt` fallback MIME mapping to `application/vnd.oasis.opendocument.text`.

- [`e7096b5`](https://github.com/udecode/plate/commit/e7096b50b267b805b6dc1aa889a89e4da4ac67b0) by [@zbeyens](https://github.com/zbeyens) – Report lossy diagnostics through `onPasteResult` when HTML, Markdown, or exact table pastes crop onto a smaller multi-cell selection, and trim ragged pasted tables to the selection bounds before padding.

## 54.0.0-beta.11

### Patch Changes

- [`21832ea`](https://github.com/udecode/plate/commit/21832eacf09e1172c8f380ef5cb0fcd841425dde) by [@zbeyens](https://github.com/zbeyens) –

  - Replace `HorizontalRuleRules.markdown({ variant })` with one `HorizontalRuleRules.markdown({ variants })` rule defaulting to `['-', '_', '*']` (`---`, `___ `, `*** `).
  - Land the caret in an editable block after inserting or upserting a horizontal rule with `{ select: true }`, keeping the divider selected when no writable block can follow.
  - Add `initialState.levels` to `BaseHeadingPlugin` (default `[1, 2, 3, 4, 5, 6]`), honored by `canSetLevel`, `insert`, `upsert`, `setLevel`, `toggle`, and `HeadingRules.markdown()`, and fix `toggle` to promote mixed selections before resetting.
  - Allow `BaseBlockquotePlugin` `Shift+Tab` (`untab`) to lift direct non-code-block children such as headings, lift only direct quote children on `Shift+Tab`, empty Enter, and Backspace at block start, run `untab` at lower priority than code blocks, and return `boolean` from `wrap` and `untab` with atomic `wrap` preflight.

  **Migration:** Replace separate `HorizontalRuleRules.markdown({ variant })` entries with one call:

  ```tsx
  HorizontalRulePlugin.configure({
    component: HrElement,
    inputRules: [HorizontalRuleRules.markdown()],
  });
  ```

- [`41d3b85`](https://github.com/udecode/plate/commit/41d3b8597f6cde4193805543c402c43712c0355b) by [@zbeyens](https://github.com/zbeyens) –

  - Allow moving paragraphs inside and between board notes in `SyncPlugin` shared rooms while keeping whole-shape moves blocked.
  - Export `BoardShownStyle` and `BoardShownStyles` from `platejs/board/react`.
  - Remove inline paint from `[data-board-select-box]` and `[data-board-frame-preview]` previews and derive unreadable-image placeholder and transparent-canvas export colors from the host theme.
  - Validate positive finite `height` on `BaseBoardPlugin` (reporting invalid `data-editor-html-board-height` attributes on HTML decode) and 3-tuple finite points on `BaseBoardStrokePlugin`.
  - Fix multi-board `restack`, named-root paste into an empty board, locked-shape `Cut` clipboard preflight, extreme-zoom ellipse outlines, and single-writer `BoardShape` cursor/resize attributes.

  **Migration:**

  - **Schema fingerprint (`validationVersion: 1` on `board.height`):** Validating `board.height` as a positive finite number changes the derived full-board schema fingerprint from `fnv1a64:27af7e408a220c1c` to `fnv1a64:8600a0f12413723e`:
    - Apps with a named schema (`schema: { id, version }`): bump `schema.version`, pass a `migrate` handler to `createSyncServer` (and `schema.migrations` for stored envelopes) that clamps or deletes any non-positive or non-finite `board.height` (or returns valid documents unchanged), and let the server promote existing rooms automatically.
    - Apps storing `{ document, schema }` envelopes on the default derived identity: reopen each document through `createEditor` and save a fresh envelope.
    - Apps storing bare document JSON: ensure every `board` element's `height` is a positive finite number (or omit it for the `480` default).
    - Populated sync rooms on the default derived identity: start a new room seeded with the validated document.

- [`d89a2e2`](https://github.com/udecode/plate/commit/d89a2e206a29e27b27b7cc0190560f9ea9367d75) by [@zbeyens](https://github.com/zbeyens) –

  - Prevent `OverridePlugin` from deleting empty read-only blocks beside selectable block voids on Backspace/Delete
  - Fall through instead of swallowing Enter/Backspace when a `rules` `lift` action produces no change

- [`2f93384`](https://github.com/udecode/plate/commit/2f93384d78d2e22b80627e683e851e5cae22a157) by [@zbeyens](https://github.com/zbeyens) – Harden `useExcalidrawSync` and upgrade the `@excalidraw/excalidraw` peer to `^0.18.1`

  - Require `@excalidraw/excalidraw@^0.18.1` (patching Mermaid XSS `CVE-2025-54881` via `@excalidraw/mermaid-to-excalidraw@2.2.2` / `mermaid@11`) and declare `react-dom` on `platejs/excalidraw/react`.
  - Replace `excalidraw.restore` with `restoreElements` and `restoreAppState` on `useExcalidrawSync`, and add `refresh` to its `api` parameter so the hook owns scroll-offset alignment automatically.
  - Pin body-portaled Excalidraw dialogs to the viewport in `useExcalidrawSync` so Export, Help, and Command Palette modals stay visible on scrolled pages, and flush Excalidraw layout breakpoints on container resize.
  - Skip full `serializeAsJSON` on unchanged pan, zoom, hover, and selection events, and re-project the stored scene if the editor vetoes a canvas write.

  **Migration:** Upgrade `@excalidraw/excalidraw` to `0.18.1` or newer. Callers passing the `@excalidraw/excalidraw` module and `ExcalidrawImperativeAPI` to `useExcalidrawSync` need no call-site change; hand-built mocks must provide `restoreElements`, `restoreAppState`, and `refresh`.

- [`95dacda`](https://github.com/udecode/plate/commit/95dacda9b2244a7a8ec824c28c59be963ba1a5d8) by [@zbeyens](https://github.com/zbeyens) – Make `BaseMentionPlugin` stateless and preserve marks on markable-inline voids across HTML, Markdown, and DOCX

  - Remove unused `TMentionItemBase` and `MentionPluginState` (`initialState.insertSpaceAfterMention`); pass `{ trailingSpace: true }` in `MentionInsertOptions` on `insert()` instead
  - Reject blank `label` values in `BaseMentionPlugin` schema (`validationVersion: 1`, updating compiled schema fingerprints) and omit blank labels on insert and decode
  - Preserve marks on `markable-inline` void elements across HTML serialization, Markdown mention links, and DOCX export (reporting unmapped schema marks under `lossPolicy: 'reject'`)

- [`710ea6d`](https://github.com/udecode/plate/commit/710ea6d463e4b2e6fc28b8409a6b03d468dc921a) by [@zbeyens](https://github.com/zbeyens) –

  - Add pure `readFields(document, options?)` to `platejs/field` for inspecting template and document fields without creating an editor.
  - Return structured refusals instead of throwing when untrusted JSON inputs are passed to `applyFieldValues`, `startFieldValues`, `fieldSubmission`, `readFieldAnswers`, or `readFields`.
  - Export `FieldAccess` from `platejs/field/react` and return `locked` and `waitsForReview` from `useFieldRead(fieldId)`.
  - Refuse mirrored field fills atomically when any same-name sibling or its enclosing block holds a pending authored deletion.
  - Fall back to option `value` in plain-text field formatting when an option `label` is blank or whitespace.

- [`fd660ce`](https://github.com/udecode/plate/commit/fd660cec430540196c3775af5f47001983cdef1b) by [@zbeyens](https://github.com/zbeyens) –

  - Unify handwritten ink with `platejs/ai` and `platejs/ai/react`: add opt-in `ink?: boolean` on `getEditorTools`, `createEditorAgent`, `useEditorAgent`, and `registerEditorTools` exposing `<prefix>_read_ink` and `<prefix>_set_ink_digitized` with visibility, hidden-descendant, lock, preview, draft, revision (`expectedRevisions`), and idempotency replay checks, plus optional `question?: string` metadata on `<prefix>_comment` (exposed on `<prefix>_list_comments` and rejected on `threadId` replies).
  - Simplify `platejs/ink` and `platejs/ink/react`: inline `InkBlockInput` into `InkMarkInput`, remove the uncalled `read.range` and `InkRangeInput` APIs, require live `block: string` on `InkPassage` (omitting non-live blocks and gating `api.images` saved-geometry fast path on matching live copies), split sibling highlight (`data-ink-highlights`, `--ink-highlight-blend`) and stroke (`data-ink-strokes`) SVG layers without an isolating `zIndex` on `[data-ink-layer]`, and add stylus eraser-end dragging (`button === 5` / `buttons & 32`) across active draw tools.

- [`79a1ba7`](https://github.com/udecode/plate/commit/79a1ba7028d32d1bae90e610b0d20653db6d548f) by [@zbeyens](https://github.com/zbeyens) – Remove unreachable `projection`, `policy`, `ComparisonEvidence`, `ComparisonSnapshot.fingerprint`, `ComparisonCorrespondence.id`, and dead lineage diagnostic codes (`expired-lineage`, `identity-hint-rejected`, `incompatible-schema`) from `platejs/diff`, and validate snapshot payloads directly in `AuthoredPlugin.api.proposeComparison`.

  **Migration:** Remove `projection` from `compare(...)` calls (project authored documents first with `projectAuthoredDocument` from `platejs/authored`) and stop reading `comparison.policy`, `snapshot.projection`, `snapshot.fingerprint`, `change.evidence`, `correspondence.evidence`, or `correspondence.id`.

- [`fb1a962`](https://github.com/udecode/plate/commit/fb1a962ed0b2baf9889954e44e6d45b44a7b0978) by [@zbeyens](https://github.com/zbeyens) – Emit `styles.table.header.backgroundColor` in a Word table look style so plain header cells keep their Word shading without leaking `backgroundColor` onto imported Plate cells

- [`0163690`](https://github.com/udecode/plate/commit/016369091a421c5766536f4fd2ab0c580876409c) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve table column widths, positive `marginLeft`, row heights, direct cell/row/table shading, and explicit or hidden (`nil`) cell borders in `importDocx` and `exportDocx`.
  - Decode Word `Table of Contents` content controls and `TOC` fields into `toc` blocks in `importDocx`, and wrap exported `toc` blocks in an `editor:toc` content control for lossless round-trips.
  - Preserve normalized column widths, row heights, positive table indentation, cell shading, and explicit borders when pasting tables from Microsoft Word or Excel via `WordPastePlugin`.
  - Validate `limits` (`maxBytes`, `maxNodes`, `maxDepth`) as positive safe integers throwing `TypeError` across HTML and Markdown parsing and streaming APIs.
  - Preserve the editor value type `V` in `HtmlApi<V>.serialize({ document })`.

- [`8aa43dc`](https://github.com/udecode/plate/commit/8aa43dcb9ea8ed1d36836e5912901413d277a03b) by [@zbeyens](https://github.com/zbeyens) –

  - Maintain locked content-root lookups incrementally across property, structural, and board reshaping commits
  - Read active transaction drafts in `BaseLockPlugin.read`, veto locked ancestors and `childRoots` during structural writes, and insert schema default blocks with structured refusal errors on `insertBreak`
  - Update `useIsLocked` and `useIsOwnLocked` on document replacement and return `false` safely when `LockPlugin` is not installed

- [`77f4cbe`](https://github.com/udecode/plate/commit/77f4cbebd70190fecbaaa1520685ee02a7ebee67) by [@zbeyens](https://github.com/zbeyens) –

  - Guard plugin schema property handle lookups against `Object.prototype` keys such as `constructor`
  - Preserve `schema.content.elements(...)` defaults and `content.default.properties` during Plate model lowering

- [`af08a8e`](https://github.com/udecode/plate/commit/af08a8ec008f9ea86dd439f4d1405040263954d3) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `editor.read.ranges.project` and `ProjectedRangeSegment` re-export

- [`bdb0124`](https://github.com/udecode/plate/commit/bdb0124a111ce5753a7c6f60f733a04090dd72ed) by [@zbeyens](https://github.com/zbeyens) – Remove `valueCodecs`, `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect` re-exports and expose opaque `EditorStateField`, `EditorEffectType`, and `EditorUpdateAnnotation` handles

  **Migration:**

  - Replace `valueCodecs` presets with direct inline `persist: { decode, encode, version }` declarations on `defineStateField` and `defineEffect`.
  - Update explicit generic annotations from `EditorStateField<T, TEncoded, TCollab>` to `EditorStateField<T>`, and from `EditorEffectType<T, TEncoded, THistory>` / `EditorEffect<T, TEncoded, THistory>` to `EditorEffectType<T, THistory>` / `EditorEffect<T, THistory>`.
  - Remove `collab` from `defineEffect` options, remove `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect` type imports, and seed initial field values through `defineStateField({ initial })` or `tx.setField(field, value)` instead of `field.serialize(...)` or `field.effect`.

- [`49d5e7a`](https://github.com/udecode/plate/commit/49d5e7a04bdde3d777d3c55a77818f3d11185877) by [@zbeyens](https://github.com/zbeyens) –

  - Add `platejs/sync/postgres` re-exporting `postgresStorage`, `postgresSyncSchemaSql`, and PostgreSQL adapter types
  - Re-export `SYNC_MAX_ENTRY_META_BYTES`, `SyncDocumentSnapshot`, `SyncGetDocumentOptions`, `SyncJoinRefusal`, `SyncSubmitRefusal`, `SyncReceipt`, and updated server hook/storage types across `platejs/sync` and `platejs/sync/server`
  - Accept `initial?: SyncDocumentSnapshot` on `SyncPlugin` and `SyncReactPlugin` for SSR hydration
  - Add `policyCode`, `grantMeta`, and `expiresAt` support to `createSyncServerAgent` in `platejs/ai`

- [`ee4dfda`](https://github.com/udecode/plate/commit/ee4dfda0b6360520c57684ab0fc42d530cc6a741) by [@zbeyens](https://github.com/zbeyens) – Fix a `BaseIndentPlugin` correction crash on top-level paragraphs when `indentMax: 0` is configured, narrow plugin correction and transform input-rule `tx` types to match their runtime transaction surfaces, and strip nested `txOnly` controls on `state.transaction` portals.

## 54.0.0-beta.10

### Patch Changes

- [`4a3b13e`](https://github.com/udecode/plate/commit/4a3b13ebeca9d92dc78b85041c6e2d4309a4feb8) by [@zbeyens](https://github.com/zbeyens) –

  - Redesign `BaseCalloutPlugin` as a multi-block container (`blockContent`, `min: 1`) with `wrap`, `unwrap`, `toggle`, and `upsert` transforms, direct-child Enter/Backspace container rules, neutral optional `variant`/`icon`/`backgroundColor` properties (removing the hardcoded `'💡'` schema default and making DOCX callout `icon` optional), prioritized GitHub Flavored Markdown Alerts (`> [!NOTE]` .. `> [!CAUTION]`) with `<callout>` MDX fallback, and v53-to-v54 flat callout migration (apps persisting named v54 documents with flat callouts should bump their schema version and wrap flat callout children into a paragraph).
  - Add `BaseDetailsPlugin.api.reveal(target)` to open closed ancestor Details in the calling view for a `Location` or `NodeKey`, following named-root owners and working in read-only views.
  - Keep display math (`$$`) containing disallowed HTML-like tags lossless across Markdown round-trips while remaining safe for plain CommonMark readers.

- [`1d84696`](https://github.com/udecode/plate/commit/1d84696e74caf9992f918f49d90e2b85b02b1bed) by [@zbeyens](https://github.com/zbeyens) –

  - Add a detached `exportDocx(document, { plugins, projection, ... })` overload for server and worker DOCX export without creating an editor, and type `DocxEncodeContext['readPlugin']` as nullable with `key(node?)` support
  - Add `plainText` format mappings for `BaseMediaEmbedPlugin`, `BaseDatePlugin`, `BaseFootnotePlugin`, and `BaseFootnoteDefinitionPlugin`

- [`e0c75b6`](https://github.com/udecode/plate/commit/e0c75b652e2bbed6a2f9fa55fb25bcf43631ca4a) by [@zbeyens](https://github.com/zbeyens) –

  - Place the caret after the inserted inline equation when completing `$...$` via `MathRules.markdown({ variant: '$' })` so typing continues in the surrounding paragraph
  - Contribute `inputRuleVeto` from `BaseEquationPlugin` and `BaseInlineEquationPlugin` so input rules do not fire inside equation voids

- [`63d41c6`](https://github.com/udecode/plate/commit/63d41c633232106f497fd7238d31706e2540cb97) by [@zbeyens](https://github.com/zbeyens) – Close an active combobox when focus moves to another editor inside a ShadowRoot.

- [`7feb3d3`](https://github.com/udecode/plate/commit/7feb3d3c7786ae3348dea9d9fa0b1ce95af338b0) by [@zbeyens](https://github.com/zbeyens) – Emit the HTML5 `datetime` attribute on canonical `BaseDatePlugin` `<time>` elements, decode pasted Google Docs date smart chips (`span[data-rich-links]`), and validate canonical calendar days in UTC during Markdown and HTML serialization so output does not vary by host timezone.

- [`e307b85`](https://github.com/udecode/plate/commit/e307b85e055c5a8e267553951be5c630c9ce5d36) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `exportDocx` live `review` TOC bookmark recovery, `codeBlock` inside blockquote styling, continuous list numbering after a `startOverride`, per-root list diagnostics, and story-level `quote-structure` diagnostics inside table cells and footnote definitions.

- [`91be3d4`](https://github.com/udecode/plate/commit/91be3d4d8c3f5defee24353a5e88f9df3c5cf378) by [@zbeyens](https://github.com/zbeyens) –

  - Remove unused `KeyboardHandler` export from `platejs/react`, export `NodeChangeContext` and `TextChangeContext`, narrow `DOMHandler` default event type to `React.SyntheticEvent` and `domBeforeInput` to `InputEvent`
  - Skip node and text change walks when no `on.nodeChange`, `on.textChange`, `onNodeChange`, or `onTextChange` listener is registered
  - Scope `AffinityPlugin` boundary reads and selection updates to named content roots

- [`4b1bfd7`](https://github.com/udecode/plate/commit/4b1bfd7d8ebd5dff1d32caadcf2b41de2dc659db) by [@zbeyens](https://github.com/zbeyens) – Fix inline-void projection, stale same-transaction fixes, write-permission checks, and async teardown in `platejs/lint`, and add session `dismiss`, `range`, flattened overlap paint, labeled `LintFix`, and array `at()`.

  **Migration:**

  - Read `lint.api.at()` as `readonly LintFinding[]` instead of `LintFinding | null`.
  - Read `fix.text` (and optional `fix.label`) from each `LintFix` entry in `finding.fixes`.
  - Replace `[data-lint-id]` queries with `lint.api.range(finding.id)`.

- [`4105671`](https://github.com/udecode/plate/commit/4105671b08400e4d9b1016300cea84ec521bd7f9) by [@zbeyens](https://github.com/zbeyens) – Unify `platejs/media` embed URL parsing into `parseMediaEmbedUrl` (preserving Vimeo `?h=` hashes and path-ID YouTube precedence), add `ImageRules.autoImage({ variant: 'paste' })`, remove 18 dead/internal exports and `disableEmbedInsert`, widen `AlignedMediaInsertInput['textAlign']` for logical RTL alignment, and derive default `BaseFilePlugin` filenames from URL pathnames.

- [`c591cd0`](https://github.com/udecode/plate/commit/c591cd0613a1f001ec0b934b4556ea5f779a551a) by [@zbeyens](https://github.com/zbeyens) –

  - Preflight `BaseMediaPlugin.api.insertUrl` with `editor.can` before opening the URL prompt, and update `ParagraphPlugin`'s toggle shortcut to `mod+alt+digit0`.
  - Rename `StructuralRuleContext.read` (`StructuralRuleRead`) to `StructuralRuleContext.state` (`StructuralRuleState`) so structural rules keep access to their plugin's own root-scoped `read` methods.
  - Limit void `on.keyDown` cancellation to `event.preventDefault()`, ignore pre-cancelled events, preserve `return false` across `onKeyDown` props, and keep `event.stopPropagation()` stopping later handlers on non-keydown events such as `onPaste`.
  - Scope `BaseLockPlugin` authorization nonces to the active update so refused lock or unlock updates do not leak nonces, and notify `editor.can` subscribers when `BaseFieldPlugin` changes `fillRole`.

- [`3dd2aca`](https://github.com/udecode/plate/commit/3dd2aca24c8ed6b341f9ac265f906e0999c957e4) by [@zbeyens](https://github.com/zbeyens) – Write marquee box styles after committing selection updates during block selection drags.

- [`7006e5f`](https://github.com/udecode/plate/commit/7006e5fa0f48043801adc60d44591aec13417f9a) by [@zbeyens](https://github.com/zbeyens) –

  - Remove unused `inject` options (`excludePlugins`, `excludeBelowPlugins`, `maxLevel`), `inject.nodeProps` hooks (`classNames`, `transformClassName`, `transformStyle`), `getPluginNodeClass`, and duplicate node prop type aliases (`LeafStaticProps`, `NodeStaticProps`, `TextStaticProps`, `EditorNodeProps`, `EditorHTMLProps`); simplify `getInjectMatch(editor, plugin)` to return `(node) => boolean`
  - Require explicit `inject.nodeProps.styleKey` instead of defaulting to `nodeKey`, preventing invalid inline styles on non-CSS node properties while keeping `lineHeight` styles intact
  - Fix live and static rendering parity across `editOnly.render` element fallbacks (preserving children, declared `contentRoots`, and non-`editOnly` wrappers), `leafAttributes` and `textAttributes` (merging `className`/`style`, passing plugin context and `attributes`, activating numeric `0` marks, and gating on `readOnly`), `useViewElementAttributes` (`editOnly` gating and reserved editor host attribute rejection), and static void-tag `<EditorElement>` rendering

- [`c006703`](https://github.com/udecode/plate/commit/c006703caf41807bc7e3e95bb3846430aa3b9c3b) by [@zbeyens](https://github.com/zbeyens) – Remove the `platejs/tabbable` subpath and drop the `unist-util-visit` runtime dependency.

  **Migration:** Import `TabbableEntry` and `TabbablePluginState` from `platejs/tabbable/react`:

  ```ts
  import type {
    TabbableEntry,
    TabbablePluginState,
  } from 'platejs/tabbable/react';
  ```

- [`1878a75`](https://github.com/udecode/plate/commit/1878a75ac11e21cf214eba95c3e407ae259153c4) by [@zbeyens](https://github.com/zbeyens) – Allow `Resizable`'s `onResizeEnd` callback to return `false` to discard the local preview width when a resize write is vetoed (for example by `BaseLockPlugin`).

- [`3a58168`](https://github.com/udecode/plate/commit/3a58168863ad22e242faa305d4f8329828baf84f) by [@zbeyens](https://github.com/zbeyens) –

  - Remove unused `LineHeightDefinition` and `TextAlignDefinition` type exports
  - Composite translucent CSS colors (`rgba()`, `hsla()`, `#RGBA`, `#RRGGBBAA`) over white and convert HSL hue angle units (`turn`, `rad`, `grad`) in DOCX export
  - Set `data-editor-format-painter="once" | "sticky"` on mounted editable hosts while `FormatPainterPlugin` is armed and editable

- [`0a9ee2d`](https://github.com/udecode/plate/commit/0a9ee2d18f087f37fd5d642071ebc683c863f7bb) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `clearSyncCache`, `DocumentChangeJson`, `SyncAccess`, `SyncStoppedReason`, `SyncConnectRequest`, `SyncPeerMatch`, and `SyncServer` across `platejs/sync*`
  - Skip persistent `editor-sync-cache-v1` caching for editors using the unconfigured `'local'` default user ID
  - Update `platejs/sync/cloudflare` to expose typed `SyncRoomHost<TServer>.server`, `alarm()`, and `SyncRoomOptions`

- [`abfc9a4`](https://github.com/udecode/plate/commit/abfc9a41572dc4dd5e46ed7014c1c51df12e9dbe) by [@zbeyens](https://github.com/zbeyens) –

  - Run `TabbablePlugin` as an exact-view fallback after plugin shortcuts, open comboboxes, nested editors, and void controls, with Shadow DOM and iframe support.

- [`951e6b1`](https://github.com/udecode/plate/commit/951e6b1bffba2ddee0d72d2fcd9e4e8b6af6d367) by [@zbeyens](https://github.com/zbeyens) – Skip default empty source paragraphs and keep the named root when merging table cells, insert body cells before the first body row below a header row, and preserve cell `NodeKey` identity when removing a `rowSpan` anchor row.

- [`7a7d861`](https://github.com/udecode/plate/commit/7a7d861bb697371de31754085feb455663c0b290) by [@zbeyens](https://github.com/zbeyens) – Skip struck-deleted headings, struck-deleted heading text, inline void text, and whitespace-only headings in `readTocHeadings` and `BaseTocPlugin` `read.headings()`.

## 54.0.0-beta.9

### Minor Changes

- [`6d42192`](https://github.com/udecode/plate/commit/6d42192fbac7ed9e1cf06ede2782888cb05484c4) by [@zbeyens](https://github.com/zbeyens) – Add `BaseLockPlugin.read.containsLocked` covering self, ancestors, descendants, and owned content roots, cache per-table span indices for O(1) row-drag hover vetoes, and migrate `UploadPlugin` to `editor.api.dom.drag.resolveTarget`.

### Patch Changes

- [`4d4154c`](https://github.com/udecode/plate/commit/4d4154ce856834c94fba1788c66f634bde5286e8) by [@zbeyens](https://github.com/zbeyens) – Replace `<PagedEditorContent />`, Pretext pagination exports (`measurePages`, `createPretextPageLayoutEngine`, `createEstimatedPageLayoutEngine`, `usePageLayoutFragments`), and the `@chenglou/pretext` peer dependency with `PaginationPlugin`, `PaginationContent`, `usePageLayout(editableRef?)`, and `useTableRowPageBreak(element)` for zero-remount Pageless and Paged editing on standard `<EditorContent />`.

- [`ef4c7e5`](https://github.com/udecode/plate/commit/ef4c7e58008c8b0c792aa01d88f8be87ccabeca8) by [@zbeyens](https://github.com/zbeyens) – Collapse `RenderTextProps` back to a single host type by removing `RenderTextHostProps`, `RenderTextPieceProps`, and `piece` from `platejs/react`, and drop obsolete `data-editor-inset` and `data-editor-text-piece` projection markers.

- [`5c8641d`](https://github.com/udecode/plate/commit/5c8641d90a90b220d14d3efc63651ec93a515b10) by [@zbeyens](https://github.com/zbeyens) – Set a fallback `aria-label="Autocomplete"` on the editor root while an autocomplete occurrence is active and the editor has no `aria-label` or `aria-labelledby`, restoring the root when the popup closes

- [`d85b122`](https://github.com/udecode/plate/commit/d85b12274ebc185bc86bc50841e4b8de4069d16a) by [@zbeyens](https://github.com/zbeyens) – Move combobox trigger policy (`trigger`, `triggerPreviousCharPattern`, `triggerQuery`, `maxQueryLength`, `queryPattern`, `label`) and `syncPopup` onto `useCombobox` in `platejs/combobox/react`, export `ComboboxCompletion` and `ComboboxPopupState`, and remove the headless `platejs/combobox` entrypoint (`ComboboxState`, `ComboboxEditor`, `filterWords`, `FilterWordsOptions`, `FootnotePluginState`).

- [`ebf1ecb`](https://github.com/udecode/plate/commit/ebf1ecb562f7740f24e6fa97df3f04479a048208) by [@zbeyens](https://github.com/zbeyens) –

  - Add optional `continuation` callback (`({ ...context, block, properties })`) on `HtmlElementPropertyCreateRule` (`createsElement: true`) to merge schema-admitted properties onto non-nested trailing blocks inside multi-block HTML items
  - Preserve GitHub code wrappers, custom element and mark wrappers, standalone `<br>` blank lines, embedded images inside `<p>` and `<span>`, and `white-space: pre` spacing when parsing or pasting multi-block HTML lists, and keep display equations as block elements in continuation blocks of list items
  - Report `html-unsupported-content` (`action: 'replaced'` or `'unwrapped'`, `kind: 'element'`, `impact: 'lossy'`) when a `createsElement` HTML mapping replaces or unwraps an unsupported leading block, matching Markdown list loss reporting; parse board clipboard HTML with `lossPolicy: 'allow'`
  - Reuse compiled plain-text mappings across repeated `serializePlainText(editor)` calls and align `projection` JSDoc with runtime behavior
  - Narrow `DocxExportResult` to warnings-only on success and an error-first tuple on failure, export `DocxErrorDiagnostic` and `DocxWarningDiagnostic` from `platejs/docx/export`, add `impact` to `lossy-content` and `resource-omitted` DOCX diagnostics, and classify unwrapped script-capable links and alt- or caption-preserving script-URL images as `impact: 'lossless'` on DOCX export

  **Migration:**

  - Strict `editor.api.html.parse(...)` and `importDocx(...)` callers (`lossPolicy: 'reject'`, the default) that parse HTML or Word lists containing unsupported leading headings, code blocks, blockquotes, or un-listable blocks now receive `ok: false` with `html-unsupported-content`; pass `{ lossPolicy: 'allow' }` when lossy fallback is desired.
  - `DocxExportResult` now narrows `ok: true` to `readonly DocxWarningDiagnostic[]` and `ok: false` to `readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]]`, and `lossy-content` and `resource-omitted` DOCX diagnostics now require `impact`.

- [`2647b18`](https://github.com/udecode/plate/commit/2647b18b388e93da39b4f994b7e48ec2fd4962cb) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `skipInitialization`, `shouldNormalizeEditor`, `useCreateEditor({ enabled })`, and unused `PLUGINS.navigationFeedback`. Omit `initialValue` for default or `min: 0` empty-root initialization, call `editor.update.value.repair()` after creation when repair is needed, and conditionally mount the component that calls `useCreateEditor`.
  - Unify `CreateEditorOptions` defaults and maker overloads across `platejs` and `platejs/react`, fixing headless `initialValue` callback typing and `lifecycleErrorSink` typing. Conditional plugin tuples (such as `flag ? [Plugin] : []` or `[flag ? A : B]`) and statically disabled plugins (`Plugin.configure({ enabled: false })`) no longer expose absent plugin entries on typed `editor.api`, `editor.read`, or `editor.update`.

- [`f8484dc`](https://github.com/udecode/plate/commit/f8484dc9cf18a6659ddcaf1bc8ef38efeec25159) by [@zbeyens](https://github.com/zbeyens) –

  - Collapse `BaseLinkPlugin` updates to `upsert` and `unwrap`, removing `insert`, `wrap`, `upsertText`, and `exitEnd`, plus `rangeBeforeOptions`, `defaultLinkAttributes.href`, and unused link option/definition type aliases (`LinkAttributes`, `BaseLinkPluginState`, `CreateLinkNodeOptions`, `UnwrapLinkOptions`, `WrapLinkOptions`, `UpsertLinkOptions`, `BaseLinkDefinition`, `LinkDefinition`)
  - Preserve existing link nodes when expanded-selection link wraps are refused by schema rules, preserve `target` on `link.upsert` unless explicitly passed, and preserve live selection when `at` is passed
  - Strip leading wrappers and trailing sentence punctuation in typed autolinks, recognize `www.` domains in `defaultParseUrl`, and fix balanced parentheses, UTF-16 emoji offsets, formatted labels, and inline-void safety in `LinkRules.markdown`
  - Fix multi-block URL paste when `keepSelectedTextOnPaste` is `false` and align Markdown bare-URL detection across link and table serialization

  **Migration:** Replace `editor.update.link.insert(...)`, `editor.update.link.wrap(...)`, and `editor.update.link.upsertText(...)` with `editor.update.link.upsert(...)` (pass `at` directly instead of `insertNodesOptions.at`, and pass `target: null` or `target: undefined` to unset `target`). Remove `rangeBeforeOptions` from `LinkPlugin.configure({ initialState })`, and use inferred types or `LinkElement` instead of the removed type aliases.

- [`e7c50c9`](https://github.com/udecode/plate/commit/e7c50c9f3b8585f0ffe5dc0568434ee17a9609c3) by [@zbeyens](https://github.com/zbeyens) – Export `linkUrlValidation` for stored navigation URL schema properties and strip floor-refused optional `url` values during v53-to-v54 migrations.

- [`3bc1dd7`](https://github.com/udecode/plate/commit/3bc1dd7d101fe61723d43b35d6ada609be56c7c6) by [@zbeyens](https://github.com/zbeyens) –

  - Remove the legacy `scope` string option from `useElementSelector` and throw when called outside a matching `ElementProvider` (pass a plugin descriptor as the first argument to scope to an ancestor element).
  - Add explicit `editor`, field-key, and `{ equalityFn }` support to `useViewStore`, matching `usePluginStore`, and stop explicit-editor `usePluginStore` and `useViewStore` calls from subscribing to editor context changes.
  - Remove `zustand` from `platejs` runtime dependencies.

- [`382339f`](https://github.com/udecode/plate/commit/382339fb20a33370b30bccd906c0754eb84a4d6e) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `usePlateModelRevision` to subscribe only to `$configuration` publication commits instead of every editor commit, preventing unnecessary re-renders during typing, selection, focus, and blur.
  - Fix `useRootEditor` to resolve under `EditorController` and `EditorProvider` while preserving editing-area lock isolation inside `EditorContent`.
  - Fix `EditorProvider` `useEditorContainerRef` and `useEditableRef` to read live mounted refs, stabilize `EditorContainer` container ref attachment across active view switches, and fix `EditorContentView` nested lock detection and `scrollSelectionIntoView` handler freshness.

- [`518dcba`](https://github.com/udecode/plate/commit/518dcba15f19380d401b074517a9aac3e5f9e16e) by [@zbeyens](https://github.com/zbeyens) – Unify list and block indentation under `BaseIndentPlugin.update.increase`/`decrease` with flat `IndentChangeOptions` (`at`, `match`, `mode`) and boolean return values, and remove `BaseListPlugin.update.outdent` and `OutdentListOptions`. Add `BaseListPlugin.update.set` for idempotent list kind, style (`null` resets), and task `checked` updates, narrow `toggle` to `{ type, at? }`, and return `boolean` from `clear`. Convert `ListType` and `ListStyle` to type-only unions, rename `BaseListDefinition` to `ListDefinition`, export `ListLevel`/`ListLevels`, and remove `isOrderedList` and `BULLETED_LIST_STYLES`. Add `Mod+Enter` task toggling and create unchecked tasks on `Enter` at the end of a checked task.

- [`86110b8`](https://github.com/udecode/plate/commit/86110b8d3405262f7b831e42b3c824599cfeb5d2) by [@zbeyens](https://github.com/zbeyens) – Replace `AIChatPlugin`, `useAIChat`, `AIChatRequestContext`, and `findQuotedSpan` with a zero-AI-SDK `platejs/ai` core (`getEditorTools`, `createEditorAgent`, `registerEditorTools`, `createAIDraftSession`, `AIPlugin`, `useEditorAgent`, `useWebMCP`) and remove `ai`, `@ai-sdk/react`, and `fastest-levenshtein` peer dependencies from `platejs`.

  - Add framework-agnostic document tools (`editor_read`, `editor_find`, `editor_suggest_edit`, `editor_list_suggestions`, `editor_withdraw_suggestion`, opt-in `editor_list_comments` and `editor_comment`, and opt-in `editor_debug_inspect`) backed by `writePolicy: 'propose-only'`, required recursive visibility filtering, default-deny remote media guards, and revision checks.
  - Add `registerEditorTools` and `useWebMCP` to expose multiplexed WebMCP tools per `(modelContext, prefix)` with `allow` gating, origin-grant matching, and abort teardown.
  - Add `createAIDraftSession` and `AIPlugin` (`PLUGINS.ai`) for detached streaming generation, provisional selection rewrites that land one minimal-diff suggestion on finish or stop, `<Locked>` placeholder rewrites via `editor.api.markdown.parsePlaceholders`, pinned table-cell rewrites, and cross-block comment range matching without `fastest-levenshtein`.
  - Require `filter` on `serializeAIEditContext` and `serializeAISelectionMarkdown`, and pass `projection: 'proposed'` conditionally when `AuthoredPlugin` is installed.
  - Retarget `CopilotPlugin` suppression to `AIPlugin` store state (`status === 'streaming'`, `status === 'reviewing'`, or `open`).

  **Migration:** Replace `AIChatPlugin` and `useAIChat` with `AIPlugin`, `createEditorAgent`, and your own AI SDK `useChat` transport, remove `ai` / `@ai-sdk/react` / `fastest-levenshtein` peer expectations on `platejs`, and pass `filter` to `serializeAIEditContext` and `serializeAISelectionMarkdown`:

  ```tsx
  import { AIPlugin, useEditorAgent, useWebMCP } from 'platejs/ai/react';

  const plugins = [AIPlugin];
  ```

- [`8ae1716`](https://github.com/udecode/plate/commit/8ae171652e3b9ec1010433cebf88b2fd8316bdc5) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `ElementStatePlugin`, `ElementStateApi`, `ElementStateDefinition`, `PLUGINS.elementState`, `AffinityPluginUpdate`, `AffinityEdgeNodes`, `editor.update.affinity.setSelection`, `DomPluginState['clipboardFormatKey']`, `DebugPluginState['isProduction']`, stale v1 `DebugErrorType` tags, `AnyObject`, `createHotkey`, and six unused root helper/type exports (`isPluginNodeClass`, `isPluginElementClass`, `WithRequiredName`, `PluginOwnUpdate`, `InferPluginReadGroups`, `InferPluginUpdateGroups`)
  - Move `isNominalPluginDescriptor` from `platejs` and `platejs/react` to `platejs/compiler`
  - Remove `process.env.NODE_ENV` checks from `DebugPlugin`, defaulting `logLevel` to `'error'` (dropping `api.debug.warn`, `info`, and `log` calls in development unless `logLevel` is raised) and `throwErrors` to `true` across all runtimes
  - Refuse disabling required core plugins (`debug`, `html`, `override`, `inputRules`) at `createEditor` time, and subtract statically disabled optional core plugins (`HistoryPlugin`, `AffinityPlugin`, `TransferPlugin`, `DOMPlugin`) from concrete editor types respecting last-wins plugin tuple order; erased `(editor: Editor)` helpers expecting `history` now reject history-disabled concrete editors, while `renderStaticHtml` accepts any `EditorReference`
  - Project default element updates method-by-method under application schema policies (`remove` and `set` stay available across policies, `insert` and `upsert` stay available under `root`-only schemas, and `toggle` stays omitted)
  - Tighten widened `tx.plugin(string)` to return `unknown`, restore `boolean` return types on `editor.update.nodes.unwrap` and `wrap`, specialize React plugin portal APIs, and narrow `.configure({ enabled: true })`
  - Reject unknown fields and array inputs with a `TypeError` in `definePlugin`, `.extend()`, `.configure()`, and `toReactPlugin()`, and refresh derived toggle eligibility across live Plite schema swaps

- [`273b78e`](https://github.com/udecode/plate/commit/273b78e81c72c0e11cf420e6dc833c65a96bab31) by [@zbeyens](https://github.com/zbeyens) – Replace `platejs/suggestion` and `platejs/suggestion/react` with `platejs/authored` (`AuthoredPlugin`, `suggestionColorOf`, `AUTHORED_COLOR_COUNT`) and `platejs/authored/react` (`AuthoredReactPlugin`, `useAuthoredGroups`, `useActiveAuthored`), remove `PLUGINS.suggestion` and `useSuggestionChanges`, add `useCommentThreadIndex` to `platejs/comments/react`, remove `users` and `CommentUser` from `BaseCommentsPlugin`, replace `subscribePending`, `subscribeVisibleThreadIds`, and `subscribeDraftThreadIds` with `subscribeSnapshot`, and scope comment `activeIds` per presentation via `api.activeIds()`, `api.setActive()`, and `api.subscribeActive()`.

  **Migration:** Import `AuthoredPlugin` from `platejs/authored` and `AuthoredReactPlugin`, `useAuthoredGroups`, and `useActiveAuthored` from `platejs/authored/react`. Move comment author profiles into a React context (such as copied `UserDirectoryProvider`), replace `subscribePending`/`subscribeVisibleThreadIds`/`subscribeDraftThreadIds` with `api.subscribeSnapshot`, and replace `store.get('activeIds')` with `api.activeIds()` and `api.subscribeActive()` (call `api.setActive()` on the mounted editor view rather than an unmounted model editor handle).

- [`8c3001b`](https://github.com/udecode/plate/commit/8c3001be87cf7be433f0c3a29e0e87de1c11ecdd) by [@zbeyens](https://github.com/zbeyens) – Expose `data-editor-authored-url-before`, `data-editor-authored-url-after`, and `title` attributes on authored link URL edits.

- [`e016be1`](https://github.com/udecode/plate/commit/e016be1f47a5eaf31b7ce817fc69c0d6f5dd1802) by [@zbeyens](https://github.com/zbeyens) –

  - Remove unused `BoardDefinition` type export from `platejs/board`; use `typeof BaseBoardPlugin` or `DefinitionOf<typeof BaseBoardPlugin>`.
  - Make `BoardShape` resize handles (`[data-board-handle]`) render neutral geometry with no inline fill or border, and hide them when the board view or shape is read-only or locked. **Migration:** Custom `BoardShape` consumers should style `[data-board-handle]` in CSS (for example `[&_[data-board-handle]]:border [&_[data-board-handle]]:border-ring [&_[data-board-handle]]:bg-background`).
  - Respect `BaseLockPlugin` locks across board views, handles, drag/resize/eraser/edit gestures, style targets, and frame moves holding locked shapes while keeping locked shapes selectable, copyable, and Alt-drag-copyable.
  - Fix `schema.override` for `boardFrame` and `boardArrow` (including swapped element type names) and export custom `defineBoardShape` text on `text/markdown` clipboard copy without conflicting with explicit shape Markdown encoders.

- [`b95a34e`](https://github.com/udecode/plate/commit/b95a34e409e41f5b9e28f0fa6e2f9220a3af57f7) by [@zbeyens](https://github.com/zbeyens) – Fix board keyboard shortcuts and clipboard inside open shadow roots, under Caps Lock and non-Latin keyboard layouts, on `Mod+A` from a focused board with no shapes selected, and on extreme coordinates in copy placement and `fit`

- [`049c432`](https://github.com/udecode/plate/commit/049c4329a56e3713b8ce5f64119890cb53a75960) by [@zbeyens](https://github.com/zbeyens) – Disallow formatting marks inside `codeBlock` elements via `contentMarks: false` while keeping review metadata (`authored`) allowed, extend `CodeBlockRules.markdown` with `on: 'space'` and language-capturing `'space'`/`'break'` fences plus `normalizeLanguage`, align cross-block HTML/slice paste on the landing start block, check `lowlight.registered(language)` on highlight errors, strip disallowed formatting marks from single-text code blocks in `migratePlateV54CodeBlocks`, and remove `BaseCodeBlockPlugin`'s `read.entry`, `read.indentDepth`, `read.isEmpty`, and `update.resetBlock`.

  **Migration:**

  - Replace `editor.plugin(CodeBlockPlugin).read.entry()` with `editor.read.nodes.above({ type: CodeBlockPlugin })`.
  - Replace `read.isEmpty()` with `!NodeApi.string(block)` on the containing code block.
  - Replace `update.resetBlock()` with `if (editor.read.nodes.block({ type: CodeBlockPlugin })) editor.plugin(CodeBlockPlugin).update.toggle()`.
  - Apps that persisted unreleased `v54` beta envelopes or Yjs rooms with the pre-cut code-block schema fingerprint must strip formatting marks from `codeBlock` leaves or migrate from the prior beta fingerprint before reopening.

- [`11b3a12`](https://github.com/udecode/plate/commit/11b3a12459d4541c352eff58300af4324f581f69) by [@felixfeng33](https://github.com/felixfeng33) – Allow code block text edits, indentation, language changes, and structural conversions to record as proposals in Suggesting mode. `BaseCodeBlockPlugin` now uses `schema.content.text({ default: 'text', min: 1 })` without `max: 1` and removes its `authoredVeto`, while plain code blocks still canonicalize to a single text leaf and `BaseCodeHighlightPlugin` splits syntax decorations across multi-leaf code blocks.

- [`69a42cb`](https://github.com/udecode/plate/commit/69a42cb8b6f113e5693654204d0b4d4f9473c16e) by [@zbeyens](https://github.com/zbeyens) –

  - Remove the `ExternalTextDispatchResult` re-export from `platejs/react` and remove duplicate local rollback from `createCodeMirrorAdapter`.
  - Preserve decorations across canonical CodeMirror resets and accept typing after unlocking a read-only code block whose composition ended without `compositionend`.
  - Add `slots.externalText` support to `EditorStatic` (`RenderElementSlots` and `PlateStatic`) so components using `slots.externalText` render cleanly in static output.
  - Implement `ExternalTextView.scrollIntoView` on `createCodeMirrorAdapter` so `FindBar` and `api.dom.scrollIntoView` reveal matches inside scrollable and tall CodeMirror blocks below sticky headers.
  - Fix `EditorView.lineWrapping` vertical boundary navigation and pure-DOM wrapped visual-row column entry (with wrap-point `assoc`) in `createCodeMirrorAdapter`.
  - Cache CSSOM decoration `style` serialization by object identity in a `WeakMap` and center wrapped or tall range targets inside `.cm-scroller`'s visible box during `scrollIntoView`.

- [`c847832`](https://github.com/udecode/plate/commit/c847832fac11ed9725e683eb162ddcb8bc9d5fa6) by [@zbeyens](https://github.com/zbeyens) – Rename `platejs/layout` and `platejs/layout/react` to `platejs/column` and `platejs/column/react`, replace string percentage `column.width` with positive finite numeric flex weights (default `1`, omitted at default), add `resizeColumns`, `unwrap`, `removeColumn`, `insertColumn`, empty-column Backspace, symmetric HTML codecs, subtree/paste non-nesting, DOCX sibling percentage normalization, and v54 migration support

- [`97deee1`](https://github.com/udecode/plate/commit/97deee16613bc1b94317f4876bf209f6eddee701) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `editor.anchor.save`, `editor.anchor.restore`, and `EditorDocumentRange` re-exports from `platejs` and `platejs/react`
  - Rebase `comments.creation` history redo across `history-skip` edits and read stored comment anchor coordinates explicitly independent of Authored preview mode

- [`12abcd6`](https://github.com/udecode/plate/commit/12abcd6eba77baaa963c67812edab6ca874d8805) by [@zbeyens](https://github.com/zbeyens) – Upgrade `platejs/comments` and `platejs/comments/react` to quote-verified `CommentAnchor` persistence and incremental versioned remote sync:

  - Replace `CommentRanges`, `api.ranges()`, `api.subscribeRanges()`, `api.replace()`, and `SavedComments.ranges` with `CommentAnchors` (`CommentAnchor` with block IDs, quote context, and document revision), `api.anchors()`, `api.encodeAnchor()`, `api.subscribeAnchors()`, `api.applyRemote({ upserts, deletes })` with monotonic versions, tombstones, `mutationId` echo reconciliation, and unresolved anchor hydration.
  - Remove `createDraft`, `discardDraft`, `publishDraft`, `draftThreadIds`, and `CommentThread.status`; add `signal?: AbortSignal`, `history?: 'record' | 'skip'`, `withHistory`, and `{ type: 'element' }` targets to `createThread`, add `{ status: 'aborted' }` to `CommentMutationResult`, pass `actorId`, `anchor`, and `signal` in `CommentMutationRequest`, and allow `begin()` on read-only and preview views.
  - Add `incarnation` and `members` to change targets, `elementId` and `quote` to attached range attachments, and `resolveCommentChangeTarget` to `platejs/comments/react`.
  - Update `migrateDocument` in `platejs/migrations` to accept `anchors` or legacy `ranges`, mint permanent element IDs, and return `anchors`, and fix DOCX import comment range remapping across inline links and coalesced text.

  **Migration:** Save `api.anchors()` instead of `api.ranges()` and pass `initialComments: { anchors, threads }`. Replace `subscribeRanges` with `subscribeAnchors`, `replace()` with `applyRemote({ upserts, deletes })`, and `createDraft`/`publishDraft`/`discardDraft` with abortable `createThread({ ..., signal })`. Update `mutate` handlers to read `request.anchor` and `request.actorId`, and update `migrateDocument` callers to read `result.anchors`.

- [`84e1614`](https://github.com/udecode/plate/commit/84e1614bea549878eed2e23198d7a607f3fa1c35) by [@zbeyens](https://github.com/zbeyens) –

  - Move `readEditorSchemaContract`, `diffEditorSchemaContracts`, and the `EditorSchemaContract*` types from `platejs` and `platejs/react` onto `platejs/compiler`.
  - Remove `restoreEditorSchemaContract`, `compileEditorSchemaContract`, `GeneratedEditorTypeProvider`, and `EditorCompilation.bindings[].authoredToggle`.
  - Extend `EditorPropertyTypes<TPlugins, TSchema = undefined>` with an optional `TSchema` parameter that projects application `schema.properties` types, and widen `SchemaElementSupportsToggle` to accept text-allowing content expressions and `schemaContribution`.

- [`b94933c`](https://github.com/udecode/plate/commit/b94933c1367adaf9915a829c71bda2e523453770) by [@zbeyens](https://github.com/zbeyens) – Rewrite `CopilotPlugin` for streaming inline Markdown completions, parsed-node word acceptance, mark-aware type-ahead, filtered FIM context, and abort-on-accept.

  - Store parsed inline `suggestionNodes` via `tx.setField` (`history: 'skip'`), streaming through `editor.api.markdown.stream({ incompleteLinks: 'text', mode: 'inline' })`, truncating before newlines, and treating an empty HTTP 200 stream as no completion.
  - Split parsed inline nodes in `acceptNextWord` with marks preserved across Latin and CJK word boundaries while keeping inline voids (`inlineEquation`, `date`, `mention`) and links atomic and leaving in-flight streams alive for remaining tokens.
  - Match type-ahead against leading text leaves only when active marks match, rejecting atomic inline elements, mark mismatches, and IME composition.
  - Add `filter: EditorVisibilityFilter` and build bounded `<prefix>`/`<suffix>` FIM context skipping hidden blocks, locked blocks, and code blocks; remove unused `CopilotPlugin.update.setSuggestion`.
  - Abort in-flight completion requests on full `accept` as well as dismiss, cursor movement, readonly transitions, and view unmount.

- [`73276ef`](https://github.com/udecode/plate/commit/73276ef8b1306c6870ef222e029bcca5ccf3c1d9) by [@zbeyens](https://github.com/zbeyens) –

  - Compile Plate documents directly to OOXML in `exportDocx` via plugin `formats.docx` mappings without React static HTML rendering or a browser DOM, removing the `html-entities` dependency and the `color-name`, `html-to-vdom`, `juice`, `mime-types`, `virtual-dom`, and `xmlbuilder2` optional peer dependencies, and loading `katex` lazily only when exporting equations
  - Replace `mammoth` and browser `DOMParser` usage in `importDocx` with a direct OPC/WordprocessingML reader that runs on the server without DOM globals, removing the `mammoth` optional peer dependency and `converter-message` from `DocxDiagnostic`
  - Extend `formats.docx` mappings (`DocxNodeMapping`) with symmetric `{ encode, decode }` for element, mark, and element-property plugins, opaque `encodeBlocks`/`encodeInlines` fragments, and `contentRoot(slot)` for named-root export
  - Round-trip Word footnotes through `word/footnotes.xml` when footnote plugins are installed
  - Replace `DocxExportOptions.{component,presentation,stylesheet}` with optional typed `styles?: DocxExportStyles` (`DocxExportStyles`, `DocxParagraphStyle`, `DocxRunStyle`), remove `missing-static-presentation` from `DocxDiagnostic`, and omit `linkTarget` custom properties when regenerating an edited retained source
  - Inherit and report Word style formatting, drop hidden text (`w:vanish`/`w:webHidden`) with a lossy diagnostic, report missing heading/link/table plugins as lossy `unsupported-content`, unwrap `w:customXml` while preserving visible text, resolve header/footer/note parts through OPC relationships, and warn without failing strict import on exclusive-mark schema repairs

  **Migration:**

  - Replace `stylesheet`, `presentation`, and `component` options on `exportDocx(...)` with optional typed `styles: DOCX_EXPORT_STYLES` (or omit `styles` for neutral Word defaults).
  - Custom element and mark plugins exported or imported through `exportDocx(...)` and `importDocx(...)` now declare `formats.docx` (`{ encode }`, `{ decode }`, or `{ dropped }`) instead of relying on static React components or HTML intermediaries; unmapped elements and marks emit `unsupported-content` (`impact: 'lossy'`).
  - Remove `color-name`, `html-to-vdom`, `juice`, `mammoth`, `mime-types`, `virtual-dom`, and `xmlbuilder2` from app dependencies if they were only installed for `platejs/docx/export` or `platejs/docx/import`.
  - Remove any switch branch handling `diagnostic.code === 'converter-message'` or `diagnostic.code === 'missing-static-presentation'`.

- [`8c37372`](https://github.com/udecode/plate/commit/8c37372655d68dfdb2661568141a517659177775) by [@zbeyens](https://github.com/zbeyens) – Remove `DataTransferFormatPhase` from `platejs/dom` and narrow `DomPluginUpdate` to `AutoScrollPluginUpdate`.

- [`7ae7805`](https://github.com/udecode/plate/commit/7ae78059e93c950ed36cce1b788c88d6177afa41) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `DOMResolutionError` from `platejs/dom` and adopt the single nullable `editor.api.dom` lookup contract (`resolve*` and `resolveWindow(): Window | null`).

  **Migration:** Replace `editor.api.dom.assert*` with nullable `editor.api.dom.resolve*`, replace `editor.api.dom.getWindow()` with `editor.api.dom.resolveWindow()`, and replace `editor.api.dom.findKey(node)` / `resolvePath(node)` / `isReadOnly()` with `editor.key(node)`, `editor.read.nodes.path(node)`, and `editor.api.react.isReadOnly()`.

- [`bfd708c`](https://github.com/udecode/plate/commit/bfd708cf0ad583ed61e71077b2cf3fcc196c5740) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `ScrollMargin` from `platejs/dom` alongside `ScrollIntoViewOptions.scrollMargin`

- [`0de8480`](https://github.com/udecode/plate/commit/0de8480b7654cb8379c1f06e9a8312360ac6a920) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `ExitBreakPlugin` and `PLUGINS.exitBreak`; bind read-only-safe `tx.break.exit` directly in `ExitBreakKit`.
  - Consult `shouldMergeNodesRemovePrevNode` for empty-block Backspace merges, guard unselectable block voids with `state.nodes.isSelectable` and facing-edge structural sibling lookups, and fix cross-block `break.splitReset` while preserving required title joins in one Backspace.

- [`18ff3ad`](https://github.com/udecode/plate/commit/18ff3adb651bd676390c4d3ef7cdc06e4d8bbd95) by [@zbeyens](https://github.com/zbeyens) – Fix `EditorRoot` commit observers for named roots, frozen document views, and lazy callbacks

  - Deliver root-scoped `onSelectionChange` on named-root `EditorRoot` views
  - Skip live owner commit callbacks on frozen document views and avoid replaying prior commits when attaching callbacks after mount

- [`9e41cf5`](https://github.com/udecode/plate/commit/9e41cf5b5bc832c86ac0609385ac5d282966b099) by [@zbeyens](https://github.com/zbeyens) – Deliver updated elements synchronously from `ElementProvider` to `useElement` consumers without a one-frame stale render, while preserving nested-provider isolation and commit-only store updates for `useElementSelector`.

- [`ba572f2`](https://github.com/udecode/plate/commit/ba572f221e8c9047a7e3f8300b79f00d186985dc) by [@zbeyens](https://github.com/zbeyens) – Fix `BaseFindPlugin` cross-root replacement targeting, composed same-transaction `replace` advancement, rolled-back replace cleanup, identical-text no-op skipping, whole-word lookaround boundaries, and drifted store scalar self-healing.

- [`5999853`](https://github.com/udecode/plate/commit/599985367390f10eb3e402ce5b6af7d6b8267522) by [@zbeyens](https://github.com/zbeyens) –

  - Add `FindOptions` (`caseSensitive`, `wholeWord`, `regexp`) to `BaseFindPlugin`'s `api.search(query, options?)`
  - Add `update.replace(replacement)` and single-undo `update.replaceAll(replacement)` on `BaseFindPlugin`, skipping locked, void, and non-content ranges
  - Replace `FindPluginState.matches` and direct `store.set({ activeIndex })` writes with read-only selectors (`count`, `activeMatch`), `api.matches(options?)`, `api.matchAt(point)`, `api.setActiveIndex(index)`, and scalar `version`

  **Migration:** Read matches via `find.api.matches()` (or `find.store.get('activeMatch')` / `find.store.get('count')`) and change the active match with `find.api.setActiveIndex(index)` or `find.api.move(delta)`.

- [`1cfe8ca`](https://github.com/udecode/plate/commit/1cfe8ca784476767d6f98e93d27669a4c773d812) by [@zbeyens](https://github.com/zbeyens) –

  - Accept a single map or a non-empty tuple of `defineFormats(...)` calls (`PluginFormatMapInput`) on `formats` in plugin constructors and `.extend()`, evaluate callback `formats` in `.extend()`, and remove `formats: null` from plugin types.
  - Support priority-ordered Markdown element encoders, mark decoders, and mark `wrap` writers (`priority?: number`) with `undefined` decline fallthrough, operation-scoped leaf wrapping, and equal-priority conflict errors for duplicate element encoders and cross-owner overlapping mark writers.
  - Compose element `plainText` encoders with multi-property element-property wrappers so `BaseListPlugin` preserves list markers on headings, blockquotes, code blocks, and other configured targets.
  - Add `DocxNodeMappingInput` tuples for multi-property plugins and reject duplicate DOCX declarations targeting the same element, mark, or `(plugin, property)`.
  - Remove leaked internal format-mapping type exports `PluginProductNodeMappingRegistry`, `PluginSelfHtmlMappingMap`, and `PluginForeignHtmlMappingMap`.

- [`f41097b`](https://github.com/udecode/plate/commit/f41097b7f404d24d38217538c7eabda7d3c7760a) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export the trimmed `platejs/history` surface (`Batch`, `History`, `HistoryJSON`, `HistoryStateApi`, `HistoryTxApi`) with `tx.history.isolate()`, `history: 'isolate'`, and `History.fromJSON(editor, json, { value })`
  - Keep consecutive field fills after a role switch grouped in one undo step, isolate find/replace, lint fixes, input-rule follow-ups, and upload insertions as standalone undo steps, and report caught error causes on comment replay failures

- [`2d8fe82`](https://github.com/udecode/plate/commit/2d8fe82233da9c91219b79c9a683a8410a127dab) by [@zbeyens](https://github.com/zbeyens) –

  - Prefix all Plate-serialized HTML data attributes with `data-editor-html-` and report any unclaimed `data-editor-html-*` attribute during HTML parsing.
  - Overload `HtmlDecodeContext.preserve` to accept a descendant `Element` target (`preserve(element, ...attributes)`), scoping attribute claims to each claimed element instead of inheriting across descendants.
  - Add `unwrap` to `HtmlElementPropertyCreateRule` so `createsElement` rules control which sibling properties survive unwrapping a non-text leading block.
  - Add HTML serialization and parsing rules for `BaseCalloutPlugin`, `BaseDatePlugin`, `BaseFilePlugin`, and `BaseTocPlugin`.
  - Re-export `serializeHtml`, `HtmlSerializeOptions`, and `HtmlSerializeResult` from `platejs/html/server`.

- [`a82e1da`](https://github.com/udecode/plate/commit/a82e1dacc8fa52203b18bbaf8896c828fdb1b7b5) by [@zbeyens](https://github.com/zbeyens) –

  - Bound prepared `text/html` clipboard payloads exceeding 5 MiB by raw transfer bytes in `decodeHtmlDataTransfer` while keeping parser node and depth limits on the prepared HTML
  - Add `impact` (`'lossless' | 'lossy'`) to `html-parser-recovery`, `html-unsupported-metadata`, `html-unsupported-root`, `markdown-tag-repair`, `markdown-property-omitted`, `markdown-unsupported-metadata`, and `markdown-unsupported-root` diagnostics
  - Include `model.property` on HTML continuation property omissions and report that property name in `importDocx` `property-dropped` diagnostics

- [`14fbdbf`](https://github.com/udecode/plate/commit/14fbdbf0ce6ab28afd74f4441191f43b25144004) by [@zbeyens](https://github.com/zbeyens) – Unify `BaseIndentPlugin` update options and remove `BaseTextIndentPlugin`.

  - Flatten `IndentChangeOptions` on `BaseIndentPlugin.update.increase` and `decrease`, and add list-family-safe `set` and `clear` commands.
  - Require positive safe integer `indent` values (`validationVersion: 2`), clamp or unset `indentMax` safely, compose caller `match` with `targetPlugins`, and skip locked blocks in indent, line-height, and alignment updates.
  - Remove `BaseTextIndentPlugin`, `TextIndentPlugin`, `PLUGINS.textIndent`, `data-text-indent`, and Word paste `textIndent` emission, stripping legacy `indent: 0` and undeclared `textIndent` during v54 migration.

- [`8f9b467`](https://github.com/udecode/plate/commit/8f9b4672daa4c71055f2e7a0cc633d114e89cd89) by [@zbeyens](https://github.com/zbeyens) –

  - Extend `inputRuleVeto` to a discriminated union (`{ element: string } | { mark: string }`), contribute `{ mark: context.schema.key }` from `BaseCodePlugin`, and block typing/break input rules inside inline code while keeping URL pastes over selected inline code, bold/smart quotes around inline code, and unclosed-backtick suppression working across all mark rules.
  - Bind `InputRulesPlugin` immediate Backspace revert to the exact committed transaction, view, and root, fixing named-root revert misses, cross-view Backspace corruption, and multi-edit `editor.update` batch corruption.
  - Accept NBSP (`\u00A0`) alongside ASCII space on all space-triggered block shorthand rules (`HeadingRules`, `BlockquoteRules`, `HorizontalRuleRules`, `CodeBlockRules`, and list rules).
  - Fix `matchDelimitedInline` across multi-leaf text spans and `requireClosingDelimiter: true`, refuse spans crossing inline elements, voids, or vetoed marks, and decline inline `$a$` math inside links without throwing.
  - Remove `createBlockStartInputRule`, `BlockStartInputRuleConfig`, `getBlockTextBeforeSelection`, `InputRulesDefinition`, `ResolvedInputRule`, `ResolvedInputRulesMeta`, `TrailingBlockDefinition`, and `TrailingBlockPluginState.level`; require a `PluginReference` descriptor for `TrailingBlockPluginState.type` (default `BaseParagraphPlugin`).

  **Migration:**

  - Update `inputRuleVeto.of(context.schema.type)` to `inputRuleVeto.of({ element: context.schema.type })` (or `{ mark: context.schema.key }` for literal marks).
  - Replace `createBlockStartInputRule(...)` with `defineInputRule(...)` + `matchBlockStart(...)`, and `context.getBlockTextBeforeSelection()` with `context.getBlockStartText() ?? ''`.
  - Replace `TrailingBlockPlugin.configure({ initialState: { type: 'paragraph' } })` with `TrailingBlockPlugin.configure({ initialState: { type: BaseParagraphPlugin } })` (or omit `type` to use the default).

- [`d6215c2`](https://github.com/udecode/plate/commit/d6215c2136bc65fc44cf45958237006a7b6f6937) by [@zbeyens](https://github.com/zbeyens) – Clean up Markdown mapping types, bare-URL and break-marker serialization, runtime bugs, and default italic delimiter

  - Remove unused and redundant Markdown mapping fields (`build`, `previousSibling`, `serializeUnknown`, `decodeNodes`, `isFlow`, `isPhrasing`, `preserveEmptyParagraphs`, `encodeBlocks`, `resourceLink`), `MarkdownPluginRegistry`, `MarkdownNodeKinds`, `MarkdownDefinition`, and `MarkdownEditor`. Use `decode`, `encodeFlow`, `PluginFormatRegistry`, and `editor.plugin(MarkdownPlugin).api` instead.
  - Serialize bare URLs through the Markdown serializer so CommonMark-only editors emit `<url>` autolinks instead of plain text and GFM table cells keep `|` URLs lossless via escaped-pipe resource links.
  - Fix carriage-return (`&#xD;`), split CRLF across link boundaries, double `<br/>` between table-cell media blocks, literal `U+200B`-only paragraphs, leading BOM diagnostic offsets, CR-only block tags, `remarkStringifyOptions` preserving plugin `join`/`unsafe` settings, `<figure>`/`<figcaption>` owned attribute validation, and table-cell list depth validation.
  - Change default Markdown italic serialization delimiter from `_` to `*` so CJK italic exports without HTML character references under `remark-cjk-friendly`; pass `remarkStringifyOptions: { emphasis: '_' }` to keep underscores.

- [`f38fe35`](https://github.com/udecode/plate/commit/f38fe351931d6e35552125d088fe4ed5755de5ec) by [@zbeyens](https://github.com/zbeyens) – Replace stateless `partial` and `previous` streaming options on `editor.api.markdown.parse*` with stateful `editor.api.markdown.stream({ mode, incompleteLinks, lossPolicy, limits })`.

  `editor.api.markdown.stream()` owns single-pass bounded tail healing (emphasis, strikethrough, inline code, inline and block math, links, images, GFM tables, and half-typed registered tags), incremental segment reuse, fixed-width table row and open fence fast paths, revisioned `MarkdownStreamDelta` patches, and strict `finish()` parity with `parseSlice` / `parseInline`.

  **Migration:**

  - Replace `parseSlice(accumulated, { lossPolicy: 'allow', partial: true, previous })` with `const stream = editor.api.markdown.stream()` followed by `stream.append(chunk)` (or `stream.set(accumulated)`) and `stream.finish()`.
  - Remove `partial` from `parse`, `parseSlice`, and `parseInline` option objects, and remove `previous` from `parseSlice` option objects.

- [`23c21ba`](https://github.com/udecode/plate/commit/23c21bad23f3e741e8b72ce036f21aae348348b9) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `SchemaElementShapeFor`, `BaseElement`, `BaseNode`, `BaseText`, `BasePoint`, and `BaseRange` re-exports; use `SchemaElementFor`, `Element`, `Node`, `Text`, `Point`, and `Range` instead.
  - Export `SchemaPropertySource`, `SchemaPropertyDescriptorMap`, `EditorRuntimeCarrier`, and `EditorRuntimeOwnerOf`.
  - Add an optional second contributor type parameter to `EditorElementProps<TPlugin, TContributors>` in `platejs/react` and `platejs/static`.

- [`8bcb16c`](https://github.com/udecode/plate/commit/8bcb16ca53c2036fd9e01c29d99e98be9b229998) by [@zbeyens](https://github.com/zbeyens) –

  - Re-export `PersistedDocument`, `PersistedSelection`, and `editor.read.persisted(options?)` from `platejs`, move `SerializedEditorSelection` to `platejs/history`, replace `EditorValueInput` with `InitialValue`, and remove `readEditorSelection` and `PlateV54Migration`.
  - Treat `source` in `migrateDocument` as a raw-input fallback so persisted envelopes always migrate from their verified schema identity and mixed raw-and-envelope stores convert with one call shape.
  - Fold deterministic, list-ownership-gated `listId` assignment into `migrateV54` and remove the standalone `migrateListIdentity` export from `platejs/migrations`.

- [`29bcbd6`](https://github.com/udecode/plate/commit/29bcbd62fd52eae12183b302bcb3ebdecc40df9c) by [@zbeyens](https://github.com/zbeyens) – Rename the `definePluginSlot` re-export to `definePluginCompartment`.

  **Migration:** Replace `definePluginSlot` imports from `platejs` with `definePluginCompartment`.

- [`bf9b87c`](https://github.com/udecode/plate/commit/bf9b87c35fc8b27c05ba7903d5d0413ea0cd76db) by [@zbeyens](https://github.com/zbeyens) – Remove `useContentRoot`, `ContentRootController`, and `UseContentRootOptions` from `platejs/react`

  **Migration:** Use `slots.contentRoot`, `useChildRoot`, and `useRootChrome` for element-owned child roots.

- [`3c20b81`](https://github.com/udecode/plate/commit/3c20b81c643bb76c76b66b4eaf86a93fce39bc88) by [@zbeyens](https://github.com/zbeyens) – Consolidate Plate React read hooks and selection reads:

  - Add `editor.read.selection.value()` and remove `readEditorSelection`
  - Merge `useEditorPluginStore` into `usePluginStore(editor, plugin, ...)`
  - Remove `useElementPath`, `useEditorId`, `useEditorMounted`, `useEditorHasSelection`, `useEditorValue`, `useEditorSelection`, and `createZustandStore` from `platejs/react`

  **Migration:** Replace `readEditorSelection(editor)` with `editor.read.selection.value()`, `useEditorPluginStore(editor, ...)` with `usePluginStore(editor, ...)`, `useElementPath()` with `usePath()`, `useEditorId()` with `useEditor().id`, `useEditorMounted()` with `useEditorRootElement(useEditor()) !== null`, `useEditorHasSelection()` with `useEditorSelector((editor) => editor.read.selection() !== null, { dependsOn: 'selection' })`, `useEditorSelection()` with `useEditorSelector((editor) => editor.read.selection(), { dependsOn: ['selection', 'document'] })`, and `useEditorValue()` with `useEditorSelector((editor) => editor.read.children(), { dependsOn: 'document', equalityFn: Object.is })`.

- [`3c2d532`](https://github.com/udecode/plate/commit/3c2d53236875b8f418d62e38a29889fe6c4748ee) by [@zbeyens](https://github.com/zbeyens) – Remove `platejs/yjs` (`BaseYjsPlugin`, `YjsPlugin`, `KEYS.yjs`) and its Yjs/Hocuspocus dependencies; migrate collaboration setups to `platejs/sync`, `platejs/sync/react`, `platejs/sync/server`, and `platejs/sync/cloudflare`

- [`b68c1f4`](https://github.com/udecode/plate/commit/b68c1f4a20d0d70d030b736ccb6389a5aa71e263) by [@zbeyens](https://github.com/zbeyens) –

  - Remove the re-exported `SelectionValue`, `SpanApi`, `SpanInterface`, and `EditorSelectionTargetOptions` aliases from `platejs` to match `plitejs` (use `EditorSelection` and `LocationApi.isSpan`).
  - Guard `NodeSelection` pointer capture and post-drag `finishFrame` focus restoration against synthetic/released pointers, disconnected editables, and focus drift.

- [`21b6496`](https://github.com/udecode/plate/commit/21b64962ba74b83736eaf54a8bc3796c2e4722ef) by [@zbeyens](https://github.com/zbeyens) – Align Plate root exports and `useStateFieldValue` with single-store shared state fields, `'configuration'` commits, and `StateFieldDescriptor` cuts

  - Share default `useStateFieldValue` equality for cloned non-JSON field values (`Date`, `Map`, `Set`, `Uint8Array`) while preserving custom `field.compare`
  - Re-export `LocalStateFieldDescriptor` and `SharedStateFieldDescriptor`, remove `invertEffect`, `mapEffect`, `encodeEditorEffect`, and `decodeEditorEffect` from `platejs`, and retire `field.effect` on `collab: 'shared'` fields

  **Migration:**

  - Replace `commit.dirtyStateKeys.includes('$configuration')` with `commit.changed.hasAny('configuration')`, and add `'configuration'` to `dependsOn` or `commit.changed.hasAny(...)` checks that relied on `'state'` waking on plugin reconfiguration.
  - Replace `editor.read.meta()` with `editor.read.value().meta` or `editor.read.getField(field)`.
  - Update shared fields via `tx.setField(field, value)` instead of `tx.effects.emit(field.effect, ...)`, and serialize collaborative changes with `commit.changes.toJSON()` instead of `encodeEditorEffect` / `decodeEditorEffect`.

- [`5b6b606`](https://github.com/udecode/plate/commit/5b6b606f3b39af70e27e05f1f21b94cde2127c44) by [@zbeyens](https://github.com/zbeyens) – Isolate static rendering from editing-only plugin behavior and fix static equation round-tripping:

  - Add `decorate.static?: boolean` (default `true`) on plugin definitions and set `static: false` on `BaseFindPlugin`, `BaseLintPlugin`, `YjsPlugin`, and `SyncReactPlugin` so editing overlays never render in `<EditorStatic>` or `renderStaticHtml`.
  - Filter static decoration sources by plugin name when `renderStaticHtml` receives `presentation`.
  - Suppress `editOnly` components, `render.attributes`, `inject.nodeProps`, `leafAttributes`, `textAttributes`, and wrapper slots across all static renders, with or without `presentation`.
  - Support unbound component-object `afterNodeChildren` slots (such as `React.memo`) in `<EditorStatic>`.
  - Preserve `attributes.ref` (composing with `ref` when both exist) and make `path` optional on `EditorElement` from `platejs/static`.
  - Keep surrounding spaces when `parseHtml` collapses whitespace around static zero-width `\uFEFF` placeholders inside `data-editor-string` elements.

- [`ef419a0`](https://github.com/udecode/plate/commit/ef419a0e073513cbe1bc4cb43a96cec9a086d66e) by [@zbeyens](https://github.com/zbeyens) – Add `createSyncServerAgent` to `platejs/ai` and re-export `SyncServerRunResult` from `platejs/sync/server` for server-side document agents running directly over authoritative sync rooms under suggest-only grants, and scope proposed-block reads to dirty clusters for O(page) large-document reads.

- [`36056dc`](https://github.com/udecode/plate/commit/36056dc89a983328eb9c5a483bb026c9a53d009d) by [@zbeyens](https://github.com/zbeyens) –

  - Unify table column and row sizing onto flat logical `update.resize`, `api.createResize`, and `TableResizeHandle`, and remove `update.setColumnWidth`, `update.setRowHeight`, `TableColumnWidthOptions`, `TableRowHeightOptions`, `edge: 'left'`, `TableDefinition`, `describeTableSuggestion`, and `describeTableSuggestionGroup` from `platejs/table`.
  - Add `update.select`, `update.moveColumn`, and `read.canMoveColumn` on `BaseTablePlugin` for programmatic canonical cell selection and atomic column reordering.
  - Remove `clampTableSelection` so programmatic selection and pointer drags keep exact cross-edge ranges, resolve explicit table targets directly in `update.remove` for nested tables, negate RTL column resize deltas in `useTableResize`, localize RTL cell arrow navigation, collapse Safari IME composition without cancelling `which === 229`, and land `Shift+Tab` at the end of the previous cell.

- [`16215df`](https://github.com/udecode/plate/commit/16215df652a57ca7acdb16c607eb6bd784f773ef) by [@zbeyens](https://github.com/zbeyens) –

  - Add headless table symmetry commands (`read.canMoveRow`, `read.header`, `update.moveRow`, `update.toggleHeader`, `update.clearCells`, `update.duplicateRow`, `update.duplicateColumn`, `update.distributeColumns`), rename `TableMoveColumnOptions` to `TableAxisMoveOptions`, export named table option types, preserve custom border color/style in `toggleBorders`, and inherit per-column header flags on `insertRow`.
  - Seed column resize sessions from measured DOM widths on fluid (`defaultTableWidth: null`) tables, copy adjacent widths when inserting columns on resized tables, and complete multi-cell keyboard handling (`Escape`, `Enter`, `ArrowUp`/`ArrowDown`, multi-cell `Tab`, 3-stage `Cmd+A`, and DOM-rect horizontal-X vertical exit).
  - Export UI-neutral `useTableControls` from `platejs/table/react` for table edge hit-testing, touch/keyboard resizing, `NodeKey`-anchored column drag, and single-transaction `+` extend bars.

- [`b92cb81`](https://github.com/udecode/plate/commit/b92cb81964e024ed09f7c2ae52dfaa58674ad26e) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve the calling view on `ctx.update.*` plugin portals, reject root-transaction fallbacks when a plugin defines no update group, and reflect `R | undefined` refusal return types.
  - Exclude `txOnly` methods and `txOnly` update groups from plugin `shortcuts` at both compile time and runtime.

- [`ac8c7cb`](https://github.com/udecode/plate/commit/ac8c7cb1fc8674ba5a1930eed982829cfacb2d5f) by [@zbeyens](https://github.com/zbeyens) –

  - Add typed `editor.update.result(policy?, fn)` overloads on Plate editors with full plugin transaction inference.
  - Export `isAuthoredRefusal` from `platejs/authored`, `isLockRefusal` and `LockRefusal` from `platejs/lock`, and `EditorJsonObject` from `platejs`.

- [`164c49d`](https://github.com/udecode/plate/commit/164c49dfca9806b455180aed6ade211ddfa4bd5a) by [@zbeyens](https://github.com/zbeyens) – Key `UploadRules` by `UploadKind` with standard HTML `accept` patterns, replace `client` + `getUrl` with a single SDK-neutral `upload` handler, add key-local `update.retry(key)` and `api.accept(kind)`, and fix post-completion caption undo and secondary-root pasted picture uploads.

  **Migration:**

  - Key `rules` by `'audio' | 'file' | 'image' | 'video'` with optional `accept?: readonly string[]`, `maxBytes`, and `maxFiles` (removing `UPLOAD_FILE_TYPES`, `UploadFileType`, `UploadRule.kind`, `UploadRule.minFiles`, `too-few-files`, and `allowedTypes`).
  - Replace `client` and `getUrl` with `upload: (file, { onProgress, signal }) => Promise<string>` (removing `UploadClient`, `missing-client`, `missing-url-resolver`, `resolver-error`, `UploadFailure.result`, and `files-sdk` from `platejs` optional peer dependencies). `invalid-url` and `completion-error` now carry `url`, and `missing-upload` replaces `missing-client`.

- [`1cf5f56`](https://github.com/udecode/plate/commit/1cf5f560c4719b650b1a1ee62e568998876700b6) by [@zbeyens](https://github.com/zbeyens) – Remove `DOMGeometryRect` from `platejs/dom` and export `ViewportRect` for `editor.api.dom.visibleRect`.

  **Migration:** Replace `DOMGeometryRect` imports from `platejs/dom` with `ViewportRect`.

- [`4e2c7f5`](https://github.com/udecode/plate/commit/4e2c7f5cd3148017ce3c32d977cb94f84e55f43b) by [@zbeyens](https://github.com/zbeyens) –
  - Add fingerprint-neutral `slice: { plainText?: boolean }` on block text element schemas, flattening semantic pastes at the top of `planPaste` (dropping `slice.roots`) and skipping rich clipboard formats only when `text/plain` differs from `text/html`.
  - Make external drops atomic on refused, no-op, and non-writable targets, and fix `eventCarriesBlockFragment` to unwrap shared open block ancestors before checking for block payloads.
  - Replace `BaseCodeBlockPlugin`'s three paste-flattening hooks with `slice: { plainText: true }` and guard `InputRulesPlugin` `insertData` rules against exact Plite clipboard slices.

## 54.0.0-beta.8

### Minor Changes

- [`a82b280`](https://github.com/udecode/plate/commit/a82b28097f9d8b9042553102a61a091a2fefd19c) by [@zbeyens](https://github.com/zbeyens) – Rename `PagedEditablePageAttributes`, `PagedEditablePageView`, and `PagedEditableRenderPageProps` re-exports in `platejs/pagination/react` to `PagedEditorContentPageAttributes`, `PagedEditorContentPageView`, and `PagedEditorContentRenderPageProps` to match `PagedEditorContent`.

### Patch Changes

- [`513f13d`](https://github.com/udecode/plate/commit/513f13d460d8ca9efaea30cb5ee6080cd33a8ab7) by [@zbeyens](https://github.com/zbeyens) – Measure the board container before revealing a shape so switching to Viewing keeps the active note in view

- [`c3b1d9e`](https://github.com/udecode/plate/commit/c3b1d9eb9877d728b880020aee060429796d012c) by [@zbeyens](https://github.com/zbeyens) –

  - Allow `defineFormats({ html, plainText })` without requiring `markdown`, and tighten `DocxNodeMapping`, `MarkdownNodeMapping`, and `PlainTextNodeMapping` types and runtime guards to match schema roles
  - Report `property-dropped` diagnostics on DOCX export only for rendered roots and anchored comment bodies, and admit multi-property element-property plugins
  - Preserve `data-locked` and empty `codeBlock.meta` in HTML round trips, report unclaimed `data-locked`, `data-meta`, and board arrow/frame/stroke attributes, and remove no-op `plainText` encoders on callout, code block, and column plugins so foreign overrides and contributed content roots apply
  - Skip absent foreign `markdown`, `plainText`, and `docx` targets and reject mismatched schema-family targets at runtime

- [`c136477`](https://github.com/udecode/plate/commit/c13647734eb3cfeb9e5b8225c441a4bd51cea806) by [@zbeyens](https://github.com/zbeyens) –

  - Open Markdown links containing images, such as linked badges, by lifting images out of links and headings with a warning instead of failing the parse.
  - Preserve saved carets, comment ranges, and node selections across `migrateV54` profile and AST restructures including legacy media captions, subscript/superscript text, toggles, and degraded dates or mentions.

- [`8dcb3f4`](https://github.com/udecode/plate/commit/8dcb3f451b254f7720901b4562272babcaf5ca04) by [@zbeyens](https://github.com/zbeyens) – Reuse one `Intl.Collator` in `filterWords`, and close an active combobox when its range becomes non-writable

- [`e3b52e9`](https://github.com/udecode/plate/commit/e3b52e91ff9be0a2bd593eb71a3f682e43ffbbec) by [@zbeyens](https://github.com/zbeyens) –

  - Land Duplicate of a closed Details title after the Details
  - Select an adjacent block void at container edges before deleting it on forward Delete or backward Backspace

- [`42d6b49`](https://github.com/udecode/plate/commit/42d6b49431610fd6dd16335829751ec246fe58d0) by [@zbeyens](https://github.com/zbeyens) –

  - Refuse `BaseListPlugin.update.restart()` on non-writable (locked) blocks and initialize `checked: false` when inserting or upserting a task list item.

- [`1802cbe`](https://github.com/udecode/plate/commit/1802cbe9d06a4c7a24d37f9f709aa8eba119bb6a) by [@zbeyens](https://github.com/zbeyens) –

  - Fall back from `crypto.randomUUID` in `AIChatPlugin` so AI chat requests work on non-secure HTTP origins

- [`2d4af62`](https://github.com/udecode/plate/commit/2d4af6281056d4c6c3da4042de3f338dedd84589) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `editor.plugin(BlockquotePlugin).update.untab()` and Shift+Tab lifting the wrong paragraphs when a blockquote selection spans ten or more children or crosses nested blockquotes.

- [`6e1a89e`](https://github.com/udecode/plate/commit/6e1a89e2e56fc2197a7af9dec019563e2ef05019) by [@zbeyens](https://github.com/zbeyens) – Add `'image'` to `BoardShapeDescription['kind']` (reporting child caption or `alt` text), announce keyboard-placed free text, mark active keyboard-resize corners with `data-board-resize-corner`, coalesce held arrow-key nudges into one undo step, and keep sibling boards and portaled menus isolated on `Escape`.

  **Migration:** If your `BoardMessages` implementation maps `BoardShapeDescription['kind']` exhaustively, add an `image` label:

  ```ts
  const KINDS: Readonly<Record<BoardShapeDescription['kind'], string>> = {
    arrow: 'Arrow',
    frame: 'Frame',
    geo: 'Shape',
    image: 'Image',
    note: 'Note',
    shape: 'Shape',
    stroke: 'Line',
    text: 'Text',
  };
  ```

- [`92fa100`](https://github.com/udecode/plate/commit/92fa1008184872991b66957271c4bea0f891f2a9) by [@zbeyens](https://github.com/zbeyens) – Allow moving paragraphs inside board notes when no Yjs binding is installed while keeping shape moves refused

- [`43825d9`](https://github.com/udecode/plate/commit/43825d9d5adc11696c787e9483db652b0f77c48c) by [@zbeyens](https://github.com/zbeyens) – Render Copilot ghost text inline inside list items regardless of plugin order relative to `ListPlugin`.

- [`fb134b5`](https://github.com/udecode/plate/commit/fb134b5c49ded450ffc10cf4734e9b6268a5c3a9) by [@zbeyens](https://github.com/zbeyens) – Remove three-way comparison and `resolveComparison` from `platejs/diff`, collapse `TwoWayComparison` into `Comparison` without `kind`, and move live comparison import from `proposeAuthoredComparison` to `editor.plugin(AuthoredPlugin).api.proposeComparison`. `compare` now hashes document `records` alongside `meta` in `before.envelopeFingerprint`, so callers importing through `proposeComparison` should pass `editor.read.value()` as `before` instead of `editor.read.children()`.

  **Migration:**

  ```ts
  // Before
  import { proposeAuthoredComparison } from 'platejs/authored';
  import { compare, type TwoWayComparison } from 'platejs/diff';

  const comparison: TwoWayComparison = await compare({ before, after, schema });
  const result = proposeAuthoredComparison(editor, { comparison, groupIds });

  // After
  import { AuthoredPlugin } from 'platejs/authored';
  import { compare, type Comparison } from 'platejs/diff';

  const comparison: Comparison = await compare({ before, after, schema });
  const result = editor
    .plugin(AuthoredPlugin)
    .api.proposeComparison({ comparison, groupIds });
  ```

- [`2404e28`](https://github.com/udecode/plate/commit/2404e2887f8e9707947c2167ac9630545f8005d6) by [@zbeyens](https://github.com/zbeyens) – Deliver `EditorRoot` change and commit callbacks for commits made during editor startup, child mount layout effects, and rerenders with inline `onNodeChange` or `onTextChange` handlers

- [`325ea7b`](https://github.com/udecode/plate/commit/325ea7b60967f2cdfa8cdc83df51cb8d93b24794) by [@zbeyens](https://github.com/zbeyens) –

  - Accept `at: { id }` and other node targets in default element `insert`, `set`, and `remove` updates, and in `lineHeight`, `textAlign`, and `textIndent` `set` and `clear` updates.

- [`1f876a4`](https://github.com/udecode/plate/commit/1f876a44305e30eb5cacefbe8cdeb65f7edb2e37) by [@zbeyens](https://github.com/zbeyens) –

  - Ignore an unrelated expanded selection when `tx.footnote.insert` receives an explicit `at` target.
  - Place definitions added by `tx.footnote.createDefinition` before trailing empty default paragraphs instead of after them.

- [`bd8e3d4`](https://github.com/udecode/plate/commit/bd8e3d40055d4f3a3c8f0fa1a7a88cd6c14418db) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `EditorStatic` dropping earlier `leafAttributes` class names when multiple leaf-attribute mark plugins apply to one leaf
  - Decode combined `text-decoration: underline line-through` and nested `font-style: normal` or `text-decoration: none` mark resets on HTML paste
  - Include `source.tag` on AST-stage `html-unsafe-content` element removals and preserve element locations on dropped list HTML styles
  - Remove the DOM entrypoint dependency from `platejs/static`

- [`c0aaa2c`](https://github.com/udecode/plate/commit/c0aaa2ccf1598819d6a0530f4a343a47e4895bdf) by [@zbeyens](https://github.com/zbeyens) – Keep ink strokes visible across edits, wraps, RTL, and narrow viewports, support drawing on block-level void elements (such as images and videos with `[data-ink-box]`, scaling proportionally on resize), delete ink atomically when its block or marked paragraph is deleted (`Cmd+Z` restores both), and remove `InkSign`, `InkCopyView`, `InkSignPlace`, the `InkContent` `sign` prop, and the `ink-gone` record set.

  **Migration:** Remove `InkSign`, `InkCopyView`, and `InkSignPlace` imports and drop the `sign` prop from `<InkContent {...props} />`. If your app persists older beta document snapshots containing `records['ink-gone']`, strip that key before loading.

- [`a410ebb`](https://github.com/udecode/plate/commit/a410ebb53bd8d38def5bdb7099a803d750848f72) by [@zbeyens](https://github.com/zbeyens) – Make `InkContent`'s `sign` prop optional for headless setups, ignore ink capture over block-level void elements instead of mis-anchoring onto neighboring paragraphs, and measure sibling blocks when rendering edited multi-block Digitize passages.

- [`d8be708`](https://github.com/udecode/plate/commit/d8be70886ed9a7bfa0b016daaca901cfb335e95f) by [@zbeyens](https://github.com/zbeyens) – Expose `data-ink-tool`, `var(--ink-cursor, crosshair)`, and optional `className`/`style` forwarding on `InkContent`'s overlay layer gated on active non-read-only, non-hidden tools.

- [`3b41838`](https://github.com/udecode/plate/commit/3b41838cb5c8964167526c1fe0d4e137d625c564) by [@zbeyens](https://github.com/zbeyens) – Focus the Editable without scrolling after a Lasso drag completes in `InkPlugin` so dragging a lasso in a scrolled document no longer snaps back to the caret mid-drag.

- [`510aa3f`](https://github.com/udecode/plate/commit/510aa3f77a4331e1717fbc3184510bbdb18a637d) by [@zbeyens](https://github.com/zbeyens) –

  - Omit `position: relative` from inline `EditorElement` wrappers so a native text caret beside an inline chip paints above the chip instead of behind it.

- [`fd8c3dc`](https://github.com/udecode/plate/commit/fd8c3dc9539e5e18f8369eb2ad67a5b6f0393de2) by [@zbeyens](https://github.com/zbeyens) – Add `editor.api.markdown.parsePlaceholders`, lock-aware AI prompt helpers (`hasEditableAISelection`, `serializeAIEditContext`, `serializeAISelectionMarkdown`, `LOCKED_BLOCK_PLACEHOLDER_TAG`, and optional `AIChatRequestRefs.lockedBlocks`), and aligned `AIChatPlugin` document and multi-cell table editing around locked blocks and cells.

- [`27cab74`](https://github.com/udecode/plate/commit/27cab7475eec47b27fc1d93cc6ec47a3d30b8f4b) by [@zbeyens](https://github.com/zbeyens) – Add `platejs/lock` and `platejs/lock/react` for per-block client-side locking with inline field fill exemptions and lock-aware feature guards.

- [`12b0275`](https://github.com/udecode/plate/commit/12b0275dbb1bf5a21a6aa8738620bdc85cf71551) by [@zbeyens](https://github.com/zbeyens) – Remove `RawHtmlPlugin` from `platejs/markdown`. Unmapped raw HTML stays plain text on import and escapes on export, and HTML comments drop with a lossless `markdown-unsupported-node` warning.

  **Migration:**

  - Remove `RawHtmlPlugin` from your `platejs/markdown` imports and plugin lists.
  - If your app saved beta v54 documents containing `rawHtml: true` on text leaves, strip the `rawHtml` property from text leaves before opening them under the updated schema (or increment your named schema `version` and strip `rawHtml` in a migration step).
  - Update saved `{ document, schema }` fingerprints, Yjs rooms, and saved `History` snapshots that included `RawHtmlPlugin` in their schema fingerprint.

- [`bbfe276`](https://github.com/udecode/plate/commit/bbfe276a46e7b978f25cd9ea66fcefe6d8fd9e9a) by [@zbeyens](https://github.com/zbeyens) – Finish marquee block selection at the last held pointer position when a move arrives with the primary button already released

- [`621f2b6`](https://github.com/udecode/plate/commit/621f2b6cb9d98b2f1645c7a9facb6dd5741fa65c) by [@zbeyens](https://github.com/zbeyens) – Parse inline CSS declarations in `platejs/html/server` with `!important` priority, case-insensitive property names, comment stripping, shorthand expansion (`font`, `background`, `margin`, `padding`, `list-style`), and `CSSStyleDeclaration.item()`.

- [`d5f3a59`](https://github.com/udecode/plate/commit/d5f3a595540cb5ecc7b4558f25d7ce9042e4e666) by [@zbeyens](https://github.com/zbeyens) –
  - Contract saved comment ranges inward across degraded or removed unsafe media in `migrateV54` instead of expanding over synthesized alt text or file names.
  - Preserve `NodeSelection` paths across `migrateV54` input-literal expansions, unsafe URL cleanup, and code-block flattening, and compute `mappedSelection` lazily when a migration step supplies its own `mapSelection`.

## 54.0.0-beta.7

### Minor Changes

- [`fe90073`](https://github.com/udecode/plate/commit/fe9007333bf6eaa697a7d32c942863067f31b5e4) by [@zbeyens](https://github.com/zbeyens) – Re-export `useEditorEditableElement`, `UseEditorSelectorOptions`, and `UseStateFieldValueOptions` by identity from `platejs/react`.

- [`38eb5de`](https://github.com/udecode/plate/commit/38eb5de630efafc070eb1ab102a141a270cbfda6) by [@zbeyens](https://github.com/zbeyens) – Re-export the eight drag and geometry types (`DOMDragApi`, `DOMDragStart`, `DOMDropEdge`, `DOMDropTarget`, `DOMDropTargetInput`, `DOMDropTargetOptions`, `DOMGeometryRect`, `DropIndicator`) from `platejs/dom`, `GaveWrite` and `SplitGave` from `platejs/authored`, and `TypedText` and `TypedTextListener` from `platejs/react` by identity. Rename the internal `inkRecords` plugin name from `'ink-records'` to `'inkRecords'`.

- [`f988d66`](https://github.com/udecode/plate/commit/f988d6695d392e5cb3c56a1e60373b1a661bc64f) by [@zbeyens](https://github.com/zbeyens) – Search every document root in `BaseFindPlugin` in recursive owner reading order, update changed roots incrementally without polling unchanged boards, isolate match decorations and observer notifications per view root, and allow `update.select()` to select matches in any root from any view.

- [`d2cc369`](https://github.com/udecode/plate/commit/d2cc369348f43f57df8b01ef51ba1aeb1dae76e7) by [@zbeyens](https://github.com/zbeyens) – Accept `clipboardFormatKey` on `platejs/react`'s `createEditor` and `useCreateEditor` via `DOMPlugin` store state and chained plugin `activate` stages, validate `editor.install`, `tx.plugins.reconfigure`, and slotted plugin inputs before any cleanup to reject Plate plugins with a `createEditor({ plugins })` and `store.set({ ... })` error, reject unsupported `schema` keys at runtime on both object and factory schemas, and drop `history`, `HistoryOptions`, `HistoryPlugin`, `HistoryPluginTypes`, and `HistoryPluginTypeProvider` from `platejs/history` in favor of `HistoryPlugin.configure(...)`.

- [`353fcec`](https://github.com/udecode/plate/commit/353fcec6ab5b8ad6f3c9a310d20157eeae16f757) by [@zbeyens](https://github.com/zbeyens) – Replace `shouldUpdate` on `useEditorSelector` and `useEditorState` with declarative `dependsOn`, and re-export `EditorSelectorDependency` and `EditorSelectorDependencies` from `platejs/react`.

  - Migrate `UseEditorSelectorOptions` and `UseEditorStateOptions` to `{ dependsOn?, equalityFn? }` and update Plate's built-in hooks, `NodeSelection`, `FieldPlugin`, and `ListPlugin` to declare their dependencies with `dependsOn`.
  - Commit normalized `dependsOn` changes in a layout effect rather than mutating selector filters during render, and include `equalityFn` in `useEditorSelector`'s snapshot cache key.

### Patch Changes

- [`6f5622e`](https://github.com/udecode/plate/commit/6f5622e79a9967237eb9d8d8bcb26a9de5c408f4) by [@zbeyens](https://github.com/zbeyens) –

  - Block ink tool activation and pen, eraser, or lasso edits while a view is in Authored Preview
  - Store optional inline-void display labels on `InkCopy` so `InkCopyView` renders mention text instead of raw `U+FFFC`
  - Translate text marks horizontally when their block shifts, prune unreferenced `ink-gone` records in `dropDigitized`, and restore viewport-scoped ink placement on `afterprint`
  - Remove experimental `54.0.0-beta.2` ink record compatibility; saved ink uses the packed format only

- [`55025b2`](https://github.com/udecode/plate/commit/55025b2156d4c99270f3aa00841b9c1fd033502d) by [@zbeyens](https://github.com/zbeyens) – Fix `EditorRoot` `onValueChange` to emit commit-scoped `EditorDocumentValue` without replaying commits across React `Activity` reconnects or forcing lazy state codecs on ephemeral writes, export `UseStateFieldValueOptions` from `platejs/react`, and default selector option generics to `unknown`

- [`c06c7de`](https://github.com/udecode/plate/commit/c06c7de445579d1141c7d35c3293b66538861d7f) by [@zbeyens](https://github.com/zbeyens) – Re-export `useEditorRootAreas` and `EditorRootAreas` from `platejs/react`.

- [`42e913d`](https://github.com/udecode/plate/commit/42e913d97de2bbae252c54a1ba648e89de8a34a9) by [@zbeyens](https://github.com/zbeyens) – Add experimental `tx.plugin(BaseInkPlugin).dropDigitized(ids?)` to permanently drop digitized ink marks, their digitized records, and any saved block copies no remaining mark references.

- [`93af01d`](https://github.com/udecode/plate/commit/93af01d1961d61d84b5e404cc5130d5f48d271f3) by [@zbeyens](https://github.com/zbeyens) – Merge derived-read React hooks (`useEditorState`, `useEditorRuntimeState`, `useRuntimeState`, `useRootState`, and `useEditorViewState`) into `useEditorSelector` with both context and explicit-editor overloads plus view-state `dependsOn` tokens (`'authored'`, `'composing'`, `'focused'`, `'readOnly'`, and `'view'`).

- [`c39072c`](https://github.com/udecode/plate/commit/c39072c1c5e99cd73286a48ba1b40c5a7e3dbda9) by [@zbeyens](https://github.com/zbeyens) – Add optional `withHistory` callback to `CreateCommentThreadInput` on `BaseCommentsPlugin` for atomic record-only history writes after comment creation commits, and include margin notes in `BaseInkPlugin.read.passages` with `margin` side metadata on `InkPassageMark`.

- [`132c1ce`](https://github.com/udecode/plate/commit/132c1cee796c088490a851eeb96810f012bc3807) by [@zbeyens](https://github.com/zbeyens) – Rename `platejs/react` plugin attributes type `NodeProps` to `NodeAttributes` so `platejs/react` re-exports core `NodeProps`

  **Migration:** Update plugin `render.attributes` type annotations from `NodeProps` to `NodeAttributes`:

  ```tsx
  import type { NodeAttributes } from 'platejs/react';
  ```

- [`99a2bf1`](https://github.com/udecode/plate/commit/99a2bf131186289577856e7a235cf46a5da29c6f) by [@zbeyens](https://github.com/zbeyens) –

  - Add free text to boards (`BaseBoardTextPlugin`, `BoardTextPlugin`, `setTool('text')` with the `T` shortcut, and double-clicking an empty spot on the board). Clicking places auto-sized text that grows in width and height as you type (`autoSize: true`); dragging or resizing locks a fixed wrapping width (`autoSize: false`). In Editing mode, leaving an unmodified newly clicked text box discards it without adding an undo step. Typing near a board edge pans the camera to keep the caret in view without changing the document, and `exportPicture` measures both width and height of auto-sized free text.

- [`e6f8893`](https://github.com/udecode/plate/commit/e6f889312c29b350923f0532445c42d67b5375d8) by [@zbeyens](https://github.com/zbeyens) – Keep the caret inside an edited board note or shape when clicking empty paper or padding outside its text

- [`197d09b`](https://github.com/udecode/plate/commit/197d09b39005fad87d1a78f2b3e018d9f05c0159) by [@zbeyens](https://github.com/zbeyens) –

  - Grow board notes with their text while keeping each note's stored size as its height floor, update bound arrows and hit tests to the grown height, preserve dragged heights on resize and drawn arrow ends when a note is removed, and measure static notes marked with `data-board-text` during `exportPicture` so exported notes and arrows draw whole.

- [`78e5525`](https://github.com/udecode/plate/commit/78e5525b3ada54bc21e20c29d5933ecc2c84a4cc) by [@zbeyens](https://github.com/zbeyens) –

  - Place each board shape's root in a `div` that carries the shape's box, stacking rank and drag offset, and make the root fill it. Read a shape's inline `left`, `top`, `width`, `height`, `z-index` or `translate`, and its `offsetLeft` and `offsetTop`, on the root's `parentElement`. A private `@layer board-shapes` style rule prepended to the root makes the wrapper take no press and restores `pointer-events: auto` on `[data-board-shape]` (set `inert` on an ancestor to disable pointer input on a board). The root keeps its `className`, marks and non-placement `style`, uses `box-sizing: border-box`, and ignores `all`, offsets, margins, `width`, `height`, `position` and grid placement or self-alignment keys from `style`.

- [`e63d5c7`](https://github.com/udecode/plate/commit/e63d5c77a1fcd7c446e9a39843b86e43b0c8f45c) by [@zbeyens](https://github.com/zbeyens) – Index DOCX export hosts once per render so comments and review revisions anchor inside rendered named roots without colon-delimited key collisions, fix multi-comment offset shifts on shared text nodes, paint review marks across every rendered copy of a shared named root without spanning v1 review bookmarks over foreign roots, and warn on `named-root` only for stored roots not rendered into the DOCX output.

- [`d0fc717`](https://github.com/udecode/plate/commit/d0fc7171ca593795319fdd92b6814f5e4dd5ef8e) by [@zbeyens](https://github.com/zbeyens) – Support multi-test field conditions (`{ all: FieldConditionTest[] }` and `{ any: FieldConditionTest[] }`) with three-valued evaluation shared by the fill view and `applyFieldValues`. Export `FieldConditionTest`, include other roles waited on by optional fields in `pending`, name the first waiting role in UTF-16 code-unit order in `waiting` refusals, map every test `ref` on paste, duplicate and table fill, compare condition lists in any order across named field groups, and allow `update` to repair broken rules one at a time while refusing newly introduced problems or loops.

  **Migration:**

  - **TypeScript callers:** `FieldCondition` is now a union of `FieldConditionTest`, `{ all: readonly FieldConditionTest[] }`, and `{ any: readonly FieldConditionTest[] }`. Narrow a condition (`'ref' in condition`, `'all' in condition`, or `'any' in condition`) before reading `ref`, `test`, or `value`.
  - **`pending` on optional fields:** `applyFieldValues` and `startFieldValues` now include any other role waited on by an unsubmitted role's optional field in `pending`, so existing templates where an optional field waits on another role return that role in `pending` until it submits.
  - **Reserved keys on legacy single-test conditions:** `all` and `any` are now reserved discriminators on `FieldCondition`. If a saved single-test document attached a custom extra key named `all` or `any`, rename that key before loading.
  - **Schema fingerprint (`validationVersion: 2`):** Widening the `condition` validator changes the derived schema fingerprint for editors using `BaseFieldPlugin` or `FieldPlugin`:
    - Apps with a named schema: bump `schema.version`, register the previous schema fingerprint, and return each document unchanged (after renaming any custom `all`/`any` key on legacy single tests).
    - Apps storing `{ document, schema }` envelopes on the default derived identity: reopen each document through `createEditor` and save it again.
    - Apps storing bare document JSON: no migration required unless a single test holds a custom `all`/`any` key.
    - Populated Yjs rooms: start a new room seeded with the converted document.

- [`c3f69d6`](https://github.com/udecode/plate/commit/c3f69d625b5dbece417a61d8aea2a3b85703684f) by [@zbeyens](https://github.com/zbeyens) – Add `read.conditionTargets(fieldId)` to `BaseFieldPlugin` to return the field ids in document order that a condition on `fieldId` may target without closing a loop, plus any field the condition already names. Check name-group condition conflicts without recursion so deep chains of named fields do not overflow the stack.

- [`b7b55b5`](https://github.com/udecode/plate/commit/b7b55b538bf4237488dc228dd1a4884a76549d83) by [@zbeyens](https://github.com/zbeyens) – Add the `multiple` field kind with optional `min` (`>= 2`) and `max` (`>= 1`) count bounds, `includes` and `not-includes` condition tests, order-insensitive comparison across name groups, `answer-conflict` and `startFieldValues`, comma-joined option labels in plain text and Word export, `data-field-min` and `data-field-max` HTML attributes (mapping imported `min=1` on `multiple` fields to `required: true`), and `{ kind: 'multiple', value?: readonly string[] }` in `readFieldAnswers`. Remove the unused `defaultValue` field property and `data-field-default-value` HTML attribute.

  **Migration:**

  - **Removed `defaultValue`:** Delete the `defaultValue` key (do not leave `defaultValue: undefined`) from every `field` node before loading documents under the closed schema or passing them to the field helpers. `applyFieldValues` and `startFieldValues` refuse a field carrying `defaultValue` as `malformed`, and `readFieldAnswers` and `fieldSubmission` silently skip malformed fields. Remove `defaultValue` from any `insert` or `update` call. Apps that store application defaults keep them outside the field schema or prefill with `startFieldValues`.
  - **TypeScript callers:** `FieldValue` now includes `readonly string[]`, `FieldKind` includes `'multiple'`, `FieldTest` includes `'includes'` and `'not-includes'`, and `FieldAnswer` includes `{ kind: 'multiple'; value?: readonly string[] }`. Note that `Array.isArray(value)` does not exclude `readonly string[]` from the false branch in TypeScript; narrow with `typeof value === 'object'` or a `value is readonly string[]` predicate where a scalar value is expected.
  - **Schema fingerprint:** Adding `'multiple'`, `min`, `max`, widening `value` (`validationVersion: 2`) and `condition` (`validationVersion: 3`), and removing `defaultValue` change the derived schema fingerprint for editors using `BaseFieldPlugin` or `FieldPlugin`:
    - Apps with a named schema: bump `schema.version`, register the previous schema fingerprint, and delete `defaultValue` from each `field` node in the migration step.
    - Apps storing `{ document, schema }` envelopes on the default derived identity: verify the previous fingerprint, delete `defaultValue` from each `field` node in `envelope.document`, open with `createEditor({ initialValue: migratedDocument, initialSelection: envelope.selection, plugins })`, and save a fresh envelope.
    - Apps storing bare document JSON: delete `defaultValue` from each `field` node before calling `createEditor`, `applyFieldValues`, `startFieldValues`, `fieldSubmission`, or `readFieldAnswers`.
    - Populated Yjs rooms: start a new room seeded with the migrated document.

- [`7b6db1c`](https://github.com/udecode/plate/commit/7b6db1c8ae9646f8463fc2973343e80270f37851) by [@zbeyens](https://github.com/zbeyens) – Scope footnote anchors, HTML serialization, and static rendering by content root, and omit fragment targets for unresolved named-root footnotes.

- [`3a8a547`](https://github.com/udecode/plate/commit/3a8a547f5051ef46bdbea9360149e13da61d3b5f) by [@zbeyens](https://github.com/zbeyens) – Keep ink marks attached to their words across edits elsewhere in the same paragraph and across line wraps with shape-aware reflow (`flow`, `box`, `span`, `rigid`), add `BaseInkPlugin.read.liveMarks()`, and support live-block passages (`InkPassage.block`) and `{ block, start, end }` ranges in `read.range` and `InkPlugin.api.images`.

- [`d77c7d1`](https://github.com/udecode/plate/commit/d77c7d130811bceae182c260b60337a8f949f3fd) by [@zbeyens](https://github.com/zbeyens) –

  - Add experimental digitized ink state on `BaseInkPlugin`: the `ink-digitized` record set, `tx.plugin(BaseInkPlugin).setDigitized(ids, value)` and `editor.plugin(BaseInkPlugin).read.shownMarks()`. Digitized marks stay saved without showing signs or deleted signs, leave with `remove`, and drop orphan digitized records on load.

- [`b792254`](https://github.com/udecode/plate/commit/b79225414f950beff240f0c85aab8149ebce6dbe) by [@zbeyens](https://github.com/zbeyens) –

  - Add experimental `editor.plugin(InkPlugin).api.images(passages, { maxSide })` (with `InkImagesOptions` and `InkPassageImages` types) to render `inkAlone` and `inkOnText` Canvas 2D PNGs, pixel mark boxes, and inline void text from the live view.

- [`6bed86f`](https://github.com/udecode/plate/commit/6bed86f7cc939a9ddbd1c9601c0d5b8ddea3ad30) by [@zbeyens](https://github.com/zbeyens) –

  - Add experimental `read.passages(ids)` and `read.range({ copy, start, end })` on `BaseInkPlugin` (with `InkPassage`, `InkPassageMark`, `InkPassageWord`, and `InkRangeInput` types) to read marked line passages and resolve saved copy character offsets to live ranges.

- [`f7e3f32`](https://github.com/udecode/plate/commit/f7e3f32bf609ca9ad6ffa8d2c2060d13e00ca5f3) by [@zbeyens](https://github.com/zbeyens) –

  - Update `InkPlugin` and `InkContent` placement, lasso, Backspace, and Delete to read shown marks via `read.shownMarks()`, skipping digitized marks on default passes and leaving faded digitized marks untouched by the eraser, Backspace, and Delete.
  - Add experimental `editor.plugin(InkPlugin).api.setShowDigitized(value)` (with `showDigitized` on `InkViewState` and optional `digitized` on `InkSign`) to show digitized marks faded over their words or as separate digitized signs and let the lasso pick them.

- [`f4f653b`](https://github.com/udecode/plate/commit/f4f653bab32f17bb8307350f1874e191187c9d08) by [@zbeyens](https://github.com/zbeyens) – Preserve another focused field's DOM selection when `NodeSelectionDrag` releases after a focus redirect or receives key events while unfocused

- [`7c07401`](https://github.com/udecode/plate/commit/7c07401a99c99ba5e1451da815cee05bc4b453ab) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `EditableProps`, `LeafNodeProps`, `TextNodeProps`, `RenderElementFn`, `RenderLeafFn` and `RenderTextFn`. Use `EditorContentProps` for `EditorContent` props, and write a plugin's `leafAttributes` and `textAttributes` callbacks inline, where Plate infers their props.
  - Type `context.editor` as Plate's `Editor` in every `EditorContent` handler that takes a context, such as `onKeyDown`, `onClick` and `onPaste`, and in the handler types, such as `EditableKeyDownHandler`. `scrollSelectionIntoView` gets Plate's `Editor` too. Export `EditablePointerSelectionEndHandler` from `platejs/react`.
  - Accept a plugin in `PluginPortal` and `BasePluginPortal`, as in `PluginPortal<typeof MyPlugin>`, distribute over unions of plugins, and keep an erased `PluginReference` portal's `schema` optional and kind-dependent.
  - Export `EditorReference`, type `useRootEditor` to return Plate's `Editor`, and refuse at compile time an `EditorRoot` `editor` typed as a non-editor value or a raw Plite editor or view. A generic component that passes its editor to `EditorRoot` constrains it, as in `<E extends EditorReference>`.
  - Remove `name` from `PluginDefinitionInput` and `BasePluginDefinitionInput`.
  - Refuse at compile time a `definePlugin` `schema` key other than `contentRoots`, `element`, `mark` and `properties`, including explicit unions containing Plite-only keys.

- [`1f7b27c`](https://github.com/udecode/plate/commit/1f7b27ced7f71a3f0684f9346dcba63a79cc7940) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `useAnnotationStore`, `useAnnotation`, `useAnnotations`, `UseAnnotationStoreOptions`, `Annotation*` re-exports, and unused `ViewSource*` (`ViewSourceOptions`, `ViewSourceStatus`, `ViewSourceError`, `ViewSourceErrorSink`, `ViewSourcePhase`) exports from `platejs/react`.
  - Export `CommentAttachmentChange` from `platejs/comments` as the payload type for `subscribeAttachments`.

  **Migration:** Replace `useAnnotation*` with `editor.anchor`, `commit.changed.anchors()`, and `DecorationSource`. Update `subscribeAttachments` listener types from `AnnotationChange` to `CommentAttachmentChange` from `platejs/comments`.

- [`82c983d`](https://github.com/udecode/plate/commit/82c983d464e0ea7f605923b9952c1739cc38cd54) by [@zbeyens](https://github.com/zbeyens) – Remove `ElementIdPlugin` and reserve `id` across every editor schema

  - `plitejs` schemas now refuse declaring an element `id` property (naming the reserved `id` key), and editor readers type returned elements with a required `id: string` while detached inputs (`ElementIn`, `InitialValue`) and element guards (`ElementApi.isElement`) keep `id` optional.
  - Removed `ElementIdPlugin`, its `generateId` option, `HtmlExportKit` / `HtmlExportSchemaKit`, and the internal `readElementById` helper; Markdown `<block id>`, Ink, HTML export, and document migrations now read core's reserved `id` directly.

- [`39fa61e`](https://github.com/udecode/plate/commit/39fa61e5662eddb51c3df1003ec7e9581bda7c7c) by [@zbeyens](https://github.com/zbeyens) – Remove unused `jotai`, `jotai-x`, `jotai-optics`, and `optics-ts` dependencies so apps using Jotai no longer install duplicate copies

- [`ffb8e06`](https://github.com/udecode/plate/commit/ffb8e065276f5c4bfd009012c8c3ce18fdcc7209) by [@zbeyens](https://github.com/zbeyens) –

  - Move render prop types off root `platejs`: import `RenderElementProps`, `RenderLeafProps`, `RenderTextProps`, `RenderTextHostProps`, and `RenderTextPieceProps` from `platejs/react`, and import `StaticRenderLeafProps`, `RenderStaticNodeWrapper`, `RenderStaticNodeWrapperFunction`, and `RenderStaticNodeWrapperProps` from `platejs/static`.
  - Pass `attributes` into `render.mark.textAttributes` callbacks during static HTML rendering, matching React rendering.

- [`cc06ae9`](https://github.com/udecode/plate/commit/cc06ae9a7abb2d61da2d951016cd121a5fcd38e5) by [@zbeyens](https://github.com/zbeyens) – Allow whole row, column and table format suggestions in Suggesting mode, preserve displayed column widths when copying across a pending column deletion, and keep merged cells, row moves, container edits around tables, and a second row, column, or format suggestion already visible to the writer refused up front.

- [`170132f`](https://github.com/udecode/plate/commit/170132f8b1a80e2284d33d06b1388432cfaa3a8c) by [@zbeyens](https://github.com/zbeyens) – Enforce zero-argument runtime guards on `useEditor()` and `useOptionalEditor()`, tighten `useCreateEditor()` typing, and rebind `useStateFieldValue` and `useSetStateField` to Plate's `useEditor()`.

  - `useEditor()` and `useOptionalEditor()` in `platejs/react` now throw when passed any argument (including `undefined`), matching `plitejs/react`.
  - Zero-argument `useCreateEditor()` now returns a non-null default editor and refuses caller-supplied generics without an options object.
  - `useStateFieldValue` and `useSetStateField` now resolve through Plate's `useEditor()`, so components under a passive `EditorProvider` read and update the provider's editor. Plate's `UseStateFieldValueOptions` omits `deferred` to match `useEditorState` and `useEditorSelector`.
  - Inside `<EditorContent readOnly>`, Plate's per-node render `readOnly` now reports `true`.

## 54.0.0-beta.6

### Patch Changes

- [`33eb625`](https://github.com/udecode/plate/commit/33eb62505f0512f99da91ed324bf3a92a018db5c) by [@zbeyens](https://github.com/zbeyens) –

  - Replace `useArrowPath` and its `BoardArrowPath` type in `platejs/board/react` with three components that draw an arrow inside its `BoardShape`. `BoardArrowPath` is an SVG `path` between the arrow's ends, `BoardArrowhead` is an SVG `g` that draws its children at the arrow's end, and `BoardArrowLabel` is a `div` centered on the arrow's middle. An arrow follows a moved, dragged or resized shape without a render. The components draw the straight arrow the board stores.

  **Migration:** Copy the `board` registry item again with all its files, because the static arrow draws the head that `board-styles` exports as `ARROW_HEAD`. In your own arrow renderer, remove the `useArrowPath(element)` call and its early return, then draw the path and head in an SVG and the label beside it. A press picks an arrow only when it lands on one of the arrow's elements, so keep a wide transparent path with `pointerEvents="stroke"`:

  ```tsx
  <BoardShape {...props}>
    <div className="absolute top-0 [left:0]" contentEditable={false}>
      <svg
        className="pointer-events-none overflow-visible"
        height={1}
        width={1}
      >
        <BoardArrowPath
          pointerEvents="stroke"
          stroke="transparent"
          strokeWidth={14}
        />
        <BoardArrowPath fill="none" stroke="currentColor" />
        <BoardArrowhead>
          <polygon fill="currentColor" points={ARROW_HEAD} />
        </BoardArrowhead>
      </svg>
    </div>
    <BoardArrowLabel>{props.children}</BoardArrowLabel>
  </BoardShape>
  ```

- [`9e5dcae`](https://github.com/udecode/plate/commit/9e5dcae01c83cf9396ec9c43a8a0c86133d62dbc) by [@zbeyens](https://github.com/zbeyens) –

  - Keep a comment thread unavailable when a letter in a new style is typed where its deleted text crossed a style change, instead of letting that letter join the thread.

- [`13f3456`](https://github.com/udecode/plate/commit/13f3456fc30e683a2e7fa400f537219900a39075) by [@zbeyens](https://github.com/zbeyens) –

  - Add `fieldSubmission` and `readFieldAnswers` to `platejs/field`. `fieldSubmission(template, role, values, options?)` builds one role's submission from a record keyed by field name, so an app sends its own data without mapping names to ids. `readFieldAnswers(document, options?)` reads a saved document's answers back by role and name. Each answer is a `FieldAnswer` whose `kind` narrows its `value`, or one that names the problem `answer-conflict` or `name-conflict`.
  - Add `startFieldValues(template, submissions, start, options?)` to `platejs/field`. It replays the roles that already submitted, as `applyFieldValues` does, and returns the filled document a role starts from, with each value `start` gives written on its field and on every other field of its name. A field `start` leaves out starts blank, even one with a default, and so does a field that skips or waits on a role that has not submitted. The person who fills keeps, changes or clears each starting value and submits it as their own answer. A `start` that gives one name two values is refused as `answer-conflict`.

- [`3fa7e45`](https://github.com/udecode/plate/commit/3fa7e458bcb68446ee4421114b8e4ed031149c72) by [@zbeyens](https://github.com/zbeyens) –

  - Add an optional `name` to fields. A name is a text that is not empty, has no space at either end, and holds no control character, line or paragraph separator or lone surrogate. Loading, `insert`, `update` and a raw write refuse any other name, and `applyFieldValues` refuses a template that holds one as `invalid-template` with problem `malformed`. HTML writes it as `data-field-name`, Markdown as a `name` attribute, and both drop a name the rule refuses while keeping the field. A paste, a duplicate and a table fill keep the name and give the copy a new `fieldId`. Word export drops it with the other settings, and its warning now reads "Word keeps each field answer and drops its name and settings."
  - Add `name-conflict` and `answer-conflict` to `FieldProblem`, which `read.field` and `read.fields` report. Fields of one role that share a name must share their kind, their options' values and their condition. Each field of a name whose fields differ reads `name-conflict`, and the same name in two roles never conflicts. Each field of a name whose fields hold different stored values reads `answer-conflict`, so an empty text and no value differ. A copied `field` component that maps every `FieldProblem` needs both keys.
  - `applyFieldValues` refuses a template whose fields of one role and name differ in settings as `invalid-template` with problem `name-conflict`. Once a role's submission applies, it refuses each name of that role whose fields hold different answers as `{ code: 'answer-conflict', fieldIds, name, role }`, with every field of the name in document order, unless the submission already refused a field of the name as `invalid-value`, `wrong-role`, `skipped` or `waiting`. A name whose required field the submission left out still gets `answer-conflict` beside `missing-required`.
  - Every `applyFieldValues` refusal that names a field also carries that field's `name` when it has one: `invalid-template`, `invalid-value`, `missing-required`, `skipped`, `waiting` and `wrong-role`. Code that switches over `FieldRefusal` and reads `fieldId` in a default branch needs an `answer-conflict` case, which has `fieldIds` instead.
  - `update` writes a `value`, a cleared one included, to every field of the role that shares the field's name, in the same commit and the same undo step, unless the name reads `name-conflict`. No other setting reaches the other fields.
  - Adding `name` changes the schema fingerprint of every editor with the field plugin.

  **Migration:** A saved document holds no names, so it fills by `fieldId` as before. What to change depends on how the app saves:

  - With a named schema, bump `schema.version`, record the old fingerprint under `sourceFingerprints`, and add a migration step that returns the document unchanged.
  - If the app's own schema declared a `name` property on fields, remove that declaration. Its migration step moves each stored value to a key of the app's own, or keeps it only where the app means one answer per name and the value passes the name rule.
  - With the default derived identity and saved `{ document, schema }` envelopes, the editor refuses the old envelope because its fingerprint no longer matches. Check that the stored fingerprint is the one the editor produced before this change, then open the document with its selection and save it again:

    ```ts
    const editor = createEditor({
      initialSelection: envelope.selection,
      initialValue: envelope.document,
      plugins,
    });
    ```

    Name the schema from then on, as the editor guide's Schema identity section advises.

  - An app that saves the bare document changes nothing.
  - A populated Yjs room keeps the schema identity it was created with, so an editor with this version cannot join it. Convert the room's document, seed a new room with it, and move every writer to the new room.

- [`d4459c6`](https://github.com/udecode/plate/commit/d4459c65e9556a9c082cfb4997da760b9a9409a5) by [@zbeyens](https://github.com/zbeyens) –

  - Add the eraser to `platejs/ink/react`. `setTool({ size, type: 'erase' })` removes each mark whose painted ink the eraser's path touches. One contact's removals undo as one step unless another edit, local or remote, lands between them. `InkTool` is now a union, so code that reads `tool.brush` checks `tool.type === 'draw'` first.

- [`386eb10`](https://github.com/udecode/plate/commit/386eb106088a769eb68486aa241748c844114ffe) by [@zbeyens](https://github.com/zbeyens) –

  - Add the lasso to `platejs/ink/react`. `setTool({ type: 'lasso' })` draws a loop that picks the marks with more than half their samples inside it, and its press focuses the Editable so the keys reach the pick. While the lasso is on, Backspace or Delete removes the picked marks in one undo step and Escape clears the pick. Keys with Alt, Control or Meta, input method keys and the repeats of a held key leave the pick alone. Any other tool and hiding ink clear the pick. An eraser or lasso contact now ends when its primary button lifts while another button stays down.

- [`e7e7ac4`](https://github.com/udecode/plate/commit/e7e7ac4f72e10b64991d863374d0a83475b29d8d) by [@zbeyens](https://github.com/zbeyens) –

  - In `platejs/ink/react`, changing the Draw tool, hiding ink or turning the view read-only now ends the current pen or eraser contact at once, and a pen stroke that ends this way saves nothing more. Turning the view read-only turns the tool off, even when it turns back in the same batch. While ink is hidden, every press reaches the content. The pen and the eraser read the layer's position at each sample, so a removal that moves the layer leaves the next sample on the ink under the pointer. `setTool` returns false and keeps the current tool for a `size` that is not a finite number above 0, a brush `opacity` that is not a number above 0 and at most 1, or a brush `color` that is not a non-empty string.

- [`0274644`](https://github.com/udecode/plate/commit/0274644f3fbfcef7555711eb693fd055ed698f34) by [@zbeyens](https://github.com/zbeyens) –

  - In `platejs/ink`, a mark drawn on a mention, or on another inline void, now shows its changed sign once that void is swapped for a different one or its properties change, instead of staying on the new one. A void's id and review marks don't count, so a mark on a suggested mention stays live when the suggestion is accepted. A mark saved before this change on a block that holds an inline void shows that sign too, because its saved copy has no record of the voids.

- [`257320a`](https://github.com/udecode/plate/commit/257320aaba502b009feb4250b19dad6b0cc062d1) by [@zbeyens](https://github.com/zbeyens) –

  - Type the node a `match` callback receives in a plugin's `tx.nodes.set` as `Element` instead of `any`.

- [`ca52412`](https://github.com/udecode/plate/commit/ca52412f9df5b99ad82996fb3a0ab7dc5971fdd4) by [@felixfeng33](https://github.com/felixfeng33) – Paint each suggestion author in one color: `data-editor-authored-color` now holds the palette slot of the author whose change an element paints, and `suggestionColorOf` takes an author id

## 54.0.0-beta.5

### Patch Changes

- [`dee395d`](https://github.com/udecode/plate/commit/dee395d68e25980340ce470257e16c1d37486ac5) by [@zbeyens](https://github.com/zbeyens) –

  - Move a comment thread with its text when a drag moves all of that text, and back again on undo. A drag of part of the text leaves the thread on the part that stays. Undoing a drag and the thread's creation, then redoing both, puts the thread back on its text.

- [`dca432b`](https://github.com/udecode/plate/commit/dca432b402ecaf554b5e662415c3966788e8051e) by [@zbeyens](https://github.com/zbeyens) –

  - Add `fillsField(field, value)` to `platejs/field` to check whether a value fills a field. `required`, the `filled` and `blank` conditions and the refusal of an answer on a skipped field all use it. A checkbox fills only when ticked. A text or signature answer needs a character other than whitespace. Any other field needs a value of its kind.

- [`d2af1ef`](https://github.com/udecode/plate/commit/d2af1efb9783ba40aa5d8ef856eeb42c9c462368) by [@zbeyens](https://github.com/zbeyens) –

  - Fix the ink layer holding the outline of each removed pen mark in memory while undo history can still restore that mark

- [`4081ba8`](https://github.com/udecode/plate/commit/4081ba8baae622b170ea68fb3666a43753947942) by [@zbeyens](https://github.com/zbeyens) –
  - Fix Markdown copied from VS Code pasting as a Markdown code block; it now pastes as headings, lists and marks
  - Paste code copied from VS Code as a code block at the caret, replacing an empty block, instead of after the current block
  - Paste text copied from a plain-text file in VS Code as plain text instead of a code block

## 54.0.0-beta.4

### Patch Changes

- [`3a568a1`](https://github.com/udecode/plate/commit/3a568a1a718270551a0585ee86b0c2d8e2145272) by [@sin6626](https://github.com/sin6626) –

  - Fix `BlockPlaceholderPlugin` drawing its placeholder on top of the editor `placeholder` when the editor holds only an empty list item. Only the editor placeholder shows there now, and an editor without a `placeholder` still shows the block placeholder on that item.

- [`df47a83`](https://github.com/udecode/plate/commit/df47a83b35087f809937f4f1e8a203160c618e1b) by [@zbeyens](https://github.com/zbeyens) –

  - Add `exportPicture({ format, kit })` to `useBoardActions()` in `platejs/board/react`. It draws the board, or the selected shapes and frames, as a PNG or an SVG with the static plugins in `kit`, which may be a promise such as a dynamic import. It resolves `null` when there is nothing to draw, and rejects when the board is not on the page.
  - Add the `BoardPicture`, `BoardPictureOptions` and `BoardPictureWarning` types. A picture's warnings name each image it could not read and each shape it could not draw, and say when a font could not be embedded or a large PNG was scaled down.

- [`6016f0d`](https://github.com/udecode/plate/commit/6016f0da5257dc6752e84cc43e51e7e96b73b0dc) by [@zbeyens](https://github.com/zbeyens) –

  - Fix a comment thread whose text was deleted still reading as attached over nothing. Its range now reads `status: 'unavailable'` until its text comes back, such as through undo, and `idsAt` no longer answers it at the spot where its text was.
  - Refuse to create, send or publish a thread over a range that covers no letter and no embedded item, as for a draft whose selected text was deleted before it was sent. Starting a draft over such a range between two blocks takes the first block.
  - Load a saved thread whose range covers nothing as unavailable.
  - Notify attachment listeners when a thread's text is deleted or comes back, even when its range keeps the same points, and answer `pendingRange()` with `null` once the pending draft's text is deleted.

- [`a752fda`](https://github.com/udecode/plate/commit/a752fda73b80e58a116dee1133fa586596d45b3b) by [@zbeyens](https://github.com/zbeyens) – Report a `lossy-content` diagnostic with the table's path when a review DOCX export includes a table that holds a pending row, column or table format change, also when the export returns the retained source file unchanged. Word's revisions cannot carry that change, so the default `lossPolicy: 'reject'` refuses the export. Pass `lossPolicy: 'allow'` to export the file with the warning.

- [`7428002`](https://github.com/udecode/plate/commit/74280028c1c3a0840d2ea5f983104206e85c6a5a) by [@zbeyens](https://github.com/zbeyens) – Fix `EditorRoot`'s `readOnly` letting a write through an `EditorContent` in the render that sets it. A write from a removed control's cleanup in that render now throws, also when the render removes, hides or suspends the `EditorContent`. An `EditorContent` with `readOnly={false}` stays writable.

- [`a8d490e`](https://github.com/udecode/plate/commit/a8d490eeddc3031ceea145693201a55ed46fc18d) by [@zbeyens](https://github.com/zbeyens) –

  - Accept `at: { id }` in node reads and transforms, including those that select by plugin, such as `editor.read.nodes.block({ at: { id }, type: BaseParagraphPlugin })`, and in the `insert` of date, mention, inline equation, field and footnote.
  - Remove `ElementIdPlugin`'s `read.entry(id)` and the `ElementIdEntry` type.

  **Migration:** Use `editor.read.nodes.byId(id)`. It returns `{ key, node, path, root? }`, or `null` instead of `undefined` when no element holds the id.

- [`c16a73c`](https://github.com/udecode/plate/commit/c16a73c0c5c24de614973e4d84f0c0f5f2743d78) by [@zbeyens](https://github.com/zbeyens) –

  - Add `read.submission(role)` to the field plugin. It returns a `FieldSubmission`, `{ role, values }`, with the `value` of each of that role's fields keyed by `fieldId`. A field with no `value` is left out.
  - Add `applyFieldValues(template, submissions, options?)` to `platejs/field`. It checks each role's submission against an empty template, in the order the roles submitted, and returns a `FieldApplyResult`: the filled document, the roles that still have to submit as `pending`, or the refusals as `FieldRefusal` objects. A required checkbox counts as answered only when it is ticked. Pass a renamed field type as `options.type`.

- [`a29e09a`](https://github.com/udecode/plate/commit/a29e09abe74b974301a09e51070f065c1e99227c) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Markdown export writing document text that a CommonMark or GFM reader runs as HTML or reads as a script link, such as a tag in a details summary, in an equation's TeX or at the start of a footnote. Plate reads the exported file back as the same document.
  - Fix copying part of a code block writing its raw text into `text/markdown`. The copied code is now escaped Markdown text.

- [`828f500`](https://github.com/udecode/plate/commit/828f50035cbbfa158cb2412064a5f8268df7ba16) by [@zbeyens](https://github.com/zbeyens) –

  - Add `RawHtmlPlugin` to `platejs/markdown`. Installed beside `MarkdownPlugin`, it keeps a Markdown file's raw HTML, such as a README's centered header, and HTML comments on lines of their own. Export writes that HTML back when it passes a check of tags, attributes and URLs, and otherwise writes it escaped with a `markdown-unsafe-content` warning.
  - Keep raw HTML as plain text when `MarkdownPlugin`'s `plainMarks`, or a `serialize` call's, names `rawHtml`.
  - Drop a 53.x document's saved `rawHtml` in `migrateV54` where no plugin declares it, as `migrateV54` drops `ai`.
  - Refuse a 53.x document in `migrateV54` when a pending suggestion changes `ai` and no plugin declares `ai`, instead of opening a suggestion that loses the mark when accepted.

- [`3106db0`](https://github.com/udecode/plate/commit/3106db0d824bb0fa3334aa68f7a5e87e5668a909) by [@zbeyens](https://github.com/zbeyens) –

  - Add follow-up paste rules. A `defineInputRule` rule with `target: 'insertData'`, `resolve` and `followUp` runs `followUp` after a local paste that history saved, as its own undo step on the view that pasted.
  - Add `key` to an input rule's `editor`, which returns a node's stable key, as `editor.key` does.
  - Add `MediaEmbedRules.autoEmbed({ variant: 'paste' })` to `platejs/media`. A YouTube, Vimeo, Dailymotion, Youku, Coub or X link pasted alone on an empty paragraph becomes a media embed above that paragraph, and one undo gives the link back.

- [`64c3257`](https://github.com/udecode/plate/commit/64c32576914dc34edf9a3225da8bdc177bb50df8) by [@zbeyens](https://github.com/zbeyens) –

  - Run a `useEditorSelector` selector again when its editor shows a different review preview, so hooks built on it, such as `useFieldRead`, show what the preview shows.
  - Fix `renderStaticHtml` with a `document` option throwing while the editor shows a review preview.

- [`efacbf4`](https://github.com/udecode/plate/commit/efacbf43e864eace35725522795e62665067b7b7) by [@zbeyens](https://github.com/zbeyens) – Give each column its own width while a suggested column insertion or deletion waits. `api.table.columnWidths` and `read.table.cell` show a struck column at its old width and an inserted one at its new width. Column edges do not resize until the suggestion is decided, and `api.table.createResize` throws a `RangeError` for one; row edges still resize.

## 54.0.0-beta.3

### Patch Changes

- [`24651f9`](https://github.com/udecode/plate/commit/24651f9a8b2b18aa4c688372f5439939140c77d2) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Backspace or Delete that empties a heading turning it into a paragraph. The empty heading stays, and the next Backspace turns it into a paragraph.
  - Fix Turn into Quote, the blockquote shortcut and `editor.plugin(BlockquotePlugin).update.wrap()` putting each selected block in its own blockquote. Adjacent selected blocks now share one blockquote.

- [`c28d5ad`](https://github.com/udecode/plate/commit/c28d5adcbac04d8bc5866e9556f2089fef3620e3) by [@zbeyens](https://github.com/zbeyens) –

  - Fix the AI menu's first edit suggestion replacing the old selected text, and leaving stray characters, when you typed inside the selection after sending the request

- [`5716f93`](https://github.com/udecode/plate/commit/5716f93ccf30dd1cbefc9d523947ca7bcb7716b8) by [@zbeyens](https://github.com/zbeyens) –

  - Keep `AIChatPlugin`'s preview and pending proposal when a transaction guard refuses its write. `accept`, `insertBelow` and `replaceSelection` close the session only once their write commits.
  - Return `{ status: 'invalid' }` from `hide`, `reset`, `show`, `submit` and `reload`, and keep the session, when a guard refuses discarding the pending proposal.
  - Keep a streamed proposal when a guard refuses a chunk, and add the next chunk to the same undo step.

- [`0fe05e3`](https://github.com/udecode/plate/commit/0fe05e37d756fc10b2a2465de1fb823b64e4a876) by [@zbeyens](https://github.com/zbeyens) –

  - Paste text or a link onto a focused board to add it as a selected note at the pointer, or at the view's center when the pointer is off the board. One undo removes it.
  - Paste or drop picture files onto a board to upload them as image shapes, in a row centered on the pointer or the drop point.
  - Upload the file of a picture copied from a web page when its link does not load, so the picture still lands on the board.
  - Add `upload(files)` to `useBoardActions()` to upload picture files, such as ones from a toolbar's file picker. Read `takesPictureFiles` through `useBoardView` to disable that button on a board that takes no picture files.
  - Add `fitsAfter(key)` to the upload plugin's API to ask whether another file's placeholder fits after an upload placeholder, such as before a file picker opens for several files.

- [`75b505a`](https://github.com/udecode/plate/commit/75b505a6a29c0e91cfdf08b2a65b126dd5a5cc2c) by [@zbeyens](https://github.com/zbeyens) –

  - Fix board pen lines, geo shapes and notes whose type an app renames through `schema.override`. They now draw, erase, take the toolbar's styles and get announced like shapes of the default type.

- [`83517ee`](https://github.com/udecode/plate/commit/83517ee62917c69f51a3c71da24629295e06862b) by [@zbeyens](https://github.com/zbeyens) –

  - Add `read.board.strokePath(id)`, which returns the SVG path a board draws for a pen line, or `null` when `id` names no pen line. It needs no mounted board.
  - Move `BoardStrokePath` from `platejs/board/react` to `platejs/board`. Import it from `platejs/board`.

- [`972c50f`](https://github.com/udecode/plate/commit/972c50f6006c6681013def2d1d5b43e807e019a2) by [@zbeyens](https://github.com/zbeyens) –

  - Add a `caret` plugin slot, rendered after the Editable, for UI that follows the caret. Inside it, `useEditor()` and the `editableRef` prop answer for the view that holds the caret, such as a board note, so a floating toolbar in this slot follows the caret into the note.
  - Remove `EditorSelectionView` and the `useSelectionView` hook from `platejs/react`.

  **Migration:** Drop the `<EditorSelectionView>` wrapper. Move UI that used it inside an editing area, such as a floating toolbar, from `afterEditable` to the `caret` slot:

  ```tsx
  const FloatingToolbarPlugin = definePlugin('floatingToolbar', {
    slots: { caret: () => <FloatingToolbar /> },
  });
  ```

- [`f7fa388`](https://github.com/udecode/plate/commit/f7fa388cfbdc2cf18d132c8f71e6074d2174dc7c) by [@zbeyens](https://github.com/zbeyens) –

  - Keep a code fence's info string after its language, such as `title="a.ts" {3-5}`, as the code block's `meta` through Markdown and HTML import and export

- [`eff0999`](https://github.com/udecode/plate/commit/eff0999e8ba281964882aa5f776c7fc04d0f68c1) by [@zbeyens](https://github.com/zbeyens) –

  - Fix a CodeMirror code block dropping the next keystroke, paste, cut or drop when the editor resets its text during an input method composition, such as after a refused edit or a collaborator's change.
  - Keep a CodeMirror code block's caret where the editor puts it when the editor resets its text.
  - Fix a CodeMirror code block turning into a paragraph in WebKit browsers when an input method empties it.

- [`9d460d1`](https://github.com/udecode/plate/commit/9d460d1776362a155e087a674fcdca24bd5c6021) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Enter in the empty last body line of an open Details moving the caret into the block after it. Enter now adds an empty paragraph right after the Details and puts the caret there.

- [`8883a26`](https://github.com/udecode/plate/commit/8883a26aa151182dc884f24a9818ff1c3f2e5272) by [@zbeyens](https://github.com/zbeyens) –

  - Report `condition-loop` on each field of a loop of conditions, such as A naming B while B names A, and refuse an `update` whose condition would close one.
  - Refuse a `fieldId` in the settings of `insert` or the patch of `update`.
  - Check a condition that names its own field against the kind the same `update` sets.
  - List the page's fields in `read.fields()` from a board note's view, in reading order.

- [`839996e`](https://github.com/udecode/plate/commit/839996e5e21a0309f9c079602d03d8a9c0faece4) by [@zbeyens](https://github.com/zbeyens) –

  - Add `fillRole` to `BaseFieldPlugin`'s state. While it is set, the editor refuses every local change except a fitting or cleared value on that role's fields, and undo or redo returns `blocked` at a step that changed anything else.
  - Start a new undo step when a field write's role differs from the step before it, so a fill never shares an undo step with an author's edit.
  - Refuse the whole update instead of throwing when, while a fill role is set, `update` names a field that no longer exists or a value that no longer fits it.

- [`5c0aff5`](https://github.com/udecode/plate/commit/5c0aff5d261697b1e237946af31fc5230ad72247) by [@zbeyens](https://github.com/zbeyens) – Add `editor.plugin(BaseHeadingPlugin).read.canSetLevel(level)`, which answers whether `setLevel(level)` can apply to every selected block. A menu can disable a heading level the caret's parent cannot hold.

- [`868638a`](https://github.com/udecode/plate/commit/868638ac2fe89fc0d7988d0e53db2cda6245c9a5) by [@zbeyens](https://github.com/zbeyens) – Fix a hydration mismatch in a control that reads `useEditorFocused()` and hydrates after its editor took focus, such as a toolbar behind `Suspense` beside an `EditorContent` with `autoFocus`

- [`7a0e402`](https://github.com/udecode/plate/commit/7a0e402a17374c80d3c16537a6c2988ffb28949f) by [@zbeyens](https://github.com/zbeyens) – Replace `InkLayer` with `InkContent`, which mounts as the ink plugin's `wrapContent` slot. In development, it throws when anything sits between the Editable and the ink layer, such as a toolbar the layer would cover.

  **Migration:** Replace the `wrapContent` slot that rendered `<InkLayer sign={Sign} />` after its children with `wrapContent: (props) => <InkContent {...props} sign={Sign} />`.

- [`405fd82`](https://github.com/udecode/plate/commit/405fd82c363be236baba67a96033653dd735683b) by [@zbeyens](https://github.com/zbeyens) – Keep a pen mark's sign where its block stood when the block is deleted while the mark is being drawn, here or by a collaborator, however many other edits come before the mark saves

- [`0938c3d`](https://github.com/udecode/plate/commit/0938c3d8da13cf94bf8e7bcee15731b73f0ca2a2) by [@zbeyens](https://github.com/zbeyens) – Save pen marks in a packed format about half the size. Marks saved by 54.0.0-beta.2 still read, but an app still on 54.0.0-beta.2 shows none of the marks this version saves

- [`dffae16`](https://github.com/udecode/plate/commit/dffae16cdf7e17595560985bbbca0982b69e5ecd) by [@zbeyens](https://github.com/zbeyens) – Fix ink marks left off their words after a style change moves the words without resizing the paragraph. Marks now place again a quarter second after the last edit, layout change or scroll

- [`7bc3175`](https://github.com/udecode/plate/commit/7bc3175013df3e0a08e41c5852c3014dcea1043f) by [@zbeyens](https://github.com/zbeyens) – Speed up typing, drawing, scrolling and deleting many marked blocks in documents with many ink marks. `read.marks()` keeps each unchanged mark's object between reads.

- [`6d7c412`](https://github.com/udecode/plate/commit/6d7c41251cab3bd08f73fc5a1f40372c7cd238a8) by [@zbeyens](https://github.com/zbeyens) – Leave out the ink paragraph snapshots no mark points at when an editor opens a saved document, so a removed mark's words leave the file at its next save. Snapshots saved by 54.0.0-beta.2 stay, so an app still on beta.2 can undo back to its own marks.

- [`78987a9`](https://github.com/udecode/plate/commit/78987a92e20e96972625f5e3a81af7a182fc1ee5) by [@zbeyens](https://github.com/zbeyens) –

  - Keep a Markdown file's leading YAML or TOML front matter. `editor.api.markdown.parse` stores it at `meta['markdown.frontmatter']` instead of reading it as a rule and a heading, `serialize` writes it back first, and `getMarkdownFrontmatter` from `platejs/markdown` reads it
  - Fail `serialize` under the reject policy with `markdown-frontmatter-omitted` when it cannot write the stored front matter back. Under `lossPolicy: 'allow'` it writes the file without the block and warns
  - Start a serialized file with a line ending when its body would otherwise read back as front matter, such as two `---` rules

- [`2ad50b0`](https://github.com/udecode/plate/commit/2ad50b014c94356114aa2e42c399bedac192ccf9) by [@zbeyens](https://github.com/zbeyens) –

  - Style an unclosed bold, italic or strikethrough run in a `partial` `parse`, `parseSlice` or `parseInline` preview as it will read once it closes, and hide up to three trailing `*`, `_`, `~` or `\` characters until the next chunk decides them. A later chunk can take back styling a preview showed

- [`824887f`](https://github.com/udecode/plate/commit/824887fff62da30e8297a1d15eef8ee39e9f8c0e) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Markdown that read back differently after a save: code spans with line endings or edge spaces, emphasis around a link, nested emphasis, a bare URL right after text and an empty list item before a nested ordered list
  - Fix streamed Markdown parses that missed a link definition inside a quote or a list item

- [`a1af219`](https://github.com/udecode/plate/commit/a1af219edc003dcbced0eeedb205f92c55616e4b) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `parseSlice` with `previous` returning a different preview than a fresh parse for streamed Markdown that holds, among others, no-break spaces in a blank line, a math block opened with more than two dollars, a link definition with an escaped bracket, a byte order mark or a lone CR line ending

- [`9fc3e9a`](https://github.com/udecode/plate/commit/9fc3e9a4ac72ae81db336ef4642da2306729dbd7) by [@zbeyens](https://github.com/zbeyens) –

  - Make `useEditor()` outside every editing area of an `EditorRoot`, such as in a fixed toolbar, return the editor of the root that holds the caret. A toolbar command such as `editor.plugin(BoldPlugin).update.toggle()` then changes a board's note while the caret is in it. With nothing selected it returns the editor of the primary root. `useEditorSelector`, `useEditorReadOnly`, `useEditorFocused` and the other hooks that read that editor follow it too, and a component whose selected value stays equal no longer renders when the caret moves.
  - Make `useEditorHistory()` with no `editor` or `root` undo and redo the editor `useEditor()` returns. It no longer needs an `EditorRoot` around it.
  - Make `useModelEditor()` under `EditorController` return the document editor of the `EditorRoot` used last, where it threw.

  **Migration:** A lock set through the editor that `useEditor()` returns outside every editing area refuses the commands sent through that editor and no longer locks an `EditorContent`. To lock one `EditorContent`, call `useEditor()` inside its `EditorContainer`:

  ```tsx
  function Lock() {
    const editor = useEditor();

    return (
      <button onClick={() => setEditorReadOnly(editor, true)}>Lock</button>
    );
  }

  <EditorRoot editor={editor}>
    <EditorContainer>
      <Lock />
      <EditorContent />
    </EditorContainer>
  </EditorRoot>;
  ```

- [`038a7bc`](https://github.com/udecode/plate/commit/038a7bcf7fdf9fbb9ebcd6367017a86fbb168554) by [@zbeyens](https://github.com/zbeyens) – Give each tile of a table paste, and each cell of a table fill, its own copy of an element another element references, such as a field. Each copy gets a new id, and each copied reference names the copy in its own tile or cell.

- [`9b218c9`](https://github.com/udecode/plate/commit/9b218c9cb6c60809c4f6de75f51b4c6e2df3f682) by [@zbeyens](https://github.com/zbeyens) –

  - Add `admit` and `fill` to the upload plugin's update API. A plugin with its own insert, such as one that wraps each file's placeholder in a container, checks a batch with `admit`, inserts the placeholders it returns and gives each file its placeholder with `fill`.

- [`0db21cf`](https://github.com/udecode/plate/commit/0db21cf93a87eb3fc1ed40d4c2723cefd4f9f669) by [@zbeyens](https://github.com/zbeyens) –
  - Report an unsupported file type first when a file of another kind is picked for an upload placeholder, before the size and configuration checks.
  - Fix an upload placeholder's submit sending its file twice, losing it or sending an older file when its transaction spec replays, another commit or a Cancel comes first, or a newer submit overtakes it.

## 54.0.0-beta.2

### Major Changes

- [`b50ef8e`](https://github.com/udecode/plate/commit/b50ef8e37d3f81bcc14d606c4588a2f3f02c501b) by [@zbeyens](https://github.com/zbeyens) – Release the Plate v2 beta, a rewrite of Plate v53 that is not a drop-in upgrade.

  - The `@platejs/*` feature packages, such as `@platejs/table` and `@platejs/ai`, are now part of `platejs`, so install `platejs` alone.
  - The editor runs on `plitejs` instead of Slate.

## 53.2.1

### Patch Changes

- Updated `@platejs/core`, `@platejs/utils`.

## 53.1.2

### Patch Changes

- Updated `@platejs/core`, `@platejs/utils`.

## 53.0.7

### Patch Changes

- Updated `@platejs/core`, `@platejs/slate`, `@platejs/utils`.

## 53.0.6

### Patch Changes

- Updated `@platejs/core`, `@platejs/utils`.

## 53.0.5

### Patch Changes

- Updated `@platejs/core`, `@platejs/slate`, `@platejs/utils`.

## 53.0.3

### Patch Changes

- Updated `@platejs/utils`.

## 53.0.0

## 52.3.21

### Patch Changes

- Updated `@platejs/core`, `@platejs/slate`, `@platejs/utils`.

## 52.3.16

### Patch Changes

- Updated `@platejs/core`, `@platejs/utils`.

## 52.3.11

### Patch Changes

- [`4af5ea4`](https://github.com/udecode/plate/commit/4af5ea4298c0d15f813edd6322bb99cf0a8aaf85) by [@zbeyens](https://github.com/zbeyens) – Use compatible internal dependency ranges so `platejs` can resolve the current `@platejs/*` package graph without nested stale installs.

## 52.3.9

## 52.3.4

### Patch Changes

- [#4857](https://github.com/udecode/plate/pull/4857) by [@zbeyens](https://github.com/zbeyens) –
  - Update internal `@platejs/*` and `@udecode/*` dependency ranges to workspace references.

## 52.3.3

## 52.3.2

## 52.0.17

## 52.0.15

## 52.0.11

### Patch Changes

- [#4784](https://github.com/udecode/plate/pull/4784) by [@zbeyens](https://github.com/zbeyens) –
  - Fixed "Cannot find module 'react/compiler-runtime'" error for React 18 users

## 52.0.10

## 52.0.8

## 52.0.1

### Patch Changes

- [#4750](https://github.com/udecode/plate/pull/4750) by [@zbeyens](https://github.com/zbeyens) – Add React Compiler support.

## 52.0.0

### Major Changes

- [#4747](https://github.com/udecode/plate/pull/4747) by [@zbeyens](https://github.com/zbeyens) – ESM-only

## 51.1.3

## 51.1.2

### Patch Changes

- [#4732](https://github.com/udecode/plate/pull/4732) by [@zbeyens](https://github.com/zbeyens) – Format code with Biome

## 51.0.0

## 50.3.9

## 50.3.8

## 50.3.7

## 49.2.21

## 49.2.12

## 49.2.11

## 49.2.9

## 49.2.8

## 49.2.6

## 49.2.5

## 49.2.4

## 49.2.3

## 49.1.13

## 49.1.5

## 49.1.4

## 49.1.3

## 49.1.2

## 49.0.19

## 49.0.18

## 49.0.16

## 49.0.15

## 49.0.14

## 49.0.13

## 49.0.11

## 49.0.10

## 49.0.9

## 49.0.6

## 49.0.5

## 49.0.4

## 49.0.3

## 49.0.2

## 49.0.0

### Major Changes

- [#4327](https://github.com/udecode/plate/pull/4327) by [@zbeyens](https://github.com/zbeyens) –
  - Renamed package to `platejs`:
    - Replace all `@udecode/plate/react` with `platejs/react`
    - Replace all `'@udecode/plate'` with `'platejs'`

# @udecode/plate

## 48.0.5

## 48.0.3

## 48.0.1

## 48.0.0

## 47.3.1

## 47.2.7

## 47.2.3

## 47.1.1

## 46.0.10

## 46.0.9

## 46.0.4

## 46.0.2

## 45.0.9

## 45.0.8

## 45.0.7

## 45.0.6

## 45.0.5

## 45.0.2

## 45.0.1

## 44.0.7

## 44.0.1

## 44.0.0

## 43.0.5

## 43.0.4

## 43.0.2

## 43.0.0

## 42.2.5

## 42.2.2

## 42.1.2

## 42.1.1

## 42.0.6

## 42.0.5

## 42.0.4

## 42.0.3

## 42.0.1

## 42.0.0

### Major Changes

- [#3920](https://github.com/udecode/plate/pull/3920) by [@zbeyens](https://github.com/zbeyens) – **This package is now the new common package**, so all plugin packages are being removed. **Migration**:

  - Add the following dependencies:

  ```json
  "@udecode/plate-alignment": "42.0.0",
  "@udecode/plate-autoformat": "42.0.0",
  "@udecode/plate-basic-elements": "42.0.0",
  "@udecode/plate-basic-marks": "42.0.0",
  "@udecode/plate-block-quote": "42.0.0",
  "@udecode/plate-break": "42.0.0",
  "@udecode/plate-code-block": "42.0.0",
  "@udecode/plate-combobox": "42.0.0",
  "@udecode/plate-comments": "42.0.0",
  "@udecode/plate-csv": "42.0.0",
  "@udecode/plate-diff": "42.0.0",
  "@udecode/plate-docx": "42.0.0",
  "@udecode/plate-find-replace": "42.0.0",
  "@udecode/plate-floating": "42.0.0",
  "@udecode/plate-font": "42.0.0",
  "@udecode/plate-heading": "42.0.0",
  "@udecode/plate-highlight": "42.0.0",
  "@udecode/plate-horizontal-rule": "42.0.0",
  "@udecode/plate-indent": "42.0.0",
  "@udecode/plate-indent-list": "42.0.0",
  "@udecode/plate-kbd": "42.0.0",
  "@udecode/plate-layout": "42.0.0",
  "@udecode/plate-line-height": "42.0.0",
  "@udecode/plate-link": "42.0.0",
  "@udecode/plate-list": "42.0.0",
  "@udecode/plate-markdown": "42.0.0",
  "@udecode/plate-media": "42.0.0",
  "@udecode/plate-mention": "42.0.0",
  "@udecode/plate-node-id": "42.0.0",
  "@udecode/plate-normalizers": "42.0.0",
  "@udecode/plate-reset-node": "42.0.0",
  "@udecode/plate-resizable": "42.0.0",
  "@udecode/plate-select": "42.0.0",
  "@udecode/plate-selection": "42.0.0",
  "@udecode/plate-slash-command": "42.0.0",
  "@udecode/plate-suggestion": "42.0.0",
  "@udecode/plate-tabbable": "42.0.0",
  "@udecode/plate-table": "42.0.0",
  "@udecode/plate-toggle": "42.0.0",
  "@udecode/plate-trailing-block": "42.0.0"
  ```

  - Either replace all `@udecode/plate` imports with the individual package imports, or export the following in a new file (e.g. `src/plate.ts`):

  ```ts
  export * from '@udecode/plate-alignment';
  export * from '@udecode/plate-autoformat';
  export * from '@udecode/plate-basic-elements';
  export * from '@udecode/plate-basic-marks';
  export * from '@udecode/plate-block-quote';
  export * from '@udecode/plate-break';
  export * from '@udecode/plate-code-block';
  export * from '@udecode/plate-combobox';
  export * from '@udecode/plate-comments';
  export * from '@udecode/plate-diff';
  export * from '@udecode/plate-find-replace';
  export * from '@udecode/plate-font';
  export * from '@udecode/plate-heading';
  export * from '@udecode/plate-highlight';
  export * from '@udecode/plate-horizontal-rule';
  export * from '@udecode/plate-indent';
  export * from '@udecode/plate-indent-list';
  export * from '@udecode/plate-kbd';
  export * from '@udecode/plate-layout';
  export * from '@udecode/plate-line-height';
  export * from '@udecode/plate-link';
  export * from '@udecode/plate-list';
  export * from '@udecode/plate-media';
  export * from '@udecode/plate-mention';
  export * from '@udecode/plate-node-id';
  export * from '@udecode/plate-normalizers';
  export * from '@udecode/plate-reset-node';
  export * from '@udecode/plate-select';
  export * from '@udecode/plate-csv';
  export * from '@udecode/plate-docx';
  export * from '@udecode/plate-markdown';
  export * from '@udecode/plate-slash-command';
  export * from '@udecode/plate-suggestion';
  export * from '@udecode/plate-tabbable';
  export * from '@udecode/plate-table';
  export * from '@udecode/plate-toggle';
  export * from '@udecode/plate-trailing-block';
  export * from '@udecode/plate-alignment/react';
  export * from '@udecode/plate-autoformat/react';
  export * from '@udecode/plate-basic-elements/react';
  export * from '@udecode/plate-basic-marks/react';
  export * from '@udecode/plate-block-quote/react';
  export * from '@udecode/plate-break/react';
  export * from '@udecode/plate-code-block/react';
  export * from '@udecode/plate-combobox/react';
  export * from '@udecode/plate-comments/react';
  export * from '@udecode/plate-floating';
  export * from '@udecode/plate-font/react';
  export * from '@udecode/plate-heading/react';
  export * from '@udecode/plate-highlight/react';
  export * from '@udecode/plate-layout/react';
  export * from '@udecode/plate-slash-command/react';
  export * from '@udecode/plate-indent/react';
  export * from '@udecode/plate-indent-list/react';
  export * from '@udecode/plate-kbd/react';
  export * from '@udecode/plate-line-height/react';
  export * from '@udecode/plate-link/react';
  export * from '@udecode/plate-list/react';
  export * from '@udecode/plate-media/react';
  export * from '@udecode/plate-reset-node/react';
  export * from '@udecode/plate-selection';
  export * from '@udecode/plate-suggestion/react';
  export * from '@udecode/plate-tabbable/react';
  export * from '@udecode/plate-table/react';
  export * from '@udecode/plate-toggle/react';
  export * from '@udecode/plate-resizable';
  ```

  - Replace all `'@udecode/plate'` and `'@udecode/plate/react'` with `'@/plate'` in your codebase.

# @udecode/plate-common (< 42.0.0)

## 42.0.0

### Major Changes

- [#3920](https://github.com/udecode/plate/pull/3920) by [@zbeyens](https://github.com/zbeyens) – This package is now deprecated and will be renamed to `@udecode/plate`. Migration:

  - Remove `@udecode/plate-common` and install `@udecode/plate`
  - Replace all `'@udecode/plate-common'` with `'@udecode/plate'`,

## 37.0.0

### Major Changes

- [#3420](https://github.com/udecode/plate/pull/3420) by [@zbeyens](https://github.com/zbeyens) –
  - Split build into `@udecode/plate-common` and `@udecode/plate-common/react`.
  - NEW `/react` exports `@udecode/react-hotkeys`

## 33.0.4

### Patch Changes

- [#3199](https://github.com/udecode/plate/pull/3199) by [@zbeyens](https://github.com/zbeyens) – Fix `PlateElementProps` type

## 29.0.0

### Minor Changes

- [#2829](https://github.com/udecode/plate/pull/2829) by [@zbeyens](https://github.com/zbeyens) –
  - re-export `@udecode/react-utils`

### Patch Changes

- [#2829](https://github.com/udecode/plate/pull/2829) by [@zbeyens](https://github.com/zbeyens) –
  - Fix import from RSC

## 24.4.0

### Minor Changes

- [#2675](https://github.com/udecode/plate/pull/2675) by [@zbeyens](https://github.com/zbeyens) – Support slate-react 0.99.0
