# plite

## 54.0.0-beta.99

## 54.0.0-beta.98

### Patch Changes

- [`70399fe`](https://github.com/udecode/plate/commit/70399fe39e237849b60f988aea4912ecf3eb2fae) by [@zbeyens](https://github.com/zbeyens) – Return `false` from `isHotkey` and guard DOM `keydown` handling when a browser event omits `event.key`, such as iPadOS Safari Apple Pencil Scribble.

## 54.0.0-beta.97

## 54.0.0-beta.96

## 54.0.0-beta.95

### Patch Changes

- [`e45129b`](https://github.com/udecode/plate/commit/e45129b98328b91f2a6714061bd2af1d5791141c) by [@zbeyens](https://github.com/zbeyens) – Return `status: 'invalid'` instead of throwing when `authored.decide` receives a change or group entry without a string `id`.

## 54.0.0-beta.94

## 54.0.0-beta.93

### Patch Changes

- [`2975938`](https://github.com/udecode/plate/commit/2975938e1bab72d75790b5eb076fbff3b5a8f17d) by [@zbeyens](https://github.com/zbeyens) – Preserve pending deferred DOM focus requests across React StrictMode unmount and remount while initial React islands finish mounting

## 54.0.0-beta.92

### Patch Changes

- [`ecdc689`](https://github.com/udecode/plate/commit/ecdc6899991c6dcba44d0ef3c938254c11976cc9) by [@zbeyens](https://github.com/zbeyens) – Preserve live marked text nodes in place during native typing and restore DOM selection when a text leaf rebuilds

- [`2d9ac26`](https://github.com/udecode/plate/commit/2d9ac265acdf8e832ba94e94f03800fbfa53b736) by [@zbeyens](https://github.com/zbeyens) –

  - Register full DOM capabilities imperatively from React entrypoints so tree-shaking bundlers do not fall back to lean plain-text clipboard on `createEditorView`
  - Preserve `NodeSelection` when a child registers a `selectionPolicy: 'skip'` DOM coverage boundary

- [`3147e6a`](https://github.com/udecode/plate/commit/3147e6a14aa80c59b35c6bfd3b1e411e028aa815) by [@zbeyens](https://github.com/zbeyens) – Fix duplicate DOM characters when committing IME text at the end of an inline link in Chromium

- [`90c8af4`](https://github.com/udecode/plate/commit/90c8af417c497fa016f4606ffee6917c53b61802) by [@zbeyens](https://github.com/zbeyens) – Allow draggable inline-void widgets registered with `useForeignSurface` to start drag sessions and accept drops while keeping nested editors, block-void controls, and inner text inputs isolated.

- [`61c81af`](https://github.com/udecode/plate/commit/61c81af62dc3f2a52a1ef39bf712f1f57931c3f5) by [@zbeyens](https://github.com/zbeyens) – Keep `EditableBlockFlow` DOM node maps marked dirty until pending React islands finish mounting and aligning

## 54.0.0-beta.91

## 54.0.0-beta.90

## 54.0.0-beta.89

## 54.0.0-beta.88

## 54.0.0-beta.87

### Patch Changes

- [`0027fb9`](https://github.com/udecode/plate/commit/0027fb913b105bc507098bdb70ad7f43d0f8b0f8) by [@zbeyens](https://github.com/zbeyens) – Fix WebKit and iOS Safari IME composition breaking when typing over an expanded selection so committed text enters the editor model and Undo stays enabled

## 54.0.0-beta.86

### Patch Changes

- [`481a30a`](https://github.com/udecode/plate/commit/481a30a52444e8cc6b676cd4169794820ddde3a1) by [@zbeyens](https://github.com/zbeyens) –
  - Preserve viewport scroll position when exiting an intersecting foreign surface on `Escape` or selecting an intersecting tall block void

## 54.0.0-beta.85

## 54.0.0-beta.84

## 54.0.0-beta.83

### Patch Changes

- [`24a7756`](https://github.com/udecode/plate/commit/24a77564c956d70ebb39b7afa7d80a3c0a57f59b) by [@zbeyens](https://github.com/zbeyens) – Apply model-level `pageBreakBefore`, `keepWithNext`, `keepLinesTogether`, `columnBreakBefore`, and `columnSpan` hints from `PageFlowSource` during virtualized pagination layout so unmounted blocks paginate accurately before scrolling.

## 54.0.0-beta.82

## 54.0.0-beta.81

### Patch Changes

- [`fc923ba`](https://github.com/udecode/plate/commit/fc923ba7c7f4a73f863ff99da5fb98845a6fceb7) by [@zbeyens](https://github.com/zbeyens) – Block partial authored decisions that temporarily exceed a container's maximum child count on pending sibling or container changes instead of rejecting them as invalid

## 54.0.0-beta.80

## 54.0.0-beta.79

## 54.0.0-beta.78

### Patch Changes

- [`b4c203a`](https://github.com/udecode/plate/commit/b4c203ae74633bec54c699f83e36a498379bcadc) by [@zbeyens](https://github.com/zbeyens) – Preserve whole-word and whole-number token boundaries when generating inline text diff sections in `plitejs/diff`.

- [`93e7e42`](https://github.com/udecode/plate/commit/93e7e420d9a88eeec96dad08dff20808be4ed67d) by [@zbeyens](https://github.com/zbeyens) – Fix Android Gboard `Control+Z` chord rollback at history `maxDepth`, prevent dropped edits during dirty DOM node-map commits, and guard vanished-path diff flushes while preserving pending marks.

- [`045b50b`](https://github.com/udecode/plate/commit/045b50bce2aa75523022b80e4d7c2f25d27e39cd) by [@zbeyens](https://github.com/zbeyens) – Preserve concurrent paragraph-start split bias on merge undo across sync server and client rebases.

- [`1eb7c86`](https://github.com/udecode/plate/commit/1eb7c86457ffe1d23866eaf1d55d74567ad3a15a) by [@zbeyens](https://github.com/zbeyens) – Fix mobile soft-keyboard caret reveal missing the first viewport shrink in `resizes-content` mode

## 54.0.0-beta.77

## 54.0.0-beta.76

### Patch Changes

- [`90cad6a`](https://github.com/udecode/plate/commit/90cad6a67109173bde700dcde4b162577a2cd32f) by [@zbeyens](https://github.com/zbeyens) –

  - Fix blank-area clicks between multiple editors under `hydrateRoot(document)` in React Editable

- [`deae3af`](https://github.com/udecode/plate/commit/deae3af9c003acd73b61b021d317a1035e572d6d) by [@zbeyens](https://github.com/zbeyens) –
  - Fix `EditorLens` views over `authored` previews (`accepted` and `proposed`) so reads, visibility checks, cross-view coordinate translation, and reactive index selectors stay in sync with the active preview lane
  - Fix combined `elements.where` and `text.mask` lens coordinate mapping, lifting, and range confinement across nested blocks, merged text leaves, and multi-stage composed lenses
  - Fix `can()` dry-run cache isolation, `stateFields: 'passthrough'` commit delivery, and Editable cross-document projected-drag cleanup and shrunk `visualViewport` reveal

## 54.0.0-beta.75

### Patch Changes

- [`5240f78`](https://github.com/udecode/plate/commit/5240f780d58f5290997915cad1fd460868875f3e) by [@zbeyens](https://github.com/zbeyens) – Deliver `Editable` `onKeyDown` handlers in read-only mode (both on focused roots and via a selection-scoped document listener when the DOM selection sits inside a non-focusable read-only root) without focus-stealing caret repair, and expose `editor.read.view.isBlocksReadOnly()` on `EditorStateViewApi`.

## 54.0.0-beta.74

### Patch Changes

- [`1b620a3`](https://github.com/udecode/plate/commit/1b620a380450b687fc3cebe0816311e2be60795e) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `editorCommands.transposeCharacter` losing leaf marks or throwing an invalid selection error when transposing a whole non-first formatted text leaf.

- [`22269ff`](https://github.com/udecode/plate/commit/22269ffe1f7ec947d018ca4cd5e6f49cb655d248) by [@zbeyens](https://github.com/zbeyens) –
  - Preserve rebound node-key notifications when applying prepared transaction specs and prevent stale node-key lookups across lanes
  - Fix node-identity rollback on invalid keys and mid-update failures
  - Stop unattached `useElementSelected()` calls from subscribing to unrelated editor commits
  - Keep `usePath` equality callback stable across parent re-renders when using inline selectors

## 54.0.0-beta.73

## 54.0.0-beta.72

## 54.0.0-beta.71

## 54.0.0-beta.70

### Patch Changes

- [`1121ede`](https://github.com/udecode/plate/commit/1121ede59eeeb6d7074f86db66641ac44a2ddd61) by [@zbeyens](https://github.com/zbeyens) – Allow CSS custom properties in `DecorationAttributes.style` and strip outer decoration wrapper `style` attributes during DOM clipboard cleanup.

## 54.0.0-beta.69

### Patch Changes

- [`9b659bf`](https://github.com/udecode/plate/commit/9b659bfcd1da387f42e128c3cc4e4dee1f96ef6d) by [@zbeyens](https://github.com/zbeyens) – Scroll inner scrollable ancestors against `visualViewport` before panning the visual viewport when the document shell cannot scroll vertically.

## 54.0.0-beta.68

## 54.0.0-beta.67

### Patch Changes

- [`9ca62b6`](https://github.com/udecode/plate/commit/9ca62b6b81d49c5104e6e6c8bbcc9069b5752f82) by [@zbeyens](https://github.com/zbeyens) –
  - Fix `isPersistedDocument` to accept explicit `selection.marks: undefined` (matching `SelectionApi.isText` and `createEditor`) while rejecting `undefined` entries inside `selection.marks`.

## 54.0.0-beta.66

### Patch Changes

- [`0b323e9`](https://github.com/udecode/plate/commit/0b323e97936e32d61ccba780e1d74070e866d66e) by [@zbeyens](https://github.com/zbeyens) –

  - Add `linearHistory` to `plitejs/history` for lightweight linear undo/redo on top of the opt-in editor kernel
  - Add zero-React `mountEditor`, `createToroidalSlotView`, `createHighlightDecorationDriver`, and opt-in DOM capability plugins (`domFull`, `domDrag`, `domCoverage`, `domGeometry`, `domClipboard`) to `plitejs/dom`

- [`3d0bf0d`](https://github.com/udecode/plate/commit/3d0bf0d334facdc540b844f91e9e07261c872bca) by [@zbeyens](https://github.com/zbeyens) – Remove the erroneous `@__NO_SIDE_EFFECTS__` annotation from `installKernelCapability` so production builds retain core kernel capability registrations (including history transaction guards, anchors, authored view updates, and lens sessions).

- [`d51cd68`](https://github.com/udecode/plate/commit/d51cd683a6de113522813fd31cafaf3a16c86025) by [@zbeyens](https://github.com/zbeyens) –
  - Export `isPersistedDocument` to validate canonical `PersistedDocument` envelope structure, schema identity, selection, and document containers fail-closed.
  - Widen `WorkspaceCreateDocOptions.initialValue` to accept `PersistedDocument` and fence named-schema live and evicted workspace checkpoints against cross-schema restores.
  - Validate WeakMap-attached document records in `assertNoDroppedInputRecords` and fail closed (`corrupt-schema-identity`) on malformed persisted SQL sync `schema_identity` rows.

## 54.0.0-beta.65

### Patch Changes

- [`ade8bfb`](https://github.com/udecode/plate/commit/ade8bfb7c7ce8f4b726445c72afd82064ed01fbe) by [@zbeyens](https://github.com/zbeyens) – Fix transaction cancellation rollback, lens root confinement, expired lens transaction writes, passthrough lens `getField`, hoisted container `tx.value.replace`, and duplicate refusal notifications.

## 54.0.0-beta.64

## 54.0.0-beta.63

### Patch Changes

- [`b6185f2`](https://github.com/udecode/plate/commit/b6185f242b1d0c39e1c3126f8e3ffee391ad4cad) by [@zbeyens](https://github.com/zbeyens) –
  - Fix warm schema compilation, rebind, and blueprint caches to re-run custom property/record-field default and content-prefix validators, distinguish explicit `defineEditorSchema` `closedLocalWrites` and JSON default array ordering in cache keys, isolate `VALIDATED_BY_SCHEMA` across editors with custom validators while preserving same-editor reconfigures, reject `counter` descriptors in `readEditorSchemaContract`, and include `exclusiveGroupIds` and `closedLocalWrites` in `createCompiledEditorSchemaDelta`.

## 54.0.0-beta.62

### Patch Changes

- [`a4ea7a0`](https://github.com/udecode/plate/commit/a4ea7a002dab767ed640fbfc2f7bdcee6c0878cb) by [@zbeyens](https://github.com/zbeyens) –
  - Preserve table grid structure during selective undo, workspace undo, and workspace sync rebases, and guard v4 step inversion and mixed-coordinate rebases against invalid element coordinates

## 54.0.0-beta.61

### Patch Changes

- [`eacb837`](https://github.com/udecode/plate/commit/eacb83722d24274af8aa57d6116b3a89dabe8204) by [@zbeyens](https://github.com/zbeyens) –
  - Fix `History.isHistory` and cross-root history step retargeting for `GridCellSelection`, `MultiRangeSelection`, and `RecordSelection`.
  - Preserve named roots and strip illegal expanded insertion marks when resolving initial or replaced snapshot selections.
  - Scope explicit `state.selection.grid(selection)` reads to the current root instead of the active selection root.
  - Prevent `unhangRange`, collapsed `positions`, and character fast paths from landing inside opaque unknown elements while preserving `read.text.string` visibility.
  - Keep blurred DOM-frozen writable editables from writing DOM selections while preserving read-only surface writes.

## 54.0.0-beta.60

### Patch Changes

- [`4e5840f`](https://github.com/udecode/plate/commit/4e5840fa4d3b94f6751a40077c0ca697551d1c41) by [@zbeyens](https://github.com/zbeyens) – Preserve inline marks when pasting HTML into an empty paragraph in documents containing tracked suggestions

- [`401e960`](https://github.com/udecode/plate/commit/401e960b9fa1ed1df74dd89a0527cb21becaba03) by [@zbeyens](https://github.com/zbeyens) –

  - Add Chromium all-zero collapsed-caret `DOMRect` fallback on blank lines and beside inline chips when scrolling into view or preserving reading position across container resize

- [`8f2dafe`](https://github.com/udecode/plate/commit/8f2dafe478e27f8dac3e0e76233e32545276a979) by [@zbeyens](https://github.com/zbeyens) – Add host-keyed `usePageBox` (`PageBox`, `PageBoxMargins`, `PliteUsePageBoxOptions`) to `plitejs/pagination/react` with one shared observer registration per editable host, cached ancestor clip/trap classification (zero `getComputedStyle` on scroll), and O(log N) visible-page binary search; harden `normalizePageMargins` to clamp negative/non-finite inputs and remove scroll-time full-document block scans.

## 54.0.0-beta.59

### Patch Changes

- [`f5d6de8`](https://github.com/udecode/plate/commit/f5d6de8e6a23ab99f13749d35de693d9a86049ee) by [@zbeyens](https://github.com/zbeyens) – Use a `^3.2.3` range for `csstype` and allow `diff-match-patch-ts` v1 and v2 as optional peers to prevent duplicate type installs and npm `ERESOLVE` conflicts.

## 54.0.0-beta.58

## 54.0.0-beta.57

## 54.0.0-beta.56

## 54.0.0-beta.55

### Patch Changes

- [`7b5131b`](https://github.com/udecode/plate/commit/7b5131b834cd507a8fe6537ab0fe8eed8ab80818) by [@zbeyens](https://github.com/zbeyens) – Use word-level semantic diffing when building text sections in `compare()` so `comparison.change` matches `comparison.changes[].effects` across Unified and Split views without merging nearby edits or splitting modified tokens mid-word.

## 54.0.0-beta.54

## 54.0.0-beta.53

### Patch Changes

- [`e4652ee`](https://github.com/udecode/plate/commit/e4652ee349419de9e094ed335222dfec3ae0c2aa) by [@zbeyens](https://github.com/zbeyens) – Support structured rate-limit retry hints (`{ retryAfterMs }` and HTTP `Retry-After`), `{ token, expiresAt }` reuse, and in-flight token coalescing in `webSocketTransport` (`SyncTokenResult`) so transient HTTP `429`/`503` token responses back off cleanly without reconnect storms.

## 54.0.0-beta.52

### Patch Changes

- [`bb9e6e1`](https://github.com/udecode/plate/commit/bb9e6e1d1cae4fa9161ebaeba504821cfa4252c3) by [@zbeyens](https://github.com/zbeyens) –
  - Update `HistoryJSON` serialization format to version 9 using canonical V4 change steps without legacy positional replay fields.
  - Fix inline `join_nodes` undo data loss after history restore, shared-state redo register stability, workspace undo immutable record rebasing, and set-valued property preservation across rebases.

## 54.0.0-beta.51

### Patch Changes

- [`081ca3d`](https://github.com/udecode/plate/commit/081ca3d718ac5ca1592ef5a762e36b90841f1b64) by [@zbeyens](https://github.com/zbeyens) –
  - Unify cross-page retained mounts and hidden-root reveal through `HistoryCoordinator` `ensureMounted(key, { direction, entry, root? })` with two-press reveal semantics.
  - Route focused secondary-root `<EditorContent root={...} />` editables through their enclosing bound `HistoryCoordinator` while keeping standalone `createEditorView(editor, { root })` views confined.
  - Unlock `useEditorHistory` availability when the coordinator can reveal a hidden root, fall through unmatched or non-writable `EditorFrame` shortcuts, and forward `scopeKey` on recorded coordinator actions.

## 54.0.0-beta.50

## 54.0.0-beta.49

## 54.0.0-beta.48

### Patch Changes

- [`2f2449e`](https://github.com/udecode/plate/commit/2f2449eaa0fa4138536fda6664093696792269a6) by [@zbeyens](https://github.com/zbeyens) –
  - Fix long-paragraph text diffs (>256 units) so existing characters never align onto `authored: insert` marks or collapse past edit distance 1024
  - Fix pending element ID fills in `setNode`, lazy inverse register overrides, and deferred V4 replay slice resolution

## 54.0.0-beta.47

### Patch Changes

- [`e389259`](https://github.com/udecode/plate/commit/e389259de3b964cc1d4e12be6183a67e0fe7f882) by [@felixfeng33](https://github.com/felixfeng33) – Fix block drop indicator jumping to outer table or column group edges when dragging across table cell or column horizontal padding

- [`da6ce85`](https://github.com/udecode/plate/commit/da6ce85770bcae300ca8669ef81a22f0639c9ff5) by [@zbeyens](https://github.com/zbeyens) –
  - Enforce coordinator view confinement across sensitivity lenses, named-root views, propose-only views, and frozen snapshots in both `<EditorRoot>` context and editable keyboard dispatch.
  - Reference-count duplicate `HistoryCoordinator.attach` handles symmetrically and cancel queued or in-flight `scopeKey` actions on `clear(key)`.
  - Filter retained record sets in `settledParts` when `rest` is absent and preserve carry metadata during selective replay.

## 54.0.0-beta.46

## 54.0.0-beta.45

### Patch Changes

- [`0b77287`](https://github.com/udecode/plate/commit/0b77287d1b89bc061707f8c1db4159ad4588bfdb) by [@zbeyens](https://github.com/zbeyens) –

  - Fix mounted-view focus retries after real updates and document-editor `blur()` across multi-copy boards

- [`68a0ed5`](https://github.com/udecode/plate/commit/68a0ed568736272c181bfaaae613a5fe43dcb828) by [@zbeyens](https://github.com/zbeyens) –
  - Fix range lifting on views combining an authored preview with an `EditorLens` so lifted ranges project against the preview document instead of the stored document
  - Fix `decide()` outcome recording when a whole-removed node also carries an Editing-moved standing insertion

## 54.0.0-beta.44

### Patch Changes

- [`c8765f7`](https://github.com/udecode/plate/commit/c8765f71878a869334c4930927eac5afcbc98e46) by [@zbeyens](https://github.com/zbeyens) – Support `unknownRecords` tolerance and projection in `assertDocument`, `compare`, `createEditorView`, and `createEditor` so read-only snapshot loading and document diffs handle undeclared non-`authored-*` record sets without failing schema validation.

## 54.0.0-beta.43

### Patch Changes

- [`e76b633`](https://github.com/udecode/plate/commit/e76b633dca235988ef7d5532783666be4ef1db9f) by [@zbeyens](https://github.com/zbeyens) – Publish `non-writable` refusal payloads on refused native Cut, non-writable IME cancellations, and blocked non-writable moves

## 54.0.0-beta.42

### Patch Changes

- [`8cc5d9b`](https://github.com/udecode/plate/commit/8cc5d9b4bb49838eeafcdfef35b9a8439e71742d) by [@zbeyens](https://github.com/zbeyens) –

  - Add `useRangeGeometry` hook to `plitejs/react` for custom reactive range geometry backed by the shared range geometry owner.
  - Fix `measureRangeAnchors` and `useRangeAnchorGeometry` so collapsed zero-width carets with non-zero line height report `visible: true` inside bounded viewports.

- [`6a51754`](https://github.com/udecode/plate/commit/6a517546afe0b0ab0ff4538358b6ba6bf4b6fb32) by [@zbeyens](https://github.com/zbeyens) – Fix `SyncServer` room wake promotion for pre-v5 `v4:` rooms across additive deploys, pre-compaction v5 `wireContract` rows, and `SYNC_RULES` upgrades while failing closed on unrecognized `wire_contract` payloads

## 54.0.0-beta.41

### Patch Changes

- [`7c4a09c`](https://github.com/udecode/plate/commit/7c4a09c5ef2b3e1fecc5ca389b200ff13faa48f2) by [@zbeyens](https://github.com/zbeyens) – Unify `plitejs/pagination` into one edge-safe layout authority and placement engine, decompose `plitejs/pagination/react` into modular files, remove unused line-break decoration and float surfaces, and fix multi-column, section-transition, footnote deferral, lens caret caching, and `ResizeObserver` pagination bugs.

  **Migration:** Remove references to `createPaginationLineBreakDecorations`, `PageLineBox`, `PageLineBreak`, `PageFlowFloat`, `PagePlacedFloat`, `PageFloatPlacement`, `PageBlockFloatHint`, `PaginationRenderFloatProps`, `renderFloat`, and multi-page `footnoteSpill` fields (`continuedFromPrev`, `continuedOnNext`, `lineRange`).

- [`7b9ed79`](https://github.com/udecode/plate/commit/7b9ed79a445d69e265be0bbcb0b44bdc4c8e95aa) by [@natamox](https://github.com/natamox) – Isolate Android Gboard `Control+Z` IME edits inside the editor runtime so repeated `Control+Z` past an empty undo stack never restores undone text, and default inline-void element attributes to `contentEditable: false` so Android typing after an inline void does not duplicate the first letter.

- [`f210f06`](https://github.com/udecode/plate/commit/f210f06649af959ab4777c35e2ffd4ae5a9c2855) by [@zbeyens](https://github.com/zbeyens) – Classify fluid-table column-width seeding during 1x1 cell splits as a single `'split'` grid suggestion

- [`e6778d7`](https://github.com/udecode/plate/commit/e6778d7e196f7fe40efa250906ec33291a83c94a) by [@zbeyens](https://github.com/zbeyens) – Add LIFO focus-promoted scope stacking, ShadowRoot claim isolation, and declarative `data-editor-history` markers to `useGlobalHistoryShortcuts`, and cascade skipped session steps with immutable companion records uniformly.

- [`dd4ef56`](https://github.com/udecode/plate/commit/dd4ef5608a92c16bbada94e6093fcf7ad7315049) by [@zbeyens](https://github.com/zbeyens) – Add `createHistoryCoordinator` (`plitejs/history`) for chronological undo/redo across mounted editors and workspace actions with action coalescing (`mergeKey`/`mergeWindowMs`), scoped action interleaving (`scopeKey`), held key-repeat pauses at workspace action and retained-page boundaries, optional `ensureMounted` cross-page handoff (`'revealed'` status), and in-memory cross-mount history retention that rebases across remote edits; add `target?: GlobalHistoryTarget | null` and `beforeinput` (`historyUndo`/`historyRedo`, widening `GlobalHistoryShortcutContext.event` to `InputEvent | KeyboardEvent`) to `useGlobalHistoryShortcuts`; and make `useEditorHistory` delegate unfiltered primary-editor controls (including retained cross-page availability) to an attached coordinator.

- [`805131a`](https://github.com/udecode/plate/commit/805131aedbf0bfcd0d966882d1bde4f45c33b432) by [@zbeyens](https://github.com/zbeyens) – Isolate pure interface chunks and defer lens host registration until lens creation to shrink `plitejs/outline` and subpath bundles

- [`aa06fd1`](https://github.com/udecode/plate/commit/aa06fd19daa4a841be8618a7ac219acb240c9b5f) by [@zbeyens](https://github.com/zbeyens) – Release settled `firstWrite` reaction references in history recording so evicted session step payloads can be garbage collected.

- [`f101f57`](https://github.com/udecode/plate/commit/f101f578f570753f8488113acc85e06e9add1b19) by [@zbeyens](https://github.com/zbeyens) – Fix V4 step extraction misaligning authored insertions that share boundary characters with replaced text, preventing false `grant` refusals on suggest-mode proposals.

- [`e34babf`](https://github.com/udecode/plate/commit/e34babfa07ff2886496c8265a523e611e56d341f) by [@zbeyens](https://github.com/zbeyens) – Break four internal runtime import cycles across `interfaces/element` and `interfaces/node`, `core/change/v4/rebase` and `resolve-batch`, `core/transaction-values` and `core/value-codec`, and `react/editable/input-state` and `unread-press`.

- [`442b59c`](https://github.com/udecode/plate/commit/442b59c9037c989bb92239b835aabb07c1b6197d) by [@zbeyens](https://github.com/zbeyens) –

  - Remove internal-only `plitejs/interchange` exports (`INTERCHANGE_AUTHORED_KEY`, `INTERCHANGE_AUTHORED_RECORD_SETS`, `INTERCHANGE_MATHML_ELEMENTS`, `INTERCHANGE_UNSAFE_TAGS`, `DEFAULT_INTERCHANGE_LIMITS`, `filterAndValidateAuthoredRecords`, `nodesHaveAuthoredMarks`, `stripAuthoredMarksFromNodes`, `validateAuthoredMembers`, `resolveInterchangeLimits`, `trimInterchangeWhitespace`, `decodeCssEscapes`, `findClosingCssQuote`, `serializeInlineCssDeclarations`, and `ResolvedInterchangeLimits`).
  - Fix `plitejs/interchange` `maxDepth` off-by-one on leaf elements, HTML comment breakout edge cases, `hr` `id` downcast, text-only dropped-bag diagnostics, named-root authored stripping, and text-mark class merging.

- [`abc4ba0`](https://github.com/udecode/plate/commit/abc4ba0a8e009c3a00e61d3146b0a235b95a79e4) by [@zbeyens](https://github.com/zbeyens) – Isolate pure DOM and hotkey helpers (`leaf-dom`) from the core editor DOM runtime chunk so consumers importing `isHotkey`, `usesAppleDOMHotkeys`, `closestShadowAware`, or `ariaKeyShortcuts` avoid pulling the core editor runtime.

- [`bd4ea7f`](https://github.com/udecode/plate/commit/bd4ea7fa51fab277cb38cc7d7f078b0e8f0554a5) by [@zbeyens](https://github.com/zbeyens) – Expose page top and bottom margin dimensions on `[data-editor-page-surface="true"]` for cross-page overlay clipping.

- [`3897c2a`](https://github.com/udecode/plate/commit/3897c2ad8bbd5eb87313e1480e4c76cb04f78862) by [@zbeyens](https://github.com/zbeyens) – Fix mounted pagination residual correction to accumulate running deltas across page breaks instead of overshooting downstream breaks and oscillating on long documents.

- [`98b836a`](https://github.com/udecode/plate/commit/98b836aeea162e015364d94f476787f505762398) by [@zbeyens](https://github.com/zbeyens) – Replace bidirectional `schemaLenses` with capability-subset sync (`SYNC_PROTOCOL = 5`), closed-local `unknown: 'preserve'`, and opaque unknown rendering:

  - Remove `SchemaLensError`, `composeSchemaLenses`, `convertValue`, `defaultField`, `defineSchemaLens`, `defineSchemaLensGraph`, `invertSchemaLens`, `isSchemaLens`, `isSchemaLensGraph`, `renameElement`, `renameField`, `renameRecordSet`, `translateContentSliceWithSchemaLens`, `translateDocumentChangeWithSchemaLens`, `translateDocumentWithSchemaLens`, `wrapNode`, `SyncSchemaBoundary`, `SyncServerOptions.schemaLenses`, `LocalOplogOptions.schemaLenses`, and `InterchangePipelineOptions.schemaLens`.
  - Keep `EditorSchemaUnknownPolicy` at `'reject' | 'preserve'`, closing local writes on complete schemas with `unknown: 'preserve'` while preserving unknown blocks, parent-context unknown inlines, unknown properties, and remote non-`authored-*` record patches as opaque unknowns (`open?: true` on `SchemaContentGroupRule`).
  - Add `renderUnknownElement` on `EditorRoot` and `EditorContent` (`RenderUnknownElementProps`) to render unknown elements as non-editable opaque fallbacks (`contentEditable={false}`), blocking local interior edits and local deletes, undo-deletes, or copies on unknown elements with `childRoots`.
  - Bump `SYNC_PROTOCOL` to `5` with monotonic capability-subset negotiation (`server >= client` via 1-RTT exact-hash fast path + authorized `capabilities-required` fallback), persisted room `wireContract` for directional same-version wake promotion, calm `'protocol'`/`'unservable'` stop reasons, and read-only-fenced auto-recovery for clean tabs across room epoch resets.

- [`bd4ea7f`](https://github.com/udecode/plate/commit/bd4ea7fa51fab277cb38cc7d7f078b0e8f0554a5) by [@zbeyens](https://github.com/zbeyens) – Guard synthetic stylus keyboard events with missing `event.key` values in Plite editable keyboard handlers.

- [`c7f722d`](https://github.com/udecode/plate/commit/c7f722d455c8eaef1590a3db136bd7942dcf434b) by [@zbeyens](https://github.com/zbeyens) – Simplify `plitejs/search` controller and replacement APIs:

  - Remove redundant `SearchController.replaceInTx`, `replaceAllInTx`, and `selectInTx`; call `controller.replace`, `controller.replaceAll`, and `controller.select` directly (they reuse the active editor transaction automatically)
  - Fix `expandSearchReplacement` expanding missing named capture groups such as `$<toString>` to inherited `Object.prototype` properties instead of `''`

- [`4c84be4`](https://github.com/udecode/plate/commit/4c84be47904d6a3ad0397fb19d9a37997e9f2230) by [@zbeyens](https://github.com/zbeyens) – Fix ArrowDown at the start of a soft-wrapped last line in virtualized editors so it crosses the mounted viewport edge cleanly

- [`c117cd6`](https://github.com/udecode/plate/commit/c117cd68c0be68d457f5fb1db6c6739c2c7af4ea) by [@zbeyens](https://github.com/zbeyens) –

  - Add `waitUntil` to `RoomState`, allow async `SyncRoomHost.fetch` overrides (`Response | Promise<Response>`), and forward `holdTrustRoots` on `BlindRelayRoomHostOptions`.
  - Remove unused `createUpgradeResponse` and `createWebSocketPair` options from `BlindRelayRoomHostOptions`.
  - Persist `receipt.txId` on `sqliteStorage` and `postgresStorage`, enforce WORM `recorded_at` monotonicity and erasure certificate verification on `appendComplianceEntry`, and fix `memoryStorage` null reservation remapping.
  - Fix Durable Object room hibernation leak/displacement handling, outbox alarm quarantine ordering, >100 SQLite topic filters, literal chunk-magic payload corruption in `appendOnlySqliteStorage`, and blind-relay WebSocket routing, subprotocol validation, and per-socket message serialization.

- [`716c3da`](https://github.com/udecode/plate/commit/716c3da3f6e159f6efc65d5342388f31471ea96b) by [@zbeyens](https://github.com/zbeyens) – Preserve live text when an `EditableTextFlow` remounts under a toggled block wrapper after pure-text edits

- [`5710de2`](https://github.com/udecode/plate/commit/5710de2a3333b9165638a1fb44a1eaae88392332) by [@zbeyens](https://github.com/zbeyens) –

  - Unify `WorkspaceUndoManager` and `HistoryCoordinator` onto one global history shortcut bridge with `id` and `matchesEditorId`, synchronous `preventDefault()` on runnable shortcuts, held key-repeat pause, and direct `MultiBuffer` editor history binding
  - Attribute skipped workspace branch merges, `WorkspaceUndoManager` replays, transclusion replicas, and `'history-foreign-writer'` updates as foreign writers in per-editor causal history while keeping local maintenance commits as self
  - Add `skipHistory` option to `detachTransclusionPortal`

- [`c9b4c57`](https://github.com/udecode/plate/commit/c9b4c5760f49c5181f5bfd040490e8364007c536) by [@zbeyens](https://github.com/zbeyens) – Type `RenderUnknownElementProps['attributes']` as HTML element attributes instead of `Record<string, unknown>` so custom `renderUnknownElement` renderers spread attributes without casts.

- [`74892be`](https://github.com/udecode/plate/commit/74892beff804e7455543a811351ddc76ac17190b) by [@zbeyens](https://github.com/zbeyens) – Harden `plitejs/worker` frame fencing, IME composition quarantine, decoration compaction and caching, and read-only RPC isolation.

- [`f55a5bb`](https://github.com/udecode/plate/commit/f55a5bbacdf5c7373418ddfe40c049a1508185d2) by [@zbeyens](https://github.com/zbeyens) – Fix workspace sync, cohort persistence, checkpoint, MultiBuffer, transclusion, search, undo, diagnostics, and filesystem bridge edge cases:

  - Roll back `server.updateDoc()` mutations when the updater throws and compensate multi-doc server storage writes when `commitBatch` is unavailable.
  - Transmit delete tombstones when CloudSafe `maxSensitivity` is configured and clear transport-blocked latches on delete.
  - Resolve cold-delete undo capture in storage + coordinator workspaces, generate per-instance cross-tab commit IDs with initial follower catchup, and preserve multi-doc projected reconnect suppression.
  - Preserve handle summaries on transient transport disconnect, roll back failed create/merge projections, invalidate/revoke local skeleton views on edits and branch deletes, and emit `beforeEvict` across all editor teardown paths.
  - Persist checkpoints before mutating memory, pin branch-referenced checkpoints during eviction, capture idle documents by default, and recreate deleted documents on restore.
  - Clean up failed `createMultiBuffer()` allocations, guard disposed and multi-block transclusion writes, resolve search MultiBuffer hits by stable block ID, fence async undo/redo against intervening edits, fail closed on unlensed diagnostics fallback, and reject filesystem bridge path collisions.

- [`a89a52f`](https://github.com/udecode/plate/commit/a89a52f90c3fe73a4de0b06faf47d7eb4fda0bd3) by [@zbeyens](https://github.com/zbeyens) – Harden `plitejs/workspace/query` sensitivity confinement and remove unshipped worker, multi-tab proxy, block-cache, hybrid-vector, and advanced live-view surfaces:

  - Remove `createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`, `mountMultiTabQueryStore`, `coordinatedWorkspaceQueryStore`, `fuseReciprocalRank`, `hybridSearchDocs`, `VectorIndexAdapter`, `storeBlocks` (`getDocumentSkeleton`, `hydrateBlocks`, `updateBlockHeightHints`), and `LiveQuerySpec` `pivot` / `schedule` / `groupedTopK` / `interval` stages
  - Require atomic `SqliteQueryDriver.batch` on `createWorkspaceQueryStore`
  - Bump query cache schema to v4, persist body-derived sensitivity across summary-only updates and workspace attaches, floor record visibility by parent document sensitivity, support `orderBy[].nulls` in `aggregateRecords`, fix `avg()` overflow handling, and add `LiveQueryAggregateSpec.maxGroups`

- [`69e44a5`](https://github.com/udecode/plate/commit/69e44a52e2dc13d73f00e52bfaf1d532421c66f3) by [@zbeyens](https://github.com/zbeyens) – Split `plitejs/workspace` into domain subpaths, detach standalone workspace runtimes, and unify teardown and filesystem-bridge signatures.

  - Move optional workspace domains into `plitejs/workspace/{context,diagnostics,fs,history,local,multibuffer,search,skeleton,transclusion}` and move federated external-mount helpers to `plitejs/sync/server`, keeping `createWorkspace`, graph/index/shape/transport primitives, and the always-on CloudSafe live-document frontmatter parser/evaluator on `plitejs/workspace` (cutting root exports from 354 to 64).
  - Replace `workspace.branch()`, `workspace.openSkeleton()`, and `workspace.transaction()` with standalone `createWorkspaceBranch(workspace)` (`plitejs/workspace/history`) and `openDocumentSkeleton(workspace, idOrUrl, options?)` (`plitejs/workspace/skeleton`), and remove `WorkspaceErrorCode` `'transaction-aborted'`.
  - Move `openWorkspace` and `coordinatedWorkspaceTransport` to `plitejs/workspace/local`, remove `coordinator` from `CreateWorkspaceOptions`, and add `attachWorkspaceCoordinator(workspace, coordinator, options?)` for pristine in-memory workspaces.
  - Change `openWorkspaceFilesystemBridge(workspace, options)` to take `workspace` positionally (removing `workspace` and `TEditor` from `WorkspaceFilesystemBridgeOptions`), and rename `dispose()` to `destroy()` on `MultiBuffer`, `WorkspaceTransclusionController`, and `WorkspaceDiagnosticsConnection`.
  - Privatize 11 internal transclusion constants/helpers (`DEFAULT_MAX_TRANSCLUSION_*`, `DEFAULT_TRANSCLUSION_PARAGRAPH_TYPE`, `DEFAULT_TRANSCLUSION_ROOT_SLOT`, `HARD_MAX_TRANSCLUSION_DEPTH`, `WORKSPACE_TRANSCLUSION_ORIGIN`, `extractTransclusionEdges`, `extractTransclusionSubgraph`, `isTransclusionRootKey`, `isValidTransclusionId`).

  ```diff
  - import { createWorkspace, openWorkspace, openWorkspaceFilesystemBridge, createMultiBuffer } from 'plitejs/workspace';
  - const branch = ws.branch();
  - const skel = await ws.openSkeleton(docId);
  - const bridge = await openWorkspaceFilesystemBridge({ workspace: ws, fs, storage, codec });
  - mb.dispose();
  + import { createWorkspace } from 'plitejs/workspace';
  + import { openWorkspace } from 'plitejs/workspace/local';
  + import { createWorkspaceBranch } from 'plitejs/workspace/history';
  + import { openDocumentSkeleton } from 'plitejs/workspace/skeleton';
  + import { openWorkspaceFilesystemBridge } from 'plitejs/workspace/fs';
  + import { createMultiBuffer } from 'plitejs/workspace/multibuffer';
  + const branch = createWorkspaceBranch(ws);
  + const skel = await openDocumentSkeleton(ws, docId);
  + const bridge = await openWorkspaceFilesystemBridge(ws, { fs, storage, codec });
  + mb.destroy();
  ```

## 54.0.0-beta.40

### Patch Changes

- [`ecf342b`](https://github.com/udecode/plate/commit/ecf342b425ea1db77ae251af01f9fd4d7f52e682) by [@zbeyens](https://github.com/zbeyens) – Enforce lens confinement across `History.toJSON`, `tx.history.restore`, `revert`, `entries`, `pending`, and filtered `undo`/`redo`, fix `matchEntry` enforcement, `firstWrite` skipped settlement, single-pass pre-flush gate order, and `contenteditable="false"` handling in `useGlobalHistoryShortcuts`, and re-export `HistoryBatchEntry` from `plitejs/history`

- [`fc5b3e7`](https://github.com/udecode/plate/commit/fc5b3e790f4f593ce5ea0b5a9337b9e3b2711285) by [@zbeyens](https://github.com/zbeyens) – Replace static `defineEffect({ history: { replay } })` with `defineEffect({ history: 'session' })` and editor-scoped `editor.api.history.register(effect, owner)` with optional pre-replay `flush()`

  **Migration:** Declare session effects with `history: 'session'` and register replay or flush callbacks on each editor:

  ```ts
  const stepEffect = defineEffect<Step>({
    history: 'session',
    invert: ({ previous, value }) => ({ previous: value, value: previous }),
    key: 'app.step',
  });

  const dispose = editor.api.history.register(stepEffect, {
    flush: flushPendingEdits,
    replay: (value, { editor, firstWrite }) => ({ status: 'applied', value }),
  });
  ```

- [`95771b7`](https://github.com/udecode/plate/commit/95771b700b95d0ed5572c58bc3448976c61e8bde) by [@zbeyens](https://github.com/zbeyens) – Fix per-author `history.revert` garbling text across multiple small deletes when document records exist

- [`3fa3d25`](https://github.com/udecode/plate/commit/3fa3d25886c337b278abe59f2bbfbf43d095dda6) by [@zbeyens](https://github.com/zbeyens) – Set `-webkit-user-select: none` on continuation table header mirror rows so Safari keeps them non-selectable.

## 54.0.0-beta.39

### Patch Changes

- [`b998eed`](https://github.com/udecode/plate/commit/b998eed41dfacc182db21eec894406222fe83a75) by [@zbeyens](https://github.com/zbeyens) – Fix lens and document-view scoping on `nodes.revision`, `tx.schema`, and `state.transaction`, prevent stale schema template/declaration caches, and preserve unique live node keys across multi-root `replaceChildren` spec acceptance

## 54.0.0-beta.38

### Minor Changes

- [`c95c708`](https://github.com/udecode/plate/commit/c95c7081a173747ecd5404487508b2bfb7973ee9) by [@zbeyens](https://github.com/zbeyens) – Replace `editor.branch(options?)` with standalone `createBranch(editor, options?)` (exported from `plitejs` and `platejs` roots) and lazily host authored settlement transforms, cutting bare `createEditor()` browser bundles by ~209 KB minified (~53 KB gzipped). Also harden lens transaction read wrappers to fail closed on unlisted methods.

### Patch Changes

- [`cc588bf`](https://github.com/udecode/plate/commit/cc588bfe60eab77e239b23ec458fca9cf6689993) by [@zbeyens](https://github.com/zbeyens) – Key the diagnostics action plugin bridge by runtime owner so `applyDiagnosticAction` and `applyDiagnosticActions` work on view wrappers and React editors.

- [`e7d4856`](https://github.com/udecode/plate/commit/e7d48560b6982660600cb1d5ecf14543ab9bba7a) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `useLayoutIntrospector` and `usePageOfBlock` resetting to `null` after incremental single-block edits in `PaginationSurface`, and skip the sparse incremental fast path while flow pagination or line-break listeners are active.
  - Report accurate `endPageIndex` and `endDisplayPageNumber` in `LayoutIntrospector.getPageOfBlock` for multi-page non-flow blocks.

- [`9edcc07`](https://github.com/udecode/plate/commit/9edcc07fb613035583b71d32f46ce214f429668a) by [@zbeyens](https://github.com/zbeyens) –

  - Add `{ status: 'skipped' }` support to `EditorEffectHistoryReplayResult` so diverged session history effects drop cleanly and continue undo/redo instead of blocking the history stack

- [`fe390d5`](https://github.com/udecode/plate/commit/fe390d590c1452356559c488b6f6a8c7bfd6b692) by [@zbeyens](https://github.com/zbeyens) – Add `plitejs/telemetry` zero-allocation `TypedArray` ring-buffer `TelemetrySink` with lazy OpenTelemetry export, byte-weighted tiered S3-FIFO `MemoryPressureGovernor` across reactive index, workspace, blob, pagination, skeleton, and search caches, and `existenceNonInterferenceOracle` / `workBudgetOracle` assertions in `plitejs/testing/sim`

- [`2773cf9`](https://github.com/udecode/plate/commit/2773cf9dfdadfeaa0e37b22356a9886c42b4f9f7) by [@zbeyens](https://github.com/zbeyens) – Add checkpoint bookmarks, arbitrary snapshot comparison descriptors, persisted live snapshots, and persisted branch lineage to `plitejs/workspace`

- [`c170789`](https://github.com/udecode/plate/commit/c170789b90d7ad1063bef352c42a8dae3b34a5f1) by [@zbeyens](https://github.com/zbeyens) –

  - Confine lazy transaction iterators (`tx.nodes.entries`, `tx.nodes.levels`, `tx.points.positions`) inside lens projections during `view.update()`.
  - Keep strict JSON boundary validation and immutable snapshot freezing consistent between development and `NODE_ENV=production`, reject borrowed-constructor prototype spoofing without `Function.prototype.toString`, and memoize shared-reference DAG validation in `isEditorJsonValue`.
  - Fix tree-shaken bundles failing on `createSensitivityLens` and detached `editor.branch({ at }).diff()`, guard `process.env.NODE_ENV` reads in neutral ESM builds, and eliminate V8 call-stack overflows on wide `MeasuredSequence` splices and top-level change ranges.

- [`fa667bb`](https://github.com/udecode/plate/commit/fa667bbc8287ad9e0e28b353a404348748d5250c) by [@zbeyens](https://github.com/zbeyens) – Fix out-of-bounds selection errors during rapid typing in virtualized editors when caret repair runs before a deferred native text insert commits

- [`c0fc935`](https://github.com/udecode/plate/commit/c0fc935677bae981cd38e2b73156a23903e743b9) by [@zbeyens](https://github.com/zbeyens) – Sync shifted block-text diagnostic offsets and quote anchors into `DiagnosticStore` when edits precede a finding in the same block.

- [`498f31b`](https://github.com/udecode/plate/commit/498f31bd0596b6f2c7b28ca659d641c8130cd447) by [@felixfeng33](https://github.com/felixfeng33) – Respect explicit `contentEditable={false}` on `EditableDOMRoot` without toggling logical `readOnly`, skip focus repair on non-editable roots without `tabindex`, and pass `{ preventScroll: true }` to internal editable focus calls so overlays can freeze DOM editability without viewport jumps.

- [`3aeb1d1`](https://github.com/udecode/plate/commit/3aeb1d11766aff8bbc9e8b8a16d0a897b828104f) by [@zbeyens](https://github.com/zbeyens) – Add generalized foreign-surface bridge (`registerForeignSurface`, `createSyncEpoch`, Shadow DOM `closestShadowAware`/`getActiveElement`/`shadowRootsAbove`/`readComposedSelectionRange`/`readShadowAwareSelectionPoints`/`registerClosedShadowRoot` in `plitejs/dom`), `useForeignSurface` and `<EditorRoot nested>` routing in `plitejs/react`, and headless `ForeignSearchSource`/`createNestedEditorSearchSource` on `SearchController` in `plitejs/search`.

- [`db24586`](https://github.com/udecode/plate/commit/db2458668f81e90a6887db43e9389014de506090) by [@zbeyens](https://github.com/zbeyens) – Tree-shake the reactive index runtime out of `createEditor()` bundles when no indexes are defined, and split layout and causal helpers out of `core/`.

- [`8c8beac`](https://github.com/udecode/plate/commit/8c8beac1db4fc78775d24d1f8e817d559595cc80) by [@zbeyens](https://github.com/zbeyens) – Upgrade `EditorLens` with document-scoped `prepare`, context-aware `roots.allow(root, ctx)`, and recursive `elements.where` pruning; add `proposal` metadata and returned `changeId` to `EditorBranch.merge()` with same-lens authored targets; speed up `editor.branch()` forks via shared immutable document stores.

- [`9c3088b`](https://github.com/udecode/plate/commit/9c3088bbb502efa216f90afbeb12ae95763bbb12) by [@zbeyens](https://github.com/zbeyens) – Harden sync E2EE, mesh auth, compliance erasure, and storage backend parity

  - Fail closed on unauthenticated `syncMeshPeer` handshakes and untrusted inbound mesh/federation legal-hold or erasure records unless `trustRoots` or explicit opt-out flags (`allowUnauthenticated`, `allowUntrustedCompliance`, `allowUntrustedErasure`) are configured.
  - Block plaintext `LocalOplog.exportEntry()` and mesh `oplog-entry` transfer when E2EE is enabled, validate `ErasureCertificate` target document/room IDs on `LocalOplog.applyErasureCertificate()`, and wire `createLocalOplog({ erasureTrustRoots })`.
  - Allow Cloudflare `appendOnlySqliteStorage` to delete 7-segment `blind-relay` DEK slot keys for cryptographic erasure while keeping epochs, envelopes, and WORM compliance records append-only.
  - Commit erasure certificates atomically and idempotently in `SyncStorage.reset()`, unify outbox-limit pre-checks and hold evaluation across memory, Cloudflare DO, and PostgreSQL storage, fix atomic `revokedMaskedOpKeys` rollback in `LocalOplog`, and unify monotonic leader-epoch flooring across SharedWorker and tab coordinators.

- [`f11b40c`](https://github.com/udecode/plate/commit/f11b40ce4f4f47766d4e03a31ad8f4ff09daf267) by [@zbeyens](https://github.com/zbeyens) – Fix workspace query clearance and lattice caching, worker lattice cloning, diagnostics lens enforcement and concurrency queuing, cold-doc search lens projection, offline cohort commit atomicity, filesystem bridge WAL crash recovery, post-commit listener isolation, and multiplexed server socket backpressure.

## 54.0.0-beta.37

### Patch Changes

- [`9385cfd`](https://github.com/udecode/plate/commit/9385cfd21b564481e2c9493a7d5f5d2f94d187e7) by [@zbeyens](https://github.com/zbeyens) –

  - Collapse cross-editor non-void block drop selection inside the single transfer commit (`onDropResult` now observes the landed caret while `outcome.at` stays the landed `NodeSelection`), consolidate `drag-session` document state into one record, and unify Editable `onDragEnter`/`onDragLeave` under `useRuntimeDragEvents`.
  - Fix `checkTransfer` hover parity for schema-`readOnly` and void targets (preserving authored Suggesting-mode struck-content redirects) and include root scroll and border offsets in `Editable` drop-cursor positioning.
  - Remove dead/internal and redundant context exports from `platejs/dnd` (`readBlockSnippet`, `countBlocksText`) and `platejs/dnd/react` (`useDndGutterPosition`, `useDndBlockHover`, `writeDndGutterTop`, `DndTableSelectionProvider`, `useDndTableCellSelection`, `attachDragImage`, `readVisibleEditorRect`, `clearExternalDrop`).

- [`843b37b`](https://github.com/udecode/plate/commit/843b37b7ba2e0f6fd6a274a3b591cfd9903de2ee) by [@zbeyens](https://github.com/zbeyens) – Add multi-author conflict resolution (`read.authored.conflicts`, `onConflict`, `dropped`, verified `blocked` options, and standing Editing moves) to `plitejs/authored` and 3-way `ConflictHunk` projections plus `rebaseChangeRequestBranch` (`conflictHunkOf`, `conflictHunksOf`, `mergeRegionText`) to `plitejs/diff`.

- [`1198343`](https://github.com/udecode/plate/commit/1198343363af4085b04ac98cc265ab9ae0be8f3b) by [@zbeyens](https://github.com/zbeyens) –

  - Add optional `clear` flag to `DecorationRefresh` to clear a decoration source without rereading nodes
  - Release editor focus before unmount to prevent detached root retention

- [`b1eaf2e`](https://github.com/udecode/plate/commit/b1eaf2e722e1aeb2cb74de9907e4980422b9ae3a) by [@felixfeng33](https://github.com/felixfeng33) – Fix block drag drop-indicator flicker across padded containers, preserve live typography and remove outer margins on drag previews, and prevent default copy-cursor flashes on `dragenter`

- [`6f90bfe`](https://github.com/udecode/plate/commit/6f90bfe1106c1f13a09c9b6114060e650bd759ce) by [@zbeyens](https://github.com/zbeyens) – Add deterministic outbox retry backoff, dead-letter quarantine (`nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, `nextOutboxDeadline`, `computeOutboxBackoffMs`, `outboxIntentStatus`), named-root structural reference identity across commits and V4 transforms, and neutral two-way federated sync mounts (`defineFieldOwnershipLedger`, echo-guard reconciler, `createExternalMountTrigger`, `applyExternalMountInbound`, `deliverExternalMountOutbox`) across `plitejs`, `plitejs/sync/server`, `plitejs/sync/cloudflare`, `plitejs/sync/postgres`, and `plitejs/workspace`.

  **Migration:**

  - Rename `OutboxIntent.attempts` to `OutboxIntent.attemptCount`.
  - Replace `SyncOutboxListOptions.includeAcked` with explicit `statuses?: readonly OutboxIntentStatus[]` (defaulting to live non-acked, non-dead-letter statuses).
  - Custom `SyncStorage` implementations must implement `nackOutbox`, `replayDeadLetter`, `discardDeadLetter`, and `nextOutboxDeadline`.

- [`e953273`](https://github.com/udecode/plate/commit/e9532737fa185aac979b8bec8210f5f25e32e4db) by [@zbeyens](https://github.com/zbeyens) – Fix text leaves disappearing after cross-block selection edits and undo when mixed formatted and plain blocks share a decoration batch.

- [`8a724d7`](https://github.com/udecode/plate/commit/8a724d70f69c3f9025bd7900d3c932134c846b0b) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `PaginationSurface` and chrome-band font invalidation on WebKit by subscribing to `FontFaceSet` `loading` and `ready` cycles alongside `loadingdone` without double-clearing cached measurements.
  - Fix virtualized incremental pagination change detection on in-place same-length edits and resolve multi-section table probe heights against each table's own section geometry.
  - Fix ordinary mounted tables inside virtualized multi-column `PaginationSurface` views to span all columns consistently with non-virtualized pagination.
  - Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, and section-settings types from `plitejs/pagination/react`, and add `@media print` reset rules for `[data-page-fit-sizer]` and `[data-page-fit-content]`.

- [`8e5dcd3`](https://github.com/udecode/plate/commit/8e5dcd322d552cba2d813f5b7f950931baeeecd1) by [@zbeyens](https://github.com/zbeyens) – Add CRDT-safe declarative record constraints (`unique`, `foreignKey` with `cascade`/`restrict`/`set-null`, `check`), O(degree) reverse indexes (`read.records.referencing`, `read.records.violations`), `DiagnosticRecordTarget` and `createRecordConstraintsAnalyzer` in `plitejs/diagnostics`, `computeCriticalPath` in `plitejs/calc`, and multi-key `groupBy` / `ROLLUP` / `CUBE` / `GROUPING SETS`, 2D `pivot`, Kanban `groupedTopK`, AVL `interval`, and Gantt `schedule` IVM stages in `plitejs/workspace/query`

  **Migration:**

  - Pass `groupBy` as a string array (`groupBy: ['data.status']`) to `aggregateRecords` and `watch({ aggregate })`, and read `group.groupKeys`, `group.groupingMask`, `group.missingMask`, and `group.key` instead of `group.groupKey`.
  - Pass a subscription exposing `{ data: readonly TRow[] | undefined; status?: string }` (satisfied directly by `WorkspaceLiveQuery`) to `connectWorkspaceQueryCalc` instead of `{ rows }`.

- [`96435a4`](https://github.com/udecode/plate/commit/96435a42ad957cfbd5c1a3f3a2b0d42076016e2b) by [@zbeyens](https://github.com/zbeyens) – Fix `SyncServer` reconciling connected peers and clearing stale server presence leases across uncertain storage writes, epoch resets, replica-diverged `hello` or cold grant reloads, and concurrent write conflicts

- [`c1aed33`](https://github.com/udecode/plate/commit/c1aed33cb182a226d4ddecd31e09881bb207f78d) by [@zbeyens](https://github.com/zbeyens) – Add `virtualized` prop (`boolean | EditorVirtualizationOptions`) to `EditorContent` with threshold activation, hysteresis, and in-flow gap spacers, and remove `VirtualizedEditorContent`.

  **Migration:** Replace `<VirtualizedEditorContent estimatedBlockSize={40} overscan={2} />` from `plitejs/react/virtualized` with `<EditorContent virtualized={{ estimatedBlockSize: 40, overscan: 2 }} />` from `plitejs/react`. 2D grid windowing (`useGridWindow`, `GridWindowMap`, `useSparseHeightMapViewport`) remains on `plitejs/react/virtualized`.

- [`d1639b5`](https://github.com/udecode/plate/commit/d1639b58b5ceeb4ed9ff03bb418b08c3f219d245) by [@sin6626](https://github.com/sin6626) – Fit pasted block interiors and mixed inline runs when replacing block-selected blocks so rich HTML pastes no longer fall back to plain text.

- [`0e67318`](https://github.com/udecode/plate/commit/0e67318c4565815b22187197f8ece59631e2e2e4) by [@zbeyens](https://github.com/zbeyens) –

  - Export `DocumentChangeJson` from `plitejs` root alongside `DocumentChange`
  - Fix v4 delta inversion, record-delta composition, mixed scalar/set text OT, and `RecordCrdt` same-commit ordering and counter/set materialization
  - Fix `editor.branch()` grid canonicalization, `delete_root` conflict resolution, non-saturated counter merging, and re-entrant observer write rebasing
  - Fix `DocumentChange.fromJSON(change.toJSON()).invert(base)` step-order parity, `ChangeDraft` checkpoint boundaries, and pure `patch_record` rebase indexing

- [`e276efb`](https://github.com/udecode/plate/commit/e276efb9e23880d8eed0089973b6c18e686d25b2) by [@zbeyens](https://github.com/zbeyens) –

  - Keep React element wrappers mounted when external store updates wrap an editor block while a floating menu closes or a descendant layout effect reconciles text.

- [`34b59e5`](https://github.com/udecode/plate/commit/34b59e50363e9fd65ec47bfcc0b33ae7e2b6cd44) by [@zbeyens](https://github.com/zbeyens) – Clear updated DOM node bindings on unmount so unmounted editors can be garbage-collected.

- [`6bcdfc8`](https://github.com/udecode/plate/commit/6bcdfc8d9ac6880779da77dcaf506772c90a98a3) by [@zbeyens](https://github.com/zbeyens) –

  - Support all four `EditorSelection` arms (`TextSelection`, `NodeSelection`, `MultiRangeSelection`, and `GridCellSelection`) across `state.slice.get`, `tx.slice.delete`, `tx.slice.replace`, `editor.read.slice.fit`, `editor.update.slice.replace`, lens clipboard translation, and `editor.api.dom.clipboard.cut`.
  - Pre-validate cut deletion before writing to the system clipboard in `editor.api.dom.clipboard.cut` and enforce atomic read-only guards across `GridCellSelection` and `MultiRangeSelection` deletes.

- [`79e7e3f`](https://github.com/udecode/plate/commit/79e7e3f95f2287e7ffacf3383169a1e501e6bfe8) by [@zbeyens](https://github.com/zbeyens) – Add `plitejs/context` for incremental `#2`-cached structural AST chunking, token-budgeted document packing, and model-agnostic `StructuralPatchSet` execution, plus `plitejs/workspace` Personalized PageRank context packing, multi-document structural patching, and causal-frontier named checkpoints.

- [`2cca4db`](https://github.com/udecode/plate/commit/2cca4dbe9a762b9425e6761f4684cd92aeb6471b) by [@zbeyens](https://github.com/zbeyens) – Add declarative `domSpec` rendering (`DOMElementSpec`, `DOMLeafSpec`, `DOMLeafTagSpec`, `DOMWrapperSpec`, `DOMSpecAttributeValue`, and `<EditorContent domSpec>`), remove runtime component source sniffing, and keep imperative root commits aligned with DOM integrity checks.

- [`7d6f418`](https://github.com/udecode/plate/commit/7d6f418507eab56881769e26e32b25ba9c78cc02) by [@zbeyens](https://github.com/zbeyens) –

  - Fix named-root scoping across mark, break, exit-break, and slice-delete commands
  - Fix `MultiRangeSelection` handling for `deleteSlice`, `insertText`, `insertBreak`, `insertSoftBreak`, `toggleMark`, and `transposeCharacter`
  - Refuse range deletions inside read-only grid cells and explicit `Path` text inserts targeting read-only blocks
  - Land `NodeSelection` instead of an inner text caret when deleting a void-default container's last child, and recover a sibling caret when emptying a `min: 0` container
  - Preserve `split: 'preserve'` text properties when splitting at offset 0

- [`e62440f`](https://github.com/udecode/plate/commit/e62440fb393b151160de3f01010b9755469bab2c) by [@zbeyens](https://github.com/zbeyens) – Fix external text view focus continuity, Shadow DOM containment, yielded-key blur preservation, named-root `deleteOut`, and read-only owner-root invalidation

- [`840588e`](https://github.com/udecode/plate/commit/840588effb8bb828e4f298d1c5e51025c1a8e750) by [@zbeyens](https://github.com/zbeyens) – Add per-page footnote and float insertion budgets, line-level paragraph fragmentation with `widows`/`orphans` and `DistributionSnapshot` sticky-chain rollback, and bounded fixed-point `LayoutIntrospector` (`MAX_LAYOUT_INTROSPECTION_ITERS = 5`) with reactive `usePageOfBlock`, `useRunningMarker`, `useLayoutIntrospector`, and `createPaginationLineBreakDecorations` in `plitejs/pagination` and `plitejs/pagination/react`.

- [`d59f472`](https://github.com/udecode/plate/commit/d59f47240ed5b475a88f76ffdc9a20e7ebb30729) by [@zbeyens](https://github.com/zbeyens) – Remove `data-editor-path` from live rendered DOM nodes and `RenderElementProps['attributes']` / `RenderTextProps['attributes']`; live DOM bindings now identify mounted nodes by `data-editor-node-key` alone.

  **Migration:** Resolve live node paths from `data-editor-node-key` via `editor.read((state) => state.nodes.get(nodeKey)?.[1])` or look up mounted nodes by key via `editor.key(path)`. `<EditorStatic>` continues to emit `data-editor-path`.

- [`3e585b5`](https://github.com/udecode/plate/commit/3e585b5770d0045b8c4deaee0419f9a60869e03a) by [@zbeyens](https://github.com/zbeyens) – Add `plitejs/outline` folding and hoisting primitives, folded-interval masking in `HeightMap`, unified `EditorLens` `blocks.hoist`, headless `revealTarget` contributions, `editor.api.dom.reveal`, and automatic unfold in `revealSearchMatch`.

  **Migration:** Replace `defineLens({ blocks: { subtree: 'id' } })` with `defineLens({ blocks: { hoist: 'id' } })` (or `{ id, mode: 'container' | 'section' | 'auto', range, protectAnchor }`).

- [`d3ae200`](https://github.com/udecode/plate/commit/d3ae200219ea6a26cbbb31f52c08404966b917b1) by [@zbeyens](https://github.com/zbeyens) – Add `plitejs/sync/mesh` for pure-TS Negentropy V1 RBSR, Willow metadata-before-payload P2P sync over `MeshTransport` (WebRTC, LAN, BLE), and multi-region `SyncServer` room federation (`createRoomFederationPeer`, `SyncServer.applyFederated`, `SyncServer.applyFederatedErasure`). Fix live cutoff-revocation checks in `verifyCapabilityInvocation` and `CapabilityAuthorizer.isGrantRevoked`, and fix record deletion diffing back to recordless snapshots in `documentChangeBetween`.

- [`a0e806d`](https://github.com/udecode/plate/commit/a0e806d48f002ded2777a432f3d4c4e5daec7d41) by [@zbeyens](https://github.com/zbeyens) – Reserve page-bottom footnote height during split-table row breaks and preserve projected page-bottom footnote bands in `@media print`.

- [`955dcf8`](https://github.com/udecode/plate/commit/955dcf8b29eedd98118788669b4faa5589f79986) by [@zbeyens](https://github.com/zbeyens) – Keep an enclosing editor's inactive selection highlight visible when a secondary editor inside `[data-editor-keep-selection-visible]` blurs within that container.

- [`69a1b13`](https://github.com/udecode/plate/commit/69a1b13d754f6bd94951fe43ccf4029c54671530) by [@zbeyens](https://github.com/zbeyens) – Add `plitejs/template` reactive template, variable, conditional/repeat projection, copy-on-override clause library transclusion, deterministic `idSeed` instantiation/mail-merge, and `#34` HTML / OOXML `w:sdt` descriptor codecs, plus optional `copyPolicy` and `coverageReason` on `BlockReplaceDecoration`.

- [`fa280e2`](https://github.com/udecode/plate/commit/fa280e20c91b65e33af113180ced8a6ec6fa4ae2) by [@zbeyens](https://github.com/zbeyens) – Fix duplicate stale DOM nodes when a React-rendered node remounts inside a native editor block.

- [`c123798`](https://github.com/udecode/plate/commit/c1237988226b0da22d99e9b9146be3f8aeffa31c) by [@zbeyens](https://github.com/zbeyens) – Fix lens dry-run draft isolation, correction surface sealing, authored-preview persisted selection reads, text-mask `tx.selection.setPoint` and inline path mapping, 4-arm selection carry across `tx.roots.fork`, and Shadow DOM root-interaction traversal.

- [`2fad826`](https://github.com/udecode/plate/commit/2fad826e70c79e9a384dc77bebac8ce229817062) by [@zbeyens](https://github.com/zbeyens) – Skip redundant prefix bisection in `shrinkCounterexample` when `stepIndex` already pins the trace end

- [`3bbcbe2`](https://github.com/udecode/plate/commit/3bbcbe221d1d8a6e7592de06517251019c9c3707) by [@zbeyens](https://github.com/zbeyens) – Prevent an unfocused read-only `EditorContent` from overwriting a new native selection with a deferred selection export from a focused sibling view's edit

- [`31db6a0`](https://github.com/udecode/plate/commit/31db6a0b9fab55b976145ac2aa99e74a1bf61ad6) by [@zbeyens](https://github.com/zbeyens) –

  - Add `plitejs/spatial` with persistent pure-TS `createSpatialTree` (OMT bulk-load, `O(log N)` updates, viewport/point/segment/marquee/lasso queries), `#2`-driven `defineSpatialIndex`, typed CRDT `defineBindingSet` / `createBindingPlugin` / `readBindingsFrom` / `readBindingsTo`, zoom-aware `snapBoundsMove` / `snapBoundsResize` / `snapPointToOutlines`, and `#2`-cached orthogonal `routeOrthogonalConnector` / `defineConnectorRouteIndex`.
  - Add `RecordSelection` (`kind: 'record'`) as a built-in `EditorSelection` arm (`SelectionApi.records`, `SelectionApi.isRecord`) with `SelectionBookmark` mapping, history undo/redo restoration, `#4` lens projection and write confinement, and derived `#19` sync presence (`remoteRecordSelection*`, `useSyncRemoteRecordSelection*`).

  **Migration:** Exhaustive switches on `EditorSelection` now include `kind: 'record'`. Handle `SelectionApi.isRecord(selection)` where only text, node, multi-range, or grid selections apply.

- [`2449c38`](https://github.com/udecode/plate/commit/2449c380ea63e67e053fe784d84f12c2a3f7af1e) by [@zbeyens](https://github.com/zbeyens) –

  - Add `plitejs/search` with streaming block search cursors (`compileSearchQuery`, `createSearchCursor`), pure-TS structural AST pattern matching (`matchNodes`), incremental multi-root `createSearchController`, and virtualized highlight/reveal helpers (`createSearchDecorationSource`, `revealSearchMatch`)
  - Add lens-confined workspace search and atomic multi-document replace (`createSkeletonSearchCursor`, `searchWorkspace`, `createWorkspaceSearchMultiBuffer`, `replaceInWorkspace`, `SearchRevisionMismatchError`) in `plitejs/workspace`
  - Add pluggable `VectorIndexAdapter`, `fuseReciprocalRank`, and `WorkspaceQueryStore.hybridSearchDocs` (with `status().vectorReady`, Worker RPC, and multi-tab coordination) in `plitejs/workspace/query`

- [`f3f9e23`](https://github.com/udecode/plate/commit/f3f9e23bc35f56bbf51568318ce96b50dcfecf0b) by [@zbeyens](https://github.com/zbeyens) –

  - Add monotonic sensitivity-label lattice (`defineSensitivityLattice`, `DEFAULT_SENSITIVITY_LATTICE`, `joinSensitivity`, `dominatesSensitivity`, `readDocumentSensitivity`), O(V+E) Tarjan SCC taint propagation (`propagateTaint`), sensitivity lenses (`createSensitivityLens` with `blocks.admitWrite`), and transitive sensitivity propagation across `plitejs/calc`, `plitejs/interchange`, `plitejs/workspace` (`CloudSafe`), and `plitejs/workspace/query` (SQL, FTS5, and IVM)
  - Add `CapabilityToken` and `SyncGrant.scope` clearance attenuation, Ed25519-signed WORM `LegalHold` vetoes across `LocalOplog`, `SyncServer` (Memory, Cloudflare DO SQLite, PostgreSQL), `BlindRelay`, and `BlobStore`, NIST SP 800-88 Rev. 2 v2 shreddable DEK `cryptoShred` with `ErasureCertificate` and `ShreddedEntryHeader` preservation, and offline-verifiable `EDiscoveryManifest` / `ComplianceLedger` exports

- [`36f0919`](https://github.com/udecode/plate/commit/36f0919189b4fc70607b12a924fe7d5a0763edf6) by [@zbeyens](https://github.com/zbeyens) – Add `TextApi.segments` for splitting text against decoration and boundary ranges and align empty-block native DOM line breaks with React rendering.

- [`2314691`](https://github.com/udecode/plate/commit/23146917f226a8228d8d2bb8e644d1ef434c0615) by [@zbeyens](https://github.com/zbeyens) – Add `plitejs/worker` for offloading authoritative editor state, reactive indexes, calc graphs, and diagnostics onto Web Workers, SharedWorkers, Node worker threads, or JSON bridges with an optimistic local-echo client.

- [`2e27962`](https://github.com/udecode/plate/commit/2e27962a5137da40069853d99d0fb6c38a94eba1) by [@zbeyens](https://github.com/zbeyens) – Add `readTransclusionPortal`, `mergeTransclusionHosts`, `stampTransclusionSliceOrigin`, and `normalizeTransclusionPasteSlice` to `plitejs/workspace`, and enforce single-original host precedence in `createWorkspaceTransclusion`.

## 54.0.0-beta.36

### Patch Changes

- [`0d2b7f4`](https://github.com/udecode/plate/commit/0d2b7f491d941eabfdde9b43003a5688025a7e33) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Android `beforeinput` handling in Suggestion mode across word, line, paragraph, and multi-line edits so deletions and breaks do not leave stale DOM text
  - Fix Android deletions on non-DOM-synced text leaves and uncancelable autocorrect replacements so the DOM stays in sync with the document model
  - Fix canceled Android structural edits to clear pending selection timers and strip placeholder characters cleanly

- [`628fbf4`](https://github.com/udecode/plate/commit/628fbf4f4f92f91a1d6611e0eecfd75058d8fb95) by [@zbeyens](https://github.com/zbeyens) – Add W3C ARIA 1.3 absolute logical indices (`getGridProps`, `getRowProps`, span-origin `getCellProps`, and role-strict `feed`/`list` block-flow `aria-posinset`/`aria-setsize`), formatter-driven coalesced `announceViewportJump` live-region speech on `VirtualizedEditorContent` and `useGridWindow`, and `definePageSettingsIndex` + `EditorIndex` `PageSettingsSource` support in `plitejs/pagination`

- [`e22672b`](https://github.com/udecode/plate/commit/e22672bfe049b8ea02112fa4ea91f1d57e2278c3) by [@zbeyens](https://github.com/zbeyens) –
  - Speed up multi-step updates (`tx.blocks.set`, `tx.blocks.toggle`, `tx.nodes.replace`, `tx.nodes.wrap`, and `tx.nodes.unwrap`) by composing pending changes lazily via balanced reduction instead of eagerly on every step
  - Isolate throwing `subscribeNodeChange`, `subscribeTextChange`, and read-only view subscribers through `lifecycleErrorSink` so remaining listeners still run
  - Seal `editor.can` dry runs against `tx.plugins.reconfigure`, `DocumentView` writes, and live un-staged speculative lane mutations, and keep `tx.value` read-only inside plugin corrections
  - Preserve outer command-frame state on nested checks and normalize all four selection kinds in named-root `tx.value.replace`

## 54.0.0-beta.35

### Patch Changes

- [`c21e62c`](https://github.com/udecode/plate/commit/c21e62ca30cbcca47f46ef4606c1ed21a3ce54ff) by [@zbeyens](https://github.com/zbeyens) –

  - Add `plitejs/calc` subpath with `createCalcGraph`, `analyzeCalcDependencies`, `calcNodeKey`, range/field-set reducers (`createSumReducer`, `createCountReducer`, `createMinReducer`, `createMaxReducer`, `createNumberArithmetic`), and editor/workspace/query bridges (`connectEditorCalc`, `connectWorkspaceCalc`, `connectWorkspaceQueryCalc`).
  - Add `PN-Counter` (`createPNCounter`, `addPNCounter`, `mergePNCounter`, `readPNCounter`) and writer-max `OR-Set` (`createORSet`, `addORSet`, `removeORSet`, `mergeORSet`, `hasORSet`, `readORSet`, `observeORSetAdds`, `observeRecordSetRemovals`) CRDT aggregates, plus `property.counter()` and commutative `increment` deltas on record-set fields with add-wins `OR-Set` convergence across local oplog merges.

- [`5c64aac`](https://github.com/udecode/plate/commit/5c64aac773df370b0b1ac7fbed64ef04897121b0) by [@zbeyens](https://github.com/zbeyens) – Add DOM-free `plitejs/interchange` entrypoint (`InterchangeTree`, pure-TS allowlist sanitizer, HTML fragment codec, URL/CSS safety policy, and prioritized bidirectional Upcast/Downcast pipeline), plus headless `captureTextQuoteAnchorInNodes`, `relocateTextQuoteAnchorInNodes`, and `translateContentSliceWithSchemaLens`.

- [`0e19bb3`](https://github.com/udecode/plate/commit/0e19bb339771051e12993aee1a0fd111af6ce4f7) by [@zbeyens](https://github.com/zbeyens) – Fix row ordering, coalesced updates, structural text portals, RTL direction sync, and deferred composition updates across flat and virtualized block-flow views

- [`ac664c9`](https://github.com/udecode/plate/commit/ac664c997f7d472fde4a911ae7ee1b570f1e61d4) by [@zbeyens](https://github.com/zbeyens) – Add deterministic simulation and counterexample-shrinking primitives: export `createSimRng` and `shrinkCounterexample` from `plitejs/testing`, add `plitejs/testing/sim` (`createSimClock`, `createSimNetwork`, `createSimStorage`, `createSimSyncStorage`, `runSimulation`, `replaySimulation`, `convergenceOracle`, `projectionNonInterferenceOracle`, `noSilentLossOracle`), and add `SyncClock` injection across `SyncServer`, `createMultiTabCoordinator`, `localSync`, and `createMemoryLocks` in `plitejs/sync`

- [`ed3e411`](https://github.com/udecode/plate/commit/ed3e41126b4fa4e49490a029e624c609629f45c4) by [@zbeyens](https://github.com/zbeyens) – Add incremental multi-owner diagnostics and transactional quick-fix actions (`plitejs/diagnostics`, `plitejs/workspace`, `plitejs/workspace/react`), including `(owner, docId)`-namespaced `createDiagnosticStore`, `createDiagnosticsPlugin` with dirty-block incremental analysis and `#22` resilient-anchor resolution, synchronous `applyDiagnosticAction` / `applyDiagnosticActions`, `connectWorkspaceDiagnostics`, atomic multi-doc `applyWorkspaceDiagnosticActions` (including `intent: 'propose'`), `createMultiBufferDiagnosticDecorationSource`, `locateMultiBufferDiagnostic`, and `useWorkspaceProblems`.

- [`aa25d2e`](https://github.com/udecode/plate/commit/aa25d2e94f6bfd930d9d6f54a19903057bac0d34) by [@zbeyens](https://github.com/zbeyens) – Unify model-only selection handling for `GridCellSelection` across `beforeinput`, keyboard, clipboard, focus, and keyup paths, and reconcile native pagination row-gap spacers for zero-hook table rows.

- [`f3df8e0`](https://github.com/udecode/plate/commit/f3df8e05451be6b1f5934b29a87f71b85f4550f6) by [@zbeyens](https://github.com/zbeyens) –

  - Fix target classification, model undo/redo, and drag/drop resolution for owned `contentEditable` wrappers, nested editors, child-root focus targets, uppercase `contenteditable="FALSE"`, and Shadow DOM text drops.
  - Deliver synchronous `useEditorFocused()` updates across all programmatic focus and blur transitions without duplicate notifications, failed-focus oscillation, or cross-pane blur bleed.
  - Prevent detached-root fallback listener leaks and stale cross-document observers across root swaps and unmount cleanup.

- [`03056bc`](https://github.com/udecode/plate/commit/03056bc0dcb45b55ee2201da11e3e1d71ee939ac) by [@zbeyens](https://github.com/zbeyens) –

  - Converge virtualized `PaginationSurface` `scrollToPath` jumps onto measured blocks without scroll oscillation or scroll-anchor jitter, and keep paged virtualization bound to its enclosing view root when focus enters nested roots.

- [`f0b458f`](https://github.com/udecode/plate/commit/f0b458fbf0118bbf7621795b131b9e628fe16726) by [@zbeyens](https://github.com/zbeyens) –

  - Added `pageNumbering` (`position`, `showOnFirstPage`, `startAt`) support and codec validation on `PageSettings` and `PageSectionSettings`.
  - Measured rendered page header and footer bands in `PaginationSurface` and fed clamped excess height back into effective top and bottom page margins without mutating base page settings.

- [`4d79d7e`](https://github.com/udecode/plate/commit/4d79d7e1cf775b3308db15e961f207af001ec8e1) by [@zbeyens](https://github.com/zbeyens) – Preserve paired `move` tokens on authored insertion marks when compacting or nesting suggestions

- [`82d6090`](https://github.com/udecode/plate/commit/82d6090b437cf17f89ee03aacfecb33b89900587) by [@zbeyens](https://github.com/zbeyens) –

  - Fix named-root normalization for `MultiRangeSelection` and `GridCellSelection` across updates and stored carets
  - Fix `state.marks()` to return common marks for `MultiRangeSelection` and `GridCellSelection`
  - Fix selection mapping and history replay to strip insertion marks when a collapsed text selection expands
  - Fix cross-root isolation in built-in selection decorations and virtualized grid cell extraction, row-major ordering in windowed grid selection, virtualized DOM selection reconciliation on endpoint shifts, and Firefox multi-range native selection clearing

- [`0d7134d`](https://github.com/udecode/plate/commit/0d7134d73ff6deb4e16ad1f4d96318200175e865) by [@zbeyens](https://github.com/zbeyens) –

  - Add WebCrypto `did:key` Ed25519 commit signatures, C2PA-shaped `CommitProvenance` assertions, and verifiable `OplogAuditChain` exports to `plitejs/sync/local`.
  - Add attenuated offline-verifiable `CapabilityToken` chains (`pcap1.`), audience-signed `CapabilityInvocation` proofs (`pcapi1.`), convergent `CapabilityRevocation` records, declarative `SyncGrant.scope` lens compilation, `createCapabilityAuthorizer`, `SyncServerOptions.isGrantRevoked`, and `createSyncAuditChain` (`HashChainDigest`) across `plitejs/sync/local` and `plitejs/sync/server`.
  - Fix `SyncClient` snapshot installation for lens-projected mutable record sets that omit internal `record-meta` entries.

- [`fec2a7b`](https://github.com/udecode/plate/commit/fec2a7b8d5ae9ce8811e94b424c184322e081685) by [@zbeyens](https://github.com/zbeyens) – Support 1x1 grid cell subdivision review and preserve `split: 'drop'` content properties when rejecting splits in Suggestion mode

  - Admit stored-rectangular whole-row and whole-table cell subdivisions (including column-width subdivisions) as single `'split'` grid changes in `plitejs/authored`
  - Fix undo and redo of accepted or rejected grid structural changes when cloned rows settle element ids or read active transaction verdicts
  - Preserve `split: 'drop'` content properties such as `listStart` and `listRestart` when rejecting a split at the start of an element

- [`adea77a`](https://github.com/udecode/plate/commit/adea77a5789b7b61d165fcdcad3895b9506fa1e6) by [@zbeyens](https://github.com/zbeyens) – Add collaborative viewport, spotlight, and follow presence (`setPresenceViewport`, `setPresenceFollow`, `SyncStatus.peer`, `useSyncRemoteViewport*`, `useSyncRemoteSpotlightIds`, `useSyncRemoteFollowerIds`), TTL-leased soft block/range reservations on `SyncServer.setPresence` with opt-in `respectReservations` and `useSyncRemoteReservation*` hooks, and deterministic per-turn `MutationBudget` guards (`maxBytes`, `maxOps`, `maxTouchedBlocks`) on `SpeculativeLane` and `SyncServer`

## 54.0.0-beta.34

### Patch Changes

- [`eefa58f`](https://github.com/udecode/plate/commit/eefa58fff6b7b265dd4aba3b02844293d846c325) by [@zbeyens](https://github.com/zbeyens) – Add 2D `GridWindowMap` and `useGridWindow` table/sheet virtualization in `plitejs/react/virtualized`, plus balanced multi-column `PageColumns` (`fill: 'balance' | 'auto'`, column separators, and column-break/span attributes) in `plitejs/pagination` and `plitejs/pagination/react`.

- [`6c5224f`](https://github.com/udecode/plate/commit/6c5224f8d2f143cc17883556a83040da95978ea4) by [@zbeyens](https://github.com/zbeyens) –

  - Add paired move suggestions (`move` token on `delete`/`insert` marks, `AuthoredChangeKind` `'move'`, `AuthoredChangePart` `kind: 'move'`, sync grant enforcement for `move_node` and paired moves, and zero stray `held` marks on rejected moves)
  - Add stored-rectangular table row moves, column moves, and whole-band cell merge/split review classification (`kind: 'grid'` with `action: 'move' | 'merge' | 'split'` and `unit: 'cell'`)
  - Replace `ComparisonEffect` `kind: 'placement'` with discriminated `kind: 'move'` (`unit: 'block' | 'inline' | 'row'`, `unit: 'column'`, and unambiguous 1:1 `unit: 'text'`)

  **Migration:** Replace `effect.kind === 'placement'` checks with `effect.kind === 'move'`:

  ```ts
  if (effect.kind === 'move') {
    if (effect.unit === 'column') {
      // handle effect.fromIndex -> effect.toIndex
    } else if (effect.unit === 'text') {
      // handle effect.beforeText / effect.afterText
    } else {
      // handle effect.before / effect.after (block | inline | row)
    }
  }
  ```

  - Add `expand?: 'after' | 'before' | 'both' | 'none'` to `schema.textProperty` and `exclusive` to `EditorSchemaProperty`, wired across live typing, authored suggestions, and three-way `merge()`
  - Store dropped `unique: true` inline-split values in `CutTag.kept` instead of parking `FormatTag` entries

- [`18964ab`](https://github.com/udecode/plate/commit/18964ab590f603840b0da7b0e4febccfdf5aa051) by [@zbeyens](https://github.com/zbeyens) – Restore the model caret after removing or reordering blocks in native block-flow views

- [`f74b81b`](https://github.com/udecode/plate/commit/f74b81b31ce7bb6196be67cc3ca4d63e67a9439c) by [@zbeyens](https://github.com/zbeyens) – Preserve `GridCellSelection` across model-owned delete, line-break, and text-input commands and strip table selection edge and row attributes from repeated pagination header mirrors

- [`a6e3fcd`](https://github.com/udecode/plate/commit/a6e3fcd9703aa4e114a1ea1b6427ab2c2209d5c3) by [@zbeyens](https://github.com/zbeyens) – Fix document record updates retaining prior document snapshots in memory, scope mark-leaf parent checks to the target root, and preserve caller node references when `replaceChildren` mints or inherits element IDs

- [`1618d6c`](https://github.com/udecode/plate/commit/1618d6cd757911fcbeeed4756eb8e1d8ced00a7d) by [@zbeyens](https://github.com/zbeyens) – Fix whole-root scans during DOM path synchronization on large multi-root documents.

- [`d7ceeca`](https://github.com/udecode/plate/commit/d7ceecaca9247336ab4eacd1e8fed9ad48da310f) by [@zbeyens](https://github.com/zbeyens) – Fix `PaginationSurface` dropping page-break margins and misaligning virtualized spacers on repeated distant scroll jumps in `VirtualizedEditorContent`

## 54.0.0-beta.33

## 54.0.0-beta.32

### Patch Changes

- [`95e5a46`](https://github.com/udecode/plate/commit/95e5a469ff01f4aac7e939f0bab573d8cf6a5990) by [@zbeyens](https://github.com/zbeyens) – Skip no-op outbox tail rebasing when settling verbatim accepted sync commits

- [`257e8dc`](https://github.com/udecode/plate/commit/257e8dc8444b806676844cf0a4f15277bc44c43a) by [@zbeyens](https://github.com/zbeyens) – Accept React `nativeEvent` composition signals and an optional editor in `isComposingKeyEvent`, re-export `isComposingKeyEvent`, `ComposingKeyEventLike`, and `ComposingEditorLike` from `plitejs/react`, and guard stale-composition teardown and history shortcuts with it.

- [`bc020fd`](https://github.com/udecode/plate/commit/bc020fd309fc827b3b9391ad13e747c0a2326bf4) by [@zbeyens](https://github.com/zbeyens) – Skip unchanged page-break margin re-measurement and batch changed break-boundary checks under a single measuring toggle in `PaginationSurface` so multi-page documents avoid per-break synchronous layout thrashing.

- [`69c1054`](https://github.com/udecode/plate/commit/69c1054db6f18ead8e898945adca3d6c212f3c09) by [@zbeyens](https://github.com/zbeyens) – Add `@media print` break rules for `data-editor-keep-with-next`, `data-editor-keep-lines-together`, `data-editor-page-break-before`, and `data-editor-widow-control`, and re-measure authored block margins across active page-break gaps during incremental pagination reflow.

- [`7de8ec2`](https://github.com/udecode/plate/commit/7de8ec2d70003c6adafbb428c0790c44218e9103) by [@zbeyens](https://github.com/zbeyens) – Preserve focus and avoid void selection when interacting with void toolbars, application widgets, non-inline chrome links, and read-only controls

## 54.0.0-beta.31

### Patch Changes

- [`ad7af03`](https://github.com/udecode/plate/commit/ad7af0315c1c310f906e1dec84d34cf6bc8af541) by [@zbeyens](https://github.com/zbeyens) – Bail out of the fast plain-object clone path for null-prototype objects so native structuredClone prototype semantics match the Hermes fallback.

- [`f0f617b`](https://github.com/udecode/plate/commit/f0f617b691401a34f78bcdc1bf0a0057c6999df6) by [@zbeyens](https://github.com/zbeyens) – Reset paged editable padding and height in `@media print` and exclude trailing splittable table wrapper padding when trimming empty trailing pages.

- [`ac397d5`](https://github.com/udecode/plate/commit/ac397d5ba29dc925ad5f70c984635361653c962c) by [@zbeyens](https://github.com/zbeyens) – Coalesce sustained live plain-text typing commits and support bounded client retry on `onAdmit` refusals with `retryAfterMs`

- [`8ade6e1`](https://github.com/udecode/plate/commit/8ade6e19370cf363df0a635efe62cc28fd6b67d2) by [@zbeyens](https://github.com/zbeyens) – Speed up large-document mounts, table edits, and typing by eliminating per-node hydration hooks, forced viewport layouts, and unnecessary DOM path scans

- [`1268f0f`](https://github.com/udecode/plate/commit/1268f0f44ce34f1472ed87d1889103e00c9498ec) by [@zbeyens](https://github.com/zbeyens) –

  - Add streaming chunked framing and document skeleton/block hydration (`extractDocumentSkeleton`, `workspace.openSkeleton`, `useDocumentSkeleton`, `createWorkspaceSocketCodec`, and opt-in `WorkspaceQueryStore` `storeBlocks`) lifting the 4 MiB sync, storage, and E2EE relay ceiling
  - Add crash-safe chunked offline `storage-outbox` persistence, bounded `BlindRelay.listEnvelopes({ maxResponseBytes })` pagination, client-side chunked E2EE snapshot envelopes (`sealChunkedEncryptedSnapshot`, `openChunkedEncryptedSnapshot`, `createChunkedSnapshotAssembler`, `maxSnapshotPlaintextChunkBytes`), and sparse virtualized viewport primitives (`createSparseHeightMapViewport`, `useSparseHeightMapViewport`, and `VirtualizedEditorContent` `heightHint`/`onViewportRangeChange`)

- [`0c75c85`](https://github.com/udecode/plate/commit/0c75c857b35d8cbfd3385c7252156b31d19e6296) by [@zbeyens](https://github.com/zbeyens) – Unify anchor geometry observers, clip calculation, and single-frame `requestMeasure` batching across node, range, and line-box anchors, fixing cross-realm iframe observers, Shadow DOM scroll updates, and mixed-height visual-row line-edge placement.

- [`9f839db`](https://github.com/udecode/plate/commit/9f839dbff20980c65d0942d6edd77d9667d8771f) by [@zbeyens](https://github.com/zbeyens) – Repeat pinned table header rows across continuation pages in `PaginationSurface`, deducting repeated header height from continuation slices with tall-header guards and rendering non-editable, clipboard-isolated continuation header mirrors that mirror live first-page header edits and hand off to native `<thead>` in `@media print`.

- [`7f862d9`](https://github.com/udecode/plate/commit/7f862d971ac4de70f0a9f25b6e8ec57f1f98fe03) by [@zbeyens](https://github.com/zbeyens) –

  - Eliminate full `<EditorRoot>` re-renders on focus/blur and collapse its internal React context stack to five providers
  - Unify focus-request retry cancellation under one owner so `blur()`, peer focus claims, and unmount teardown cancel pending retries cleanly

- [`da23cf7`](https://github.com/udecode/plate/commit/da23cf7918918e51a2caa05018feca8aa3475d1d) by [@zbeyens](https://github.com/zbeyens) –

  - Fix DOM lookup, scroll, and fragment selection mapping on writable lens views whose first visible block starts past index 0 or uses a named root.
  - Rebind Editable drag lifecycle listeners when a mounted root moves across documents or iframes, and unify mobile visual-viewport shrink detection without extra document selection listeners.

- [`cbdeeb7`](https://github.com/udecode/plate/commit/cbdeeb7b7de22f2a069ed86fcf9b8e2d892ddb71) by [@zbeyens](https://github.com/zbeyens) –

  - Replace `writeDOMSelection` in `plitejs/dom` with editable-scoped `writeEditableDOMSelection`, `clearEditableDOMSelection`, `captureDOMSelection`, `isElementFocused`, and `isNestedEditableOrInput`.
  - Fix lens and authored-preview selection projection, named-root lens lifting, parked bookmark restoration, and history focus without double-lifting.
  - Fix span-closed and anti-diagonal grid selection representative ranges, multi-range primary preservation, and cross-root `move_node` / backward node / frozen marks handling in `SelectionBookmark`.

- [`f624bb3`](https://github.com/udecode/plate/commit/f624bb3741050c67b714b0d4b083c9921cc34e85) by [@zbeyens](https://github.com/zbeyens) – Fix `isAtBlockStart` and `isAtBlockEnd` throwing a cross-root error when selection is inside a secondary content root

- [`5aeec76`](https://github.com/udecode/plate/commit/5aeec765d25c103f50bc0538c17a3a6833c8f50b) by [@zbeyens](https://github.com/zbeyens) – Add `ftsFilterFields` inverted-index scope pre-filtering, `"phrase"` and `-exclusion` query syntax, and automatic CJK/Thai `Intl.Segmenter` word segmentation to `plitejs/workspace/query`

- [`04f3d8b`](https://github.com/udecode/plate/commit/04f3d8b28500b130851b347b97fd5800f3261456) by [@zbeyens](https://github.com/zbeyens) – Cache compiled plugin blueprints, schema declarations, and runtime validation bindings across editor instances, replace Proxy-wrapped frozen collections with native Map/Set subclasses, lazy-initialize plugin stores, and slim table row drag handle rendering.

## 54.0.0-beta.30

### Patch Changes

- [`65c04dd`](https://github.com/udecode/plate/commit/65c04dd5507f833c0a594a98fc3c356fa412f947) by [@zbeyens](https://github.com/zbeyens) –

  - Fix typing slowdown in lens views such as live deck slides: views over the same lens now project each edit once instead of once per view.

- [`e9b33d9`](https://github.com/udecode/plate/commit/e9b33d9f8c68a2dba7cb5f145483cbb4f1e7671b) by [@zbeyens](https://github.com/zbeyens) –

  - Fix a comment thread stretching over replacement content when its text is replaced as part of a larger edit, such as `tx.value.replace` or a remote peer's replace. The thread now re-attaches to its quoted text when the new content still has it, and otherwise reads `status: 'unavailable'` until its text comes back, so typing in the new content no longer rewrites and syncs its comment record on every keystroke.

- [`bbfd676`](https://github.com/udecode/plate/commit/bbfd676226801772002bbb3053599241a992d274) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Android Chrome crash when undoing a newly typed formatted character inside a paragraph
  - Fix Gboard autocorrect leaving partial characters from the original misspelled word in the editor

- [`2b98682`](https://github.com/udecode/plate/commit/2b986822f673e1ed1151cdacb00b92f7ec0c8bce) by [@zbeyens](https://github.com/zbeyens) – Keep all typed characters and DOM sync intact when replacing a cross-paragraph selection on Android keyboards, and scroll the active caret above the soft keyboard when the visual viewport shrinks.

- [`9e54a8d`](https://github.com/udecode/plate/commit/9e54a8dd16647ffd9e151970a8576bce6d7ac7ac) by [@zbeyens](https://github.com/zbeyens) – Upgrade `plitejs/sync/local` to BeeKEM causal `O(log N)` group E2EE (`KeyEpochRecord` v2) and add `blindRelayRoom`, `BlindRelayRoomHost`, and `appendOnlySqliteStorage` to `plitejs/sync/cloudflare` (`BLIND_RELAY_PROTOCOL = 'blind-relay.2'`).

  **Migration:**

  - Replace `verifyKeyEpochChain(epochs, opts)` with `verifyKeyEpochGraph(epochs, { docId, spaceId, trustedGenesisEpochId })`.
  - Pass `previousEpochs` (array of prior epochs) to `rotateKeyEpoch` instead of `previousEpoch`, and pass `{ epochs }` or `{ verifiedGraph }` to `unwrapEpochKey` and `decryptEnvelope`.
  - Replace `status.epochForked` with `status.needsEpochMerge`, `status.headEpochIds`, and `status.laggingWriterCount`; call `mergeEpochs()` to converge concurrent offline admin heads.
  - Replace `rejectStaleEpochWrites` on `createBlindRelay` with `maxStaleEpochLag` (default `0`) and `maxConcurrentHeads` (default `16`), and upgrade relay WebSocket clients to subprotocol `'blind-relay.2'`.

- [`1d0f65a`](https://github.com/udecode/plate/commit/1d0f65a502adbc2a601f0f015247e429f98c95ca) by [@zbeyens](https://github.com/zbeyens) –

  - Export `canonicalJsonString` and `canonicalDocumentDigest` from `plitejs`
  - Add `author` and `origin` attribution on `EditorUpdatePolicy` and `EditorCommit`
  - Add causal replay (`checkout`, `diff`, `blame`, `revert`, filtered `entries`), PLOP v2 attribution hashing, descendant ID remint propagation, and shallow record CRDT convergence to `LocalOplog`
  - Add origin/author-scoped `undo`, `redo`, `revert`, `entries`, `trackedOrigins`/`ignoredOrigins`, parent-liveness `"block" | "skip"` refusals, and overlapping peer delete deduplication to `HistoryPlugin`
  - Add `createWorkspaceUndoManager` and cohort attribution (`author`, `origin`, `txid`) with atomic live-merge rollback and incarnation fencing to `plitejs/workspace`
  - Fix cross-root `NodeKey` uniqueness on shared-object restores and align ordered join/removal review-tree prefix completion with editing

- [`f0f457f`](https://github.com/udecode/plate/commit/f0f457feab5af855ce3f318770439f039c897703) by [@zbeyens](https://github.com/zbeyens) – Speed up initial large-document cold open across schema validation, element ID filling, and document indexing.

- [`602231a`](https://github.com/udecode/plate/commit/602231aeceb11680317b752170bfd571d54ce894) by [@zbeyens](https://github.com/zbeyens) – Keep keyboard `Tab` focus on the enclosing editor root when selection is inside an external text view instead of jumping straight into the external input.

- [`ace719a`](https://github.com/udecode/plate/commit/ace719ae3215184338d1e059d8cf1699ee027148) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Safari spelling and text replacement (`insertReplacementText`) appending the replacement word instead of replacing the target range when the caret is collapsed.

- [`df209a1`](https://github.com/udecode/plate/commit/df209a130ab84fec4abc7c94d3677e8d5a52da33) by [@zbeyens](https://github.com/zbeyens) – Replace `@tanstack/react-virtual` in `plitejs/react/virtualized` with a pure-TypeScript B-tree height map, add `requestMeasure` single-frame DOM read/write batching to `plitejs/react`, add `AnchorGeometry.estimated` for off-screen virtualized targets, add `PageLayoutSnapshot.settled`, window `PaginationSurface` page overlays with viewport-scoped resize observation, and support composing `PaginationSurface` around `VirtualizedEditorContent`

- [`3847901`](https://github.com/udecode/plate/commit/3847901898428e488feadef9ab215338770925f9) by [@zbeyens](https://github.com/zbeyens) – Add pure-JS fallbacks for `structuredClone` and `crypto.subtle.digest('SHA-256', ...)` in headless `plitejs`, `plitejs/sync`, and `plitejs/sync/local` so non-E2EE document editing, sync outboxes, and local oplogs run on React Native Hermes and restricted runtimes without WebCrypto.

- [`396aa63`](https://github.com/udecode/plate/commit/396aa63a30ad026b0d7c473d8610eecbe404bdbb) by [@zbeyens](https://github.com/zbeyens) – Lazily construct plugin read and update namespaces on `createEditorView` reads and transactions so lens views only touch plugins accessed on each keystroke.

- [`203195d`](https://github.com/udecode/plate/commit/203195d5f14c367d7fa597f37e5a68a889118486) by [@zbeyens](https://github.com/zbeyens) –

  - Register the lens runtime host from `defineLens` and `composeLenses` so `<EditorRoot lens>` and `createEditorView(editor, { lens })` work under `"sideEffects": false` bundlers
  - Fix `<EditorRoot lens>` dropping the first visible commits when mounted after earlier commits on the host editor

- [`6058697`](https://github.com/udecode/plate/commit/6058697db5b6980a9a902061dafd5975607fba19) by [@zbeyens](https://github.com/zbeyens) – Add browser multi-tab sync coordination (`createMultiTabCoordinator`, `createMultiTabWorkerHost`, `mountMultiTabSocket`, `coordinatedSyncTransport`, `coordinatedStorageAdapter`, `coordinatedWorkspaceTransport`, `coordinatedWorkspaceQueryStore`, and `m:` virtual-channel socket multiplexing for `SyncServer` and `WorkspaceSyncServer`).

- [`b0e35bb`](https://github.com/udecode/plate/commit/b0e35bbc83fe708a2385d2dde47911436c89d281) by [@zbeyens](https://github.com/zbeyens) –

  - Auto-attribute editor view commits (`createEditorView(editor, { authorId })`) to `commit.author` and preserve record-only immutable steps and surviving mutable record fields across selective undo, redo, and `revert`.
  - Add `authored.read.canRewind(target?)` and `authored.api.rewind(target?)` to selectively roll back authored review decisions across intervening edits and live sync rooms.
  - Add `{ records: 'replace' }` to `tx.value.replace` and `editor.update.value.replace` for local snapshot restore without stale non-retained records.
  - Add `filter`, `onMissingParent`, and `revert` to `useEditorHistory` and re-export causal selective history types from `plitejs/history`.

- [`0d0f121`](https://github.com/udecode/plate/commit/0d0f1218721e07f9dc179a3bf4130db2e4ca8771) by [@zbeyens](https://github.com/zbeyens) – Add resilient range anchors (`captureTextQuoteAnchor`, `relocateTextQuoteAnchor`, `isTextQuoteAnchor`, `isRelativeAnchorOffset`, `RelativeAnchorOffset`), authored-preview view-block mapping (`editor.read.authored.viewBlocks`), and single-frame batched `RangeAnchorGeometry` and `LineBoxAnchors` hooks (`useRangeAnchorGeometry`, `useRangeAnchorGeometryFrame`, `useLineBoxAnchors`, `useLineBoxAnchorsFrame`, `measureRangeAnchors`, `measureLineBoxAnchors`)

- [`e17e345`](https://github.com/udecode/plate/commit/e17e3451a658682d774230d3eacdbcf00cebeb6e) by [@zbeyens](https://github.com/zbeyens) – Add `MultiRangeSelection`, `GridCellSelection`, `SelectionBookmark`, and element-level `NodeDecoration`

  - Add canonical `MultiRangeSelection` (`SelectionApi.multiRange`, `SelectionApi.isMultiRange`) with reverse-order editing algebra and built-in secondary range/caret decorations.
  - Add schema-driven 2D `GridCellSelection` (`SelectionApi.grid`, `SelectionApi.isGrid`, `state.selection.grid()`) with span closure and zero-re-render `NodeDecoration` (`kind: 'node'`) element host painting.
  - Add snapshot-free pure-JSON `SelectionBookmark` (`createSelectionBookmark`, `mapSelectionBookmark`, `resolveSelectionBookmark`, `isSelectionBookmark`) mapping across CRDT, branch, and history transactions.
  - Unify `plitejs/workspace` `MultiBuffer` selection onto `MultiRangeSelection | TextSelection | null` and remove `MultiBufferSelection`.

  **Migration:** Replace `MultiBufferSelection` imports from `plitejs/workspace` with `MultiRangeSelection | TextSelection | null` from `plitejs`.

- [`467e933`](https://github.com/udecode/plate/commit/467e933798a8700975c03a76df5fb3469212b11a) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Android Suggesting-mode word replacements dropping the shared prefix from the recorded deletion and leaving stale DOM text beside the inserted suggestion.
  - Add `anchored` query support to `read.groups` and emit anchor-shift block updates in `AuthoredChangesDelta.blocks` so multi-block suggestion cards anchor to their first shown block across editing and preview views.

- [`411486a`](https://github.com/udecode/plate/commit/411486a417b45bf696f25b38827b1e41d4024626) by [@zbeyens](https://github.com/zbeyens) –

  - Add `plitejs/timeline` deterministic scrubbable 60-fps timeline clock, keyframe track evaluator, and `#1` session/document record-set keyframe binding APIs.
  - Add `plitejs/react` zero-re-render timeline hooks (`useTimeline`, `useTimelineFrame`, `useTimelineSelector`, `useTimelineTrack`) and layout-stable node/toolbar anchor geometry APIs (`useAnchorGeometry`, `useAnchorGeometryFrame`, `useRegisterAnchor`, `createAnchorGeometryOwner`, `measureElementAnchorGeometry`).

- [`859a329`](https://github.com/udecode/plate/commit/859a329fe50684926b3a632dffc7e6380f9ce032) by [@zbeyens](https://github.com/zbeyens) – Add pure synchronous `defineTrigger` and `commitOrigin`, transactional `SyncStorage` outbox (`claimOutbox`, `ackOutbox`, `listOutbox`, `listOutboxRooms`), incremental projection cursors (`getProjectionCursor`, `readProjectionDelta`, `commitProjectionCursor`), durable TTL-leased actor presence (`setPresence`, `listActorLeases`), and fenced idempotent server turns (`ifHead.revision`, `lease`, `idempotencyKey`, `cause`).

  **Migration:**

  - `server.setPresence(...)` returns `Promise<SyncActorLeaseResult>` (`{ ok: true, lease } | { ok: false, reason, actualGeneration }`); check `result.ok` and read `result.lease.generation` for lease-fenced turns.
  - `server.run(...)` narrows durable retries via `result.duplicate === true` (without `result.value`).
  - Custom `SyncStorage` implementations must implement the outbox, projection cursor, actor lease, and `turnReceipt` methods and return `{ ok: true, floor, revision, outbox }` or a discriminated refusal from `settle`.

- [`638ade5`](https://github.com/udecode/plate/commit/638ade5517d1b9462814499867409b5fca0176a5) by [@zbeyens](https://github.com/zbeyens) –

  - Fix touch drag-and-drop on Android Chrome <= 148 dropping plain text instead of moving blocks or inline chips when the browser strips custom drag MIME types

- [`d517524`](https://github.com/udecode/plate/commit/d517524327726a9d13c26c41050dc047b770b15d) by [@zbeyens](https://github.com/zbeyens) – Add opt-in `cascade: true` to `AuthoredDecision` (`at`, `changes`, and `groups`) on `editor.update.authored.decide` to decide requested changes together with required same-author dependencies atomically in one commit and undo step while failing closed as `blocked` on foreign-author or opposite-verdict dependencies.

- [`4a10252`](https://github.com/udecode/plate/commit/4a10252ba8a75a3037cce0b21d37db4b8476a267) by [@zbeyens](https://github.com/zbeyens) – Emit neutral `kind: 'grid'` parts (`action`, `count`, `path`, `type`, `unit: 'grid' | 'row' | 'column'`) from `authored.read.details` and `authored.read.groupDetails` for whole-grid, whole-row, and whole-column changes on schemas declaring `structure: { kind: 'grid' }`, folding matching column-size splices and suppressing ancestor-covered inner grid parts. Exhaustive switches on `AuthoredChangePart` and `AuthoredGroupPart` should handle `case 'grid'`.

- [`6e84aac`](https://github.com/udecode/plate/commit/6e84aac5212c45b60c43cc999ca7e44af3bd0613) by [@zbeyens](https://github.com/zbeyens) – Preserve the leading block type and properties when pasting a multi-block selection into an empty default block

- [`fa93647`](https://github.com/udecode/plate/commit/fa93647a04ee4cf461fd4e866044eef46ab703ec) by [@zbeyens](https://github.com/zbeyens) –

  - Add `isComposingKeyEvent` to `plitejs/dom` for unified IME composition key-event checks.
  - Allow disjoint remote CRDT edits to apply during active IME composition in `SyncClient` and `localSync` while holding and rebasing composition-intersecting edits until composition settles.
  - Reveal occluded carets on mobile soft-keyboard `visualViewport` resize, scroll, and user `selectionchange` events via `requestMeasure`.
  - Support `selection.direction` import authority, cancelable `selectstart.preventDefault()` keyboard vetoes, vertical `writing-mode` caret movement, mixed-bidi visual line-boundary extension, and uncontrolled mounted `EditorRoot` read-only unlocking.

- [`a5e4905`](https://github.com/udecode/plate/commit/a5e49055170a42507e4aaa86f7589870107882f0) by [@zbeyens](https://github.com/zbeyens) – Add `insert` block admission option to `editor.api.dom.drag.resolveTarget`

- [`0915845`](https://github.com/udecode/plate/commit/0915845a7ab812be1e2b70ddcfeb11048c645e0d) by [@zbeyens](https://github.com/zbeyens) – Fix authored resolution bugs where uncollected context references caused missing-context errors and nested cut probes dropped enclosing block merges

- [`e54338e`](https://github.com/udecode/plate/commit/e54338e24259d4b87e4701dc6182254147657b26) by [@zbeyens](https://github.com/zbeyens) – Reduce React component and context nesting during SSR and client rendering to prevent deep-tree stack overflows and hydration mismatches in React 19

- [`0d173ae`](https://github.com/udecode/plate/commit/0d173aedd1c4b9bdc154fcf5e215c2e29486b6c7) by [@zbeyens](https://github.com/zbeyens) – Fix virtualized scroll anchoring, fractional row height measurement, scroll-to-path alignment over unmeasured blocks, and large-reorder height retention in `plitejs/react/virtualized`

- [`3ea0de8`](https://github.com/udecode/plate/commit/3ea0de8d59530b46831f022e01cebfc7a8c85448) by [@zbeyens](https://github.com/zbeyens) – Fix clicking past a trailing inline void so coordinate placement lands in the adjacent editable text node instead of the void's hidden zero-width anchor

- [`c8dc66f`](https://github.com/udecode/plate/commit/c8dc66f72c56b71e3b8414a8b366cfa2d0b3aed9) by [@zbeyens](https://github.com/zbeyens) –

  - Place a visible collapsed caret at the end of a non-void block dropped into another editor so subsequent typing appends instead of replacing the dropped block.
  - Preserve selected text drags across editors in iOS and iPad Safari when touch drag start falls near selection edges, WebKit strips custom drag MIME types, or WebKit emits touch pointerup or zeroed drop coordinates during drag-and-drop.

- [`03fc0e9`](https://github.com/udecode/plate/commit/03fc0e921e0b11db554a30fd74b57fc6d76325a4) by [@zbeyens](https://github.com/zbeyens) – Defer `SyncServer` room editor rollback during `onAdmit` and `onBeforeCompact` until a re-entrant read/write or non-settled exit needs it, avoiding redundant rollback and reapply transactions on accepted commits

- [`1c5e50e`](https://github.com/udecode/plate/commit/1c5e50e4a7cc7f355b7083ef475d2feee5f4a228) by [@zbeyens](https://github.com/zbeyens) –

  - Fix clicking, typing, Backspace and Enter in a lens view whose blocks start after the document's first block, such as a later deck slide. The caret now lands in the view's own blocks instead of throwing `Cannot set selection to a target outside this lens.` or `Invalid text offset`.
  - Fix commands that a lens view runs at an explicit target, such as typing over a selection, while the editor has pending authored changes.

- [`3813744`](https://github.com/udecode/plate/commit/381374475476c8973a56a5f455d66d7007910ca8) by [@zbeyens](https://github.com/zbeyens) – Remote collaborator carets inside a lens view (such as a live deck slide) now land on the block they belong to: `useSyncRemoteCursorGeometry` maps canonical sync presence into the view's coordinates and hides carets the lens does not show.

- [`162dec3`](https://github.com/udecode/plate/commit/162dec3a7cfefc5891f6d297117575fd8eac0517) by [@zbeyens](https://github.com/zbeyens) – Remote collaborator selection highlights inside a lens view (such as a live deck slide) now paint on the text they cover: `remoteCursorDecoration` maps canonical sync selections into the view's coordinates and drops selections whose blocks the lens hides.

- [`76dbc62`](https://github.com/udecode/plate/commit/76dbc62607a4167699a382000fe2eaf146b71631) by [@zbeyens](https://github.com/zbeyens) –

  - Add composable reversible schema-lens combinators (`renameField`, `defaultField`, `wrapNode`, `convertValue`, `renameElement`, `renameRecordSet`, `composeSchemaLenses`, `invertSchemaLens`), `defineSchemaLensGraph`, `translateDocumentWithSchemaLens`, and `translateDocumentChangeWithSchemaLens`
  - Add live multi-version schema evolution via `SyncServerOptions.schemaLenses` without resetting room history, composing with grant `EditorLens`, `getDocument({ schema })`, projection cursor fencing, and Cloudflare Durable Object hibernation
  - Add cross-version replay and `mergeCold` schema translation via `schemaLenses` on `createLocalOplog` and `localSync`

- [`2d7de0f`](https://github.com/udecode/plate/commit/2d7de0f3d630f8d13e9150910268d8c9925abed3) by [@zbeyens](https://github.com/zbeyens) – Route all deep cloning through Hermes-safe `cloneValue`, harden fallback parity for built-in types and `ArrayBufferView` offsets, fix `SelectionApi.text` mark isolation and `SelectionApi.equals` built-in/cycle comparisons, prevent cyclic stack overflow during duplicate-node admission, and freeze fitted ranges on the canonical reuse fast path.

- [`3ce314e`](https://github.com/udecode/plate/commit/3ce314e9d3b2183a215e0b6d7bdf6d1f1b0065ef) by [@zbeyens](https://github.com/zbeyens) – Admit same-lineage, same-version persisted named envelopes across additive schema fingerprint changes in `createEditor` and `tx.value.replace` while failing closed with a schema mismatch error on any lossy fit repair, set canonicalization takeover, unique-value rewrite, lost authored member, dropped record, or validation failure. Keep derived schemas and `History.fromJSON` exact, skip fingerprint-only write-back churn in `openWorkspace` when document content is unchanged, and classify non-wildcard required named roots and preserve-mode property additions as `migration-required` in `diffEditorSchemaContracts`.

- [`1097ec1`](https://github.com/udecode/plate/commit/1097ec16a5cee53ad6937e40c4e6774d0ed1dc61) by [@zbeyens](https://github.com/zbeyens) – Fix Shadow DOM selection writes, writing-mode detection, touch selection hit-testing, and touch press teardown

- [`3d3de0d`](https://github.com/udecode/plate/commit/3d3de0d7c29446bfe0bf2970ce9a130f20f37905) by [@zbeyens](https://github.com/zbeyens) – Add per-section page geometry, paragraph flow break attributes, and `sectionIndex`/`sectionPageIndex`/`section` metadata to `plitejs/pagination` and `PaginationSurface`

- [`121cc48`](https://github.com/udecode/plate/commit/121cc48cbf42b9a8cbf6c8acccf21ffb4de0e60a) by [@zbeyens](https://github.com/zbeyens) – Rejoin the sync room when an unmatched accepted receipt arrives ahead of the client's confirmed version so clients never stall after discarding or resolving a transiently refused batch.

- [`08e1dce`](https://github.com/udecode/plate/commit/08e1dce59d03d9a8d8379be4a49d41876c100107) by [@zbeyens](https://github.com/zbeyens) –

  - Add sub-block `text.mask` support to `defineLens`, pure `projectDocumentChange` and `liftLensChange` (with `authored.intent: 'propose'`), and grant-bound bidirectional `SyncServerOptions.lens` sync with ID-anchored deltas, `txId` echo reconciliation, `projectionToken` fencing, Durable Object cursor restore, and presence coordinate remapping

- [`00623db`](https://github.com/udecode/plate/commit/00623dbf43d121e919fe6b805e15120c7dd511ed) by [@zbeyens](https://github.com/zbeyens) –

  - Add first-class spatial pointer presence (`SyncPresencePointer`, `SyncRemotePointer`, `setPresencePointer`, `remotePointer`, `remotePointers`, `subscribeRemotePointers`, `useSyncRemotePointerIds`, `useSyncRemotePointer`, and optional `pointer` on `server.setPresence`) with O(1) per-peer subscription isolation and `#13` lens / `projectRead` masking; lift sync-grant delegation scale (`SYNC_MAX_DELEGATED_ACTORS = 256`, `SYNC_MAX_GRANT_BYTES = 16384`, `SYNC_MAX_GRANT_META_BYTES = 1024`), add delimiter-terminated `{ prefix, access? }` delegation, lazy per-actor writer/mint allocation, revocation-safe queued draft conversion, and bounded LRU `OutboxHead.delegated` pruning. Note: grants with more than 32 entries or `{ prefix }` entries require upgraded v2 clients, and `sync({ delegatedActors })` throws `TypeError` on invalid entries.

- [`247819c`](https://github.com/udecode/plate/commit/247819c56b7e7c16d5424ba8d216656291b84471) by [@zbeyens](https://github.com/zbeyens) –

  - Remote caret and selection geometry (`useSyncRemoteCursorGeometry` and other range geometry owners) skip ranges in blocks a virtualized editable has not mounted, instead of resolving them against the DOM on every commit. Typing with many collaborators parked outside the window no longer pays per caret.
  - A `tx.value.replace` that puts a block container, such as a table, where the old document had a paragraph now syncs in one commit. The sync server used to refuse it as invalid and roll the writer back.

- [`978a13b`](https://github.com/udecode/plate/commit/978a13bc8c2d15aa7752018b9731c57441a8075c) by [@zbeyens](https://github.com/zbeyens) – Fix clicking interactive controls inside an unfocused editor in Safari focusing the editing host and placing the caret at the document start

- [`9dcd7e0`](https://github.com/udecode/plate/commit/9dcd7e098bbd3031491366e45f8a0a1e99fa9989) by [@zbeyens](https://github.com/zbeyens) – Fix stale Safari selection highlights remaining on cleared table cells after Backspace or Delete

- [`52dfcb0`](https://github.com/udecode/plate/commit/52dfcb0129e0c71046c0bb0d1fdf9069f481f143) by [@zbeyens](https://github.com/zbeyens) – Add pure-TS Z-set incremental view maintenance (`WorkspaceQueryStore.watch` with `filter`, `project`, inner/left/`leftMulti` `hashJoin`, exact `aggregate` with `countDistinct`, and `sortTopK`), native FTS5 `fields`/`orderBy`/`offset` on `searchDocs`, recursive CTE `queryHierarchy` (`ancestors` and `descendants`), Worker `watch` RPC (`workspace-query-v2`), `evaluateRecordFilter` on `plitejs/workspace/query`, and `useWorkspaceQuery` on `plitejs/workspace/react`.

- [`1e7c19d`](https://github.com/udecode/plate/commit/1e7c19dbd67ce6c1a16c3ff514c0139f272cd975) by [@zbeyens](https://github.com/zbeyens) – Speed up typing in a room with many remote carets:

  - Measure a moved caret once per change, instead of again in the render its new position causes and once more after it, so a line wrap that moves 50 carets costs 50 measures instead of 150.
  - Reuse a caret's DOM position while its text is unchanged, so typing elsewhere in the document no longer maps every remote caret back to the DOM on each keystroke.

- [`34a0b8a`](https://github.com/udecode/plate/commit/34a0b8ab37e8bd9cce477b693b0c4bb934ca6555) by [@zbeyens](https://github.com/zbeyens) –

  - Fix typing slowdown in synced rooms that hold a kept edit: each keystroke no longer rewrites every kept edit to the outbox, and a kept edit no longer stores every later change in the room.

- [`49e7bb6`](https://github.com/udecode/plate/commit/49e7bb6b6082b62188b603d790389639e00390ab) by [@zbeyens](https://github.com/zbeyens) – Speed up typing in a synced room with many collaborators:

  - Map each remote caret through a confirmed change once, instead of again on every local keystroke, so leased carets in a large document no longer re-index it per key.
  - Skip resolving the top undo step when a keystroke cannot merge with it, so the first keystroke after a click no longer replays an old undo step through every remote change since.
  - Resolve a collapsed remote caret's DOM position once per measure.

- [`50cc3c9`](https://github.com/udecode/plate/commit/50cc3c98d63db930c1aac835586bec25cd0a19fc) by [@zbeyens](https://github.com/zbeyens) – Add live multi-document `MultiBuffer` excerpt primitives (`createMultiBuffer`, `WORKSPACE_MULTIBUFFER_ORIGIN`, `useMultiBuffer`, `createMultiBufferDecorationSource`, `resolveMultiBufferAnchorTarget`, `useMultiBufferAnchorGeometry`) and optional `mergeWindowMs` coalescing on `createWorkspaceUndoManager` to `plitejs/workspace` and `plitejs/workspace/react`.

- [`0beffb5`](https://github.com/udecode/plate/commit/0beffb51fad8edda5f933d21d0764383104ad584) by [@zbeyens](https://github.com/zbeyens) – Add shared-subtree workspace transclusion primitives (`createWorkspaceTransclusion`, `useWorkspaceTransclusion`, `attachTransclusionPortal`, `detachTransclusionPortal`, `flattenTransclusions`, `validateTransclusionGraph`, and document/slice codecs) to `plitejs/workspace` and `plitejs/workspace/react`.

## 54.0.0-beta.29

### Patch Changes

- [`ed747f3`](https://github.com/udecode/plate/commit/ed747f30fbb04ecbc7935b6e4f8fa689f56f371d) by [@zbeyens](https://github.com/zbeyens) – Add `plitejs/workspace/blobs` content-addressed chunked blob store with `blob:<sha256>` handles, 64-bit streaming SHA-256, object-owned `StorageAdapter` and `FileSystemAdapter` persistence, authorization-domain E2EE signed blob slots (`rewrap` and `reencrypt`), lazy `BlobRemote` sync, fail-closed workspace GC, ref-driven workspace sync, and sniffed-MIME `createBlobUrlCache`.

## 54.0.0-beta.28

### Patch Changes

- [`29cfaa9`](https://github.com/udecode/plate/commit/29cfaa9e2217f1ba7537271f16310807562d270d) by [@zbeyens](https://github.com/zbeyens) – Add `directoryHandleFileSystemAdapter` to `plitejs/workspace` for opening browser File System Access and OPFS directories with `openWorkspaceFilesystemBridge`

- [`d29e880`](https://github.com/udecode/plate/commit/d29e8806518eb1f5d5e8b7c396c8290792f22029) by [@zbeyens](https://github.com/zbeyens) – Add anchored ephemeral `SpeculativeLane` APIs (`openSpeculativeLane`, `getSpeculativeLane`, `getSpeculativeLanes`, `subscribeSpeculativeLanes`, `createSpeculativeDecorationSource`, `speculativePromotion`, `useSpeculativeLanes`, `useSpeculativeLane`) for zero-pollution streaming previews with frame coalescing, IME paint deferral, view confinement, and atomic promotion

- [`670076f`](https://github.com/udecode/plate/commit/670076fee4e1861f7c591ddc0ee97e6cc5f87042) by [@zbeyens](https://github.com/zbeyens) – Add optional `granularity: 'block'` mode to `editor.api.authored.proposeComparison` to emit one independently decidable change ID per changed top-level block in a single atomic commit while preserving admission-protected blocks.

- [`54d46b1`](https://github.com/udecode/plate/commit/54d46b19ecf1764578bdc559b2e0800c8a30f754) by [@zbeyens](https://github.com/zbeyens) –

  - Fix folder authority lock `renew()` and `release()` race so an in-flight atomic-CAS renewal never resurrects a released lock
  - Fix remote presence cursor tracking to project stale peers through evicted ring entries so idle cursors never jump backwards after 64 confirmed edits
  - Fix `SyncServer` room turn serialization so `onAdmit` and `onBeforeCompact` hooks calling `server.*` methods never deadlock
  - Fix sync outbox `waitDurable()` to flush pending writes after a transient storage failure recovers
  - Fix record CRDT materialization so pure set `remove` after `drop` or `unset` never resurrects deleted records or fields, and preserve combined `set` and `add` deltas in one patch op
  - Fix v4 OT transformation crash when transforming a scalar `set` against a set-valued `add` or `remove`
  - Fix gap-decomposed lens `blocks.toggle()` to evaluate toggle direction across the full selection and return `true` when any visible segment mutates

- [`f32b774`](https://github.com/udecode/plate/commit/f32b774ecfce1d8b9bb90c59cc03b1e3a52c5387) by [@zbeyens](https://github.com/zbeyens) – Persist canonical `PersistedDocument` envelopes in `openWorkspace({ storage })`, widen `WorkspaceCreateEditorContext.initialValue` to `EditorDocumentValue | PersistedDocument`, add `'corrupt-storage'` and `'schema-mismatch'` to `WorkspaceErrorCode`, and enforce fail-closed validation across cold `workspace.importCold()`, `workspace.readDocument()`, `WorkspaceQueryStore`, and `LocalOplog`.

## 54.0.0-beta.27

### Patch Changes

- [`915bf92`](https://github.com/udecode/plate/commit/915bf92c806f50f008796d3fde8e82ebc4abb048) by [@zbeyens](https://github.com/zbeyens) –
  - Add `plitejs/workspace/query` providing a disposable, runtime-neutral SQLite `WorkspaceQueryStore` with external-content FTS5 BM25 search, JSON1 generated columns, keyset pagination, typed record queries and aggregations, and zero-`COOP`/`COEP` Web Worker RPC (`createWorkspaceQueryStore`, `createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`, `compileShapeFilterToSql`, `compileRecordFilterToSql`, `compileFts5Query`, `extractDocumentBodyText`, `WorkspaceQueryError`).
  - Add `Workspace.subscribeDeltas()` and `Workspace.deltaSeq()` on `plitejs/workspace` for atomic O(delta) document and record ingestion without breaking `workspace.subscribe()` early cutoff.

## 54.0.0-beta.26

### Patch Changes

- [`86f655a`](https://github.com/udecode/plate/commit/86f655a07d8ad47f1f7c55dfb70a08caf1f9fe66) by [@zbeyens](https://github.com/zbeyens) – Share one `LocalSyncApi` instance per editor owner across views in `localSync()` so mounting `<EditorRoot>` does not spawn duplicate oplogs or relay subscriptions.

## 54.0.0-beta.25

### Patch Changes

- [`6d52a70`](https://github.com/udecode/plate/commit/6d52a70331b17c5c22e2b561f1d1a627af6122c4) by [@zbeyens](https://github.com/zbeyens) – Add lossless filesystem bridge, single-authority folder locks, recursive element ID rebinding, fail-closed `CloudSafe` frontmatter verification, and cold document import/read support to `plitejs/workspace`

## 54.0.0-beta.24

### Patch Changes

- [`2854149`](https://github.com/udecode/plate/commit/2854149593d7880cb42624bb1502c970213f5411) by [@zbeyens](https://github.com/zbeyens) –

  - Add `plitejs/sync/local` with lock-free `StorageAdapter` drivers (`memoryStorageAdapter`, `indexedDbStorageAdapter`, `opfsStorageAdapter`, `sqliteStorageAdapter`), causal `LocalOplog` with 4-mode export (`update`, `updates-in-range`, `snapshot`, `shallow-snapshot`), cold three-way merge, pure-TS WebCrypto E2EE (`generateDeviceIdentity`, `createGenesisKeyEpoch`, `rotateKeyEpoch`, `verifyKeyEpochChain`, `encryptEnvelope`, `decryptEnvelope`, `deriveEpochSubkey`), `createBlindRelay`, and the `localSync()` plugin.
  - Add optional durable `storage` and `locks` (`createWebLocks`) options to `sync()` and three-way cold-merge recovery for expired offline edits on `plitejs/sync`.
  - Add `openWorkspace({ storage })` and `workspace.flush()` to `plitejs/workspace` for durable multi-document cohort persistence.

- [`cbb8cfe`](https://github.com/udecode/plate/commit/cbb8cfe83a1c9ab967c4fe4a07255c7d86b606c3) by [@zbeyens](https://github.com/zbeyens) – Preserve a touch or pen long-press word selection when a React render reconciles before `selectionchange` fires

## 54.0.0-beta.23

### Patch Changes

- [`76e463f`](https://github.com/udecode/plate/commit/76e463fc73aacbf69c717122b9a58ed9bd8cc813) by [@zbeyens](https://github.com/zbeyens) – Add `plitejs/workspace`, `plitejs/workspace/server`, and `plitejs/workspace/react` for multi-document workspace graphs, lazy `DocHandle` lifecycles, early-cutoff cross-document indexes, Electric-style Shape partial sync with wire ACL and `EditorLens` confinement, and atomic multi-document branches and transactions.

## 54.0.0-beta.22

### Patch Changes

- [`540b348`](https://github.com/udecode/plate/commit/540b348e5c78456a7023b6ba46f11201e0ba911c) by [@zbeyens](https://github.com/zbeyens) – Add inline and block widget decorations, inline and block replace decorations, and atomic range decorations to `Decoration<TWidget>` and `<EditorRoot decorations>`, with DOM offset mapping, atomic keyboard/selection/edit handling, clipboard stripping and model-backed copy, and `DOMCoverage` block folding.

- [`e2ffda0`](https://github.com/udecode/plate/commit/e2ffda0c71dc81a5e8eca6cabbb9a213e14418f9) by [@zbeyens](https://github.com/zbeyens) – Add actionable remediation hints to `EditorSchemaValidationError` when an unknown element uses a renamed v53 type (such as `'p'` instead of `'paragraph'`) or when `'paragraph'` is not registered in the editor schema.

## 54.0.0-beta.21

### Patch Changes

- [`3263784`](https://github.com/udecode/plate/commit/3263784e029063fd39f7d15e49599de290ebc638) by [@zbeyens](https://github.com/zbeyens) –
  - Add writable bidirectional lenses (`defineLens`, `defineRecordLens`, `composeLenses`, `EditorLensError`, `createEditorView(editor, { lens })`, and `<EditorRoot lens>`) for confined, live-editable projections over blocks, subtrees, named roots, and typed records

## 54.0.0-beta.20

### Patch Changes

- [`b37a7d5`](https://github.com/udecode/plate/commit/b37a7d5d410b8c5110b6d0dad2ab743b03d13758) by [@zbeyens](https://github.com/zbeyens) – Add first-class copy-on-write document branches via `editor.branch()` and `isEditorBranch()`, with ABA-free `checkpoint()`/`restore()`, causal `diff()`, and three-way `rebase()`/`merge()` over tree edits, mutable CRDT records, immutable records, shared state, and offline `sync()` rooms.

## 54.0.0-beta.19

### Patch Changes

- [`d99d3ee`](https://github.com/udecode/plate/commit/d99d3eea226afefb948102ed939fa597609a8867) by [@zbeyens](https://github.com/zbeyens) – Fix `createSyncServer` dropping presence frames sent synchronously during `welcome` or immediately after `whenSynced()`

## 54.0.0-beta.18

## 54.0.0-beta.17

### Patch Changes

- [`8ee72e7`](https://github.com/udecode/plate/commit/8ee72e795429f52fee828992188a3c20d3419575) by [@zbeyens](https://github.com/zbeyens) –
  - Add `defineIndex`, `EditorIndexCycleError`, `editor.read.index` / `state.index` / `tx.index`, `useEditorIndex`, and index `dependsOn` entries for demand-driven reactive document and typed-record indexes with Salsa early cutoff, keyed DAGs, and incremental record bucket tables.

## 54.0.0-beta.16

### Patch Changes

- [`b0e7e42`](https://github.com/udecode/plate/commit/b0e7e427a2323a586741aee4e1270395640081c7) by [@zbeyens](https://github.com/zbeyens) – Resolve stored grid nodes inside projected command frames in `AuthoredPlugin` `read.gridLocked`.

- [`b63f05c`](https://github.com/udecode/plate/commit/b63f05c667777015ab476b709b5c67c25834500f) by [@zbeyens](https://github.com/zbeyens) –

  - Allow multiple compatible pending row, column, and independent format changes in one authored table grid, including row revisions that do not cross vertical merge boundaries, while keeping all accept and reject decision orders rectangular.
  - Expose mark-aware `projectLocationMap` on `NativeAuthoredDocumentCapability` and remove the legacy diff-based `projectAuthoredRange` helper.
  - Support closed-schema wildcard named-root families (`prefix:*`, such as `header:*` and `footer:*`) in Plite core schema compilation and document fitting, and extend `plitejs/pagination` `PageSettings` and `paginationPageField` with `orientation`, `customSize`, `columns`, `sections`, `differentFirstPage`, and `differentOddEven`.

- [`ff9f40a`](https://github.com/udecode/plate/commit/ff9f40abf33d01a178a26864d39348d4cbaa8148) by [@zbeyens](https://github.com/zbeyens) –
  - Add typed mutable CRDT record sets (`defineRecordSet`, `SchemaRecordSet` `fields`, `mixins`, `tagField`, `mutable`, `orderField`, `scope: 'session' | 'document'`, `unknownFields`, and per-field `acl` / `scopeTags`) with `read.records.*`, `tx.records.patch`, `commit.changed.records()`, and O(1) `dependsOn: 'records' | { recordSet, id?, field? }` selector buckets.
  - Export base-62 fractional-index utilities (`fractionalKeyBetween`, `fractionalKeysBetween`, `isValidFractionalKey`, `compareFractionalKeys`) and bounded join-semilattice record CRDT primitives (`createRecordStamp`, `compareRecordStamp`, `createRecordCrdtState`, `applyRecordCrdtOp`, `mergeRecordCrdtState`, `materializeRecordCrdtState`).
  - Replace the v4 `set_register` wire step with unified `patch_record` (`put | patch | drop`), store `records['shared-state']` entries as direct JSON `{ value, writeId }` instead of double-encoded strings, and bump `SYNC_RULES` to 12.

## 54.0.0-beta.15

## 54.0.0-beta.14

### Patch Changes

- [`e151464`](https://github.com/udecode/plate/commit/e1514645977ba95f1daaf06542c6f22b03d96379) by [@zbeyens](https://github.com/zbeyens) –

  - Refuse mirrored field fills atomically across default, mixed, post-patch, same-transaction, and exclusive child-root `editor.update` commits when a field or same-name sibling holds a pending authored deletion, while keeping `collaboration`-tagged peer commits and standalone or batch authored review decisions unblocked.

- [`7df6585`](https://github.com/udecode/plate/commit/7df6585a0c520d1a6a56d7bb566d9c8e88cc2b02) by [@zbeyens](https://github.com/zbeyens) – Fix bundler builds failing on missing optional `diff-match-patch-ts` peer dependency when importing `plitejs/authored` or `platejs/react` without `plitejs/diff`

- [`3ee12e6`](https://github.com/udecode/plate/commit/3ee12e63cce565281accbe8279b36bc7dd202ddb) by [@zbeyens](https://github.com/zbeyens) – Keep cross-root selection highlights visible inside child roots after blocks are inserted or split above them

## 54.0.0-beta.13

### Patch Changes

- [`0191834`](https://github.com/udecode/plate/commit/019183459bf9097475e0cf3b8933dd22c6c6a87b) by [@zbeyens](https://github.com/zbeyens) – Preserve builder-recorded V4 steps on plain editing commits when `AuthoredPlugin` is installed so replacing selected text over a concurrent offline deletion keeps every typed letter.

- [`31c2691`](https://github.com/udecode/plate/commit/31c2691aa8ec47e41db888c148a627a220b1968d) by [@zbeyens](https://github.com/zbeyens) – Skip already-prevented and IME-composing keydown events in `useEditorHistory().onKeyDown`

- [`b06aae0`](https://github.com/udecode/plate/commit/b06aae039d1e778998c86d9774bbdd0237b3f0ad) by [@zbeyens](https://github.com/zbeyens) – Allow native browser keys such as Spacebar scrolling in non-editable read-only editors instead of calling `preventDefault()` on keydown.

- [`c4fbf66`](https://github.com/udecode/plate/commit/c4fbf663d08549e346d0b5e168102a6fe37261fc) by [@zbeyens](https://github.com/zbeyens) – Fix Shadow DOM selection, integrity observation, and `textToCaret` resolution across nested shadow roots, stop `onInput` `stopPropagation()` calls from suppressing pending editor input flushes, block modified read-only Delete/Backspace hotkeys on `contentEditable` hosts, fix multi-leaf native text fallback offsets, ignore non-primary `mouseup` events in `onPointerSelectionEnd`, and clean up active Android compositions on root teardown.

- [`33a649e`](https://github.com/udecode/plate/commit/33a649eaecf24b7e49a6afd2a5afcda1a5302228) by [@zbeyens](https://github.com/zbeyens) – Leave auxiliary mouse buttons, secondary clicks on root chrome or blank editable roots, and non-primary mouse drags to the browser

- [`5374e45`](https://github.com/udecode/plate/commit/5374e4536435113fdfced95ebf1a7f98004cee5f) by [@zbeyens](https://github.com/zbeyens) – Leave secondary and auxiliary mouse presses on void and object surfaces to the browser

- [`87d20bd`](https://github.com/udecode/plate/commit/87d20bd7ecd3715e49bc10fa3be9f0b4abfabe26) by [@zbeyens](https://github.com/zbeyens) – Pair shifted merged table cells (`colSpan`/`rowSpan`) in `compare` when covered columns and rows align so edits inside shifted merged cells diff inline instead of replacing the whole cell.

- [`7272c17`](https://github.com/udecode/plate/commit/7272c176b25d44d835c88f3b3c4ae56f59dfa3fe) by [@zbeyens](https://github.com/zbeyens) – Allow draggable button controls inside inline voids to initiate and accept native drag moves, suppress native dragover handling in read-only editors, and measure void drop ranges against the enclosing void host using paragraph direction for RTL.

- [`6ec09da`](https://github.com/udecode/plate/commit/6ec09da6e0dadcc1755f12085bc074641b94d1ff) by [@natamox](https://github.com/natamox) – Fix iOS Safari Enter auto-capitalization on new paragraphs and keep iOS Backspace synchronized with Korean IME composition across all device languages.

- [`e0815bb`](https://github.com/udecode/plate/commit/e0815bb28df33bc7f470c4404512039e4a5c91e7) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve named roots across `state.points.*`, `state.ranges.*`, and character-step reads, and reject mismatched roots in `range()`
  - Land a collapsed caret in the default block after deleting all blocks in a `min: 1` or `prefix` root via `NodeSelection`
  - Deep-freeze `SelectionApi.text` insertion marks and `Anchor.resolve()` values, and accept omitted options in `tx.anchor` and `editor.anchor`
  - Read Shadow DOM selection endpoints consistently across selection import/export and restore partial expanded delete fallback in `beforeinput`

- [`f8d0bdf`](https://github.com/udecode/plate/commit/f8d0bdf2c61ee2fef6943932a76208097147fadd) by [@zbeyens](https://github.com/zbeyens) –

  - Add `'sync-admit'` canonical update tag for `SyncServer` peer candidate admission and surface plugin `EditorRefusalError` refusals as non-abuse `'policy'` receipts with refusal reason codes

- [`a5d6548`](https://github.com/udecode/plate/commit/a5d6548f6aa92e2d6929cab73af970d3600b32ef) by [@zbeyens](https://github.com/zbeyens) –

  - Export `SyncRefusal` and `isSyncRefusal` from `plitejs/sync` to narrow transaction refusals (`'sync-opening'`, `'sync-stopped'`, `'sync-read-only'`, and `'sync-decide-denied'`).

- [`624209c`](https://github.com/udecode/plate/commit/624209cb0b1ce1c3e345c09937db473264724c15) by [@sin6626](https://github.com/sin6626) – Emit `onPointerSelectionEnd` for primary touch and pen taps and touch long-press selections so Format Painter works by touch on Android

## 54.0.0-beta.12

### Patch Changes

- [`87fa537`](https://github.com/udecode/plate/commit/87fa5372d95154c639279eb81c34d68c52c84bce) by [@zbeyens](https://github.com/zbeyens) – Keep authored completion spares across partial decisions in containers whose minimum child count exceeds their default slot count

- [`e7096b5`](https://github.com/udecode/plate/commit/e7096b50b267b805b6dc1aa889a89e4da4ac67b0) by [@zbeyens](https://github.com/zbeyens) – Flatten rich slices on copy-drags into `slice.plainText` blocks consistently with paste, and block native read-only cut defaults even when `clipboardData` is absent.

- [`0ea198c`](https://github.com/udecode/plate/commit/0ea198cd6e03b51ab61855e06b12f8cc87573a44) by [@zbeyens](https://github.com/zbeyens) –

  - Keep pointer caret placement on the clicked text when a sibling inline span on the same line is taller (such as a comment-decorated link, superscript, or subscript)

- [`9ae8d9a`](https://github.com/udecode/plate/commit/9ae8d9aac4986e20a7c171eeb75814719ddde4a8) by [@felixfeng33](https://github.com/felixfeng33) – Fix `editor.api.dom.scrollIntoView` to reveal targets in outer scrollable ancestors and the window when a registered scroll container sits outside the viewport, while keeping smooth-scroll displacement clamped to each container's bounds.

- [`a4811c9`](https://github.com/udecode/plate/commit/a4811c95a5e6a1dc1c61bc0c01fa9875185ad069) by [@zbeyens](https://github.com/zbeyens) –

  - Keep scoped-view `tx.selection.setNodes` calls in the active view root even after an earlier transaction step moved selection to another root.
  - Require matching endpoint roots across stateless range, selection, anchor, and `unhangRange` boundaries so mixed-root ranges fail loudly instead of mutating the wrong root.
  - Normalize endpoint roots in `setSelection` and whole-block landings, preserve `Span` inputs in `stripLocationRoots`, and compare aliased roots against live target roots during block drops from proposed previews.

- [`b7b5f91`](https://github.com/udecode/plate/commit/b7b5f91fc01a263057a345dccc5da389dcbc4941) by [@zbeyens](https://github.com/zbeyens) –

  - Validate, copy, and freeze `SelectionApi.text` output symmetrically with `SelectionApi.nodes`
  - Tighten `LocationApi.{isPath,isPoint,isRange}`, `PathApi.isPath`, `PointApi.isPoint`, and `RangeApi.isRange` to reject sparse arrays, malformed indices/offsets, `Span` passed as `Path`, and cross-root ranges
  - Exclude `NodeSelection` from `useElementSelected({ mode: 'collapsed' })`
  - Prevent `NodeSelection` replacement, deletion, and cut from removing or shifting grid cells out of rows
  - Fix Shadow DOM probe latch recovery, refused parked-export recording, named-root anchor/unhang handling, and move internal `EditorTargetRuntime`/`TargetFreshnessRequest` types from the root barrel to `plitejs/internal`

- [`caeaa41`](https://github.com/udecode/plate/commit/caeaa41bd879e3700fdf87e5184e41ddb53c95cb) by [@zbeyens](https://github.com/zbeyens) –

  - Add `SyncServer.listPeers(room)` and optional/predicate `SyncServer.disconnect(room, match?)` so hosts can enumerate connected peers and refresh or revoke all grants across Cloudflare Durable Object hibernation.
  - Support `{ stop: 'auth' | 'room' }` (`SyncTokenResult`) from `webSocketTransport` `token()` callbacks to halt reconnects with terminal `stoppedReason` instead of retrying permanent access loss.
  - Coalesce contiguous offline edits into one `SyncKeptItem` card on read-only downgrade, outbox reset, or snapshot catch-up instead of creating one kept item per keystroke.

- [`46d35cc`](https://github.com/udecode/plate/commit/46d35ccd392d2910f9ecbf0222201a1efdf4a497) by [@felixfeng33](https://github.com/felixfeng33) – Add non-socket versioned server presence leases (`server.setPresence`), per-actor `SyncGrant.delegatedActors` access policies (`SyncDelegatedActor`), Cloudflare Durable Object `sync_presence_leases` persistence, non-`AuthoredPlugin` delegated plain-edit routing, and exact `epoch` / `version` metadata on read-only `server.run` results.

- [`16c6afc`](https://github.com/udecode/plate/commit/16c6afca8d2f1f16c083aa6a50b9975804206f76) by [@zbeyens](https://github.com/zbeyens) – Add `{ action, at, authorId? }` range/node decisions to `AuthoredDecision`, optional `{ at?, authorId? }` filtering to `read.authored.groups()`, and `kind` filtering to `read.authored.changes()`.

- [`7444992`](https://github.com/udecode/plate/commit/74449922f1afe0432ebe69445fcceeff2f72ffe0) by [@zbeyens](https://github.com/zbeyens) –

  - Fix wire-deserialized v4 `DocumentChange.fromJSON` compound `withdraw + propose` sync admission when withdrawing a structural wrap (at head and across remote gaps)
  - Mint causal `authored-events` for explicit `tx.authored.propose(...)` and `api.authored.proposeComparison(...)` calls
  - Refuse duplicate `tx.authored.propose(...)` calls in the same update and cap `authored-meta` `data` at 16 KiB UTF-8 with no own `__proto__` keys
  - Reuse unchanged named roots and keep live-preview `nodes.byId` / `nodes.byUnique` directory updates O(changed named roots)
  - Forward post-mount `view.api.authored.setView(...)` updates into uncontrolled `<EditorRoot editor={view}>`

- [`bc54649`](https://github.com/udecode/plate/commit/bc54649cc5f4ea1319e5bbe4725a91de2cf2a23e) by [@zbeyens](https://github.com/zbeyens) – Add one-way server room broadcast events (`server.broadcast`, `sync.subscribeEvent`, `SYNC_MAX_EVENT_BYTES`) and the `'collaboration-snapshot'` canonical update tag on true sync snapshot installs. Add bounded `p:` presence metadata (`sync.setPresenceMeta`, `SyncRemoteCursor.meta`, `SYNC_MAX_PRESENCE_META_BYTES = 256`) with bidirectional `projectRead` masking and view-keyed indexed cursor decorations. Bump `SYNC_RULES` to `11` with compound `withdraw + propose` gap admission across client and server, own-actor delegated withdrawal verdicts, narrowed element format-mark staleness checks, container-aware take-back checks, and `suggest`-grant admission for property mutations on an author's own innermost pending insertions (including upload completion).

- [`5a19ae4`](https://github.com/udecode/plate/commit/5a19ae451e66d26fedbbed246830ffd98dbf2448) by [@zbeyens](https://github.com/zbeyens) –

  - Switch `plitejs/sync` to online-first in-memory reconnect buffering with a browser `beforeunload` warning when `unsent > 0`; remove `clearSyncCache`, `SyncPersistenceMode`, `SyncPluginOptions.persistence`, and `SyncStatus.saveFailed`, and rename `SyncApi.resetOutbox()` to `recover()`
  - Enforce `SyncGrant` continuously across read-only state (`core/view-state`), `AuthoredPlugin` Suggesting clamping, `SyncStatus.decide`, live `delegatedActors` revocation, and fail-closed `server.broadcast()` under `projectRead`
  - Add conditional-head CAS to synced `applyDiff()` (`prepareDiff({ editor })` / `merge({ editor })`) and `server.run()` / `server.update()` (`{ ifHead }`), add `'suggest'` recovery to `SyncApi.decide()`, add view-bound `useSyncApi()` to `plitejs/sync/react`, widen `loopbackTransport` `token` to `SyncTokenResult`, and re-export presence metadata types from `plitejs/sync/server`
  - Fix nested human/delegated suggestions mixing actors in `commitAuthoredActors`, in-flight batch stalling after `edit -> read -> edit` grant transitions, and stale kept cards remaining after retried entries settle

- [`04d0e75`](https://github.com/udecode/plate/commit/04d0e759eed0c44902c6eb77f2bbc6ea1d509528) by [@zbeyens](https://github.com/zbeyens) – Export `SchemaPlugin` from `plitejs`, return it from `defineEditorSchema`, and default `EditorCommand` to the core editor without referencing internal types in generated consumer `.d.ts` files.

- [`122ae04`](https://github.com/udecode/plate/commit/122ae04bb97815991f50f64eda81af09a297b16e) by [@felixfeng33](https://github.com/felixfeng33) – Add pure stateless three-way `merge()` and `MergeConflict` / `MergeResolution` / `MergeResult` types to `plitejs/diff`.

- [`76ae983`](https://github.com/udecode/plate/commit/76ae983bb5aa31a2e8aae363bec24b4cf51bfe50) by [@felixfeng33](https://github.com/felixfeng33) – Add `prepareDiff`, `applyDiff`, and `compare({ identity: 'authoritative' })` to `plitejs/diff` for checked selective direct application without suggestions.

- [`5f2895d`](https://github.com/udecode/plate/commit/5f2895dad03641d0a98a878d94fee0bd28c8d7c4) by [@zbeyens](https://github.com/zbeyens) – Preserve matched element IDs, native V4 `move_node` steps, and live anchor mapping across ID-stripped and cross-editor (shifted, differing, asymmetric, or partial element ID) document comparisons, authored imports, and undo; fix shifted mark-boundary tracking in containers and inline-bearing blocks; bound matcher split/join and word-move work on large edits; and improve structural matching for moved items, renumbered lists, short paragraphs, cross-moved sections, and moved table columns.

- [`bd9256f`](https://github.com/udecode/plate/commit/bd9256faa7129bf9f2ccc4848e08457890c41d66) by [@zbeyens](https://github.com/zbeyens) – Fix shared content-root loss checks on block copies, enforce non-writable block and file transfer guards uniformly, fix RTL horizontal drop edge and indicator geometry, and guard inline-void drag starts without adjacent text siblings.

- [`e02d156`](https://github.com/udecode/plate/commit/e02d1564a354f988ca6379878b43bdf5cb4ef9b4) by [@zbeyens](https://github.com/zbeyens) – Export `BrowserHandleRead` from `plitejs/testing` for typed read access to the browser handle attached under `BROWSER_HANDLE_KEY`.

- [`2de2c33`](https://github.com/udecode/plate/commit/2de2c33f9e17ce053ef09a74795d801adbb0c67a) by [@zbeyens](https://github.com/zbeyens) – Allow built-in keyboard actions to run when an `onKeyDown` handler calls `event.stopPropagation()` without `event.preventDefault()` or returning `true`

- [`64bdbc2`](https://github.com/udecode/plate/commit/64bdbc2db61f92ab592db790f5b2306ea873b738) by [@zbeyens](https://github.com/zbeyens) –

  - Fix leaked keyboard and pointer listeners and stale press state on unmount or root swap during Shift selection extension and read-only presses
  - Fix Shadow DOM selection lookup and `getComposedRanges` unwrapping in `editor.api.dom.resolveVisualPoint` and multi-editor Shadow DOM `selectionchange` routing
  - Ignore cross-realm form input `selectionchange` events inside mounted editors

- [`a705114`](https://github.com/udecode/plate/commit/a7051142fa9baccf707de2ffb2348f4c7d0f0896) by [@felixfeng33](https://github.com/felixfeng33) – Route `DOMEditor.textToCaret`, `DOMEditor.resolveRange`, `isSelectableDOMSelection`, and `react/editable/` selection readers through Shadow DOM `getComposedRanges`, fix Android zero-width span cleanup (`textContent`), clear `activeSelectionExport` and advance `syncSelectionRepairId` on root swap/unmount, and collapse duplicate keydown classification into single-pass `resolveEditableKeyDownClassification`.

- [`7a2234c`](https://github.com/udecode/plate/commit/7a2234cd2bf26a709c0644e46c59c39466bb1f17) by [@zbeyens](https://github.com/zbeyens) –

  - Reject malformed `records['shared-state']` entries (missing/extra keys, empty `writeId`, or non-JSON `encoded`) fail-closed across `createEditor`, `schema.assertDocument`, `schema.fitDocument`, and `tx.value.replace`.
  - Remove legacy pre-release v1-v4 node selection decoders from history selection decoding and zero-pad `fingerprintEditorJson` output halves to fixed width.

- [`26c9b72`](https://github.com/udecode/plate/commit/26c9b728f5bc65535c1e1e04a6ffbd4d9ad35569) by [@zbeyens](https://github.com/zbeyens) –

  - Add `SchemaRecordSet.ownerField` to enforce per-author record ownership under `access: 'suggest'` grants
  - Protect `namedBy` record sets under `access: 'suggest'` (put-if-absent and drop only when unreferenced) and refuse `set_register` writes to owned or `namedBy` sets
  - Allow `propose-only` views to write `suggestWritable` record sets

- [`914d9ae`](https://github.com/udecode/plate/commit/914d9aec2b3e75503a257b71c725fe214dba7d69) by [@zbeyens](https://github.com/zbeyens) –
  - Fix v4 replay container validation to check the post-rebase document instead of the pre-rebase base, and reject `set_props` steps that mutate reserved element `id` properties during v4 step validation
  - Enforce consistent created element ID collision checks across scoped and `computeAfter: false` v4 rebases, and replace ID-changed elements with balanced element replacements under `preserveElementIds`

## 54.0.0-beta.11

### Patch Changes

- [`d89a2e2`](https://github.com/udecode/plate/commit/d89a2e206a29e27b27b7cc0190560f9ea9367d75) by [@zbeyens](https://github.com/zbeyens) –

  - Guard void-boundary backward delete against read-only elements, write vetoes, isolating/void targets, and schema containment across both commands and `tx.text.deleteBackward()`
  - Preserve named-root selection on start-of-block breaks, `NodeSelection` node transforms, and struck-content break/soft-break landing
  - Guard `transposeCharacter` against `NodeSelection` and read-only targets
  - Fix grid-edge `insertNodes`/`splitNodes` landing, whole-document `[grid, p, grid]` landing, cell-end void range removal, and required-remainder caret placement on top-level whole-block deletion

- [`41d3b85`](https://github.com/udecode/plate/commit/41d3b8597f6cde4193805543c402c43712c0355b) by [@zbeyens](https://github.com/zbeyens) –

  - Reconcile named-root value updates in the mounted browser handle without mutating immutable element `id` properties.

- [`83a379e`](https://github.com/udecode/plate/commit/83a379ea865a4d060e08065943b654376f2c2265) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `tx.history()`, `tx.history.hasUndo()`, `tx.history.hasRedo()`, and `tx.history.pending()` inside active `editor.update((tx) => ...)` transactions (and strip `txOnly` controls in `editor.read.transaction` specs)
  - Avoid bumping `editor.read.history().revision` on skipped or remote commits when both undo and redo stacks are empty

- [`79a1ba7`](https://github.com/udecode/plate/commit/79a1ba7028d32d1bae90e610b0d20653db6d548f) by [@zbeyens](https://github.com/zbeyens) – Remove unreachable `projection`, `policy`, `ComparisonEvidence`, `ComparisonSnapshot.fingerprint`, `ComparisonCorrespondence.id`, and dead lineage diagnostic codes (`expired-lineage`, `identity-hint-rejected`, `incompatible-schema`) from `plitejs/diff`, and validate snapshot payloads directly in `editor.api.authored.proposeComparison`.

  **Migration:** Remove `projection` from `compare(...)` calls (project authored documents first with `projectAuthoredDocument` from `plitejs/authored`) and stop reading `comparison.policy`, `snapshot.projection`, `snapshot.fingerprint`, `change.evidence`, `correspondence.evidence`, or `correspondence.id`.

- [`77f4cbe`](https://github.com/udecode/plate/commit/77f4cbebd70190fecbaaa1520685ee02a7ebee67) by [@zbeyens](https://github.com/zbeyens) –

  - Isolate speculative `assignFreshNodeKey` and `setNodeKey` writes inside the active overlay and keep overlay-backed snapshot indexes out of the global cache
  - Fix read-value isolation for frozen containers holding mutable built-ins, array expando properties, and `Date`/`Map`/`Set`/`SharedArrayBuffer` values nested past depth 16
  - Enforce `contentMarks: false` in string-key `editor.read.schema.getProperty` reads and reject voids and mixed block/inline siblings in `canPlaceAtPath` on undeclared parents
  - Bound reserved element ID minting retries and throw when a generator produces `undefined` or exhausts fresh IDs instead of returning an empty string or falling back to `fill.*`
  - Omit `structure` from `SchemaTextBlockOptions`, reject forbidden keys (including explicit `undefined` and union branches) on `schema.element.textBlock`, make `schema.content` namespace-only, preserve schema descendant lookup on `ReadValue<V>`, and add optional per-root typing to `EditorDocumentValue<V, TRoots>`

- [`8aa43dc`](https://github.com/udecode/plate/commit/8aa43dcb9ea8ed1d36836e5912901413d277a03b) by [@zbeyens](https://github.com/zbeyens) –

  - Pass live `EditorCoreStateView` as the second argument to `nodeWriteVeto` contributors
  - Publish and swallow `EditorRefusalError` cleanly when `dispatchCommand` runs outside an active transaction

- [`7061453`](https://github.com/udecode/plate/commit/7061453ff6c5539202aacba201af940c8d5e3e61) by [@zbeyens](https://github.com/zbeyens) –

  - Evaluate `plugin.api(...)` once per publication on the main editor instead of twice, keeping the same API object identity across activation callbacks and post-commit reads while preserving per-view evaluation on `createEditorView`
  - Treat inline array literals with equal ordered plugin sequences in `definePluginCompartment().of([...])` and `tx.plugins.reconfigure` as no-op swaps instead of re-publishing the configuration

- [`af08a8e`](https://github.com/udecode/plate/commit/af08a8ec008f9ea86dd439f4d1405040263954d3) by [@zbeyens](https://github.com/zbeyens) –

  - Deliver `subscribeCommit` and plugin `on.commit` notifications in commit-version FIFO order during re-entrant updates
  - Fix `sameResult` comparison for frozen plain objects containing `text` or `children` properties
  - Route `usePath` and `useElementSelected` through the shared selector store and isolate duplicate detached projection node keys
  - Remove `editor.read.ranges.project` and `ProjectedRangeSegment`

- [`7fc27f7`](https://github.com/udecode/plate/commit/7fc27f723ca6eaa5d9c62f9f55701f961ac99db9) by [@felixfeng33](https://github.com/felixfeng33) – Forward the third `options` argument in `editor.update.plugins.reconfigure(compartment, input, options)` so schema migrations run during direct plugin reconfiguration.

- [`bdb0124`](https://github.com/udecode/plate/commit/bdb0124a111ce5753a7c6f60f733a04090dd72ed) by [@zbeyens](https://github.com/zbeyens) – Narrow `EditorStateField`, `EditorEffectType`, and `EditorUpdateAnnotation` into frozen opaque handles, remove `valueCodecs`, `defineEffect({ collab })`, `StateFieldCollabPolicy`, `SerializedEditorValue`, `SerializedEditorEffect`, and `field.effect`, and treat decoded `undefined` uniformly as absent

  - Narrow `EditorStateField<TValue>`, `EditorEffectType<TValue, THistory>`, and `EditorUpdateAnnotation<TValue>` to frozen opaque handles (`key` plus `name` on state fields) without exposing internal runtime callbacks (`serialize`, `deserialize`, `compare`, `initial`, `persist`, `history`, `collab`, `reduce`, `effect`, `invert`, `map`, `combine`), and drop the `TEncoded` type argument from `EditorEffect<TValue, THistory>`
  - Remove `valueCodecs`, `defineEffect({ collab })`, `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect` from `plitejs`
  - Treat `persist.decode` and `legacyDecoders` returning `undefined` uniformly as absent (`initial`) across cold load, late install, captured views, persisted completion, `TransactionSpec` replay, and `tx.value.replace`

  **Migration:**

  - Replace `{ ...valueCodecs.string, version: 1 }` and other `valueCodecs` presets with direct inline `persist: { decode, encode, version }` declarations on `defineStateField` and `defineEffect`.
  - Update explicit generic annotations from `EditorStateField<T, TEncoded, TCollab>` to `EditorStateField<T>`, and from `EditorEffectType<T, TEncoded, THistory>` / `EditorEffect<T, TEncoded, THistory>` to `EditorEffectType<T, THistory>` / `EditorEffect<T, THistory>`.
  - Remove `collab` from `defineEffect` options and remove imports of `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect`.
  - Seed default field values through `defineStateField({ initial })` or `tx.setField(field, value)` instead of `meta: { [field.key]: field.serialize(...) }`, and update fields with `tx.setField(field, value)` instead of reading `field.effect`.

- [`49d5e7a`](https://github.com/udecode/plate/commit/49d5e7a04bdde3d777d3c55a77818f3d11185877) by [@zbeyens](https://github.com/zbeyens) –

  - Update `SyncStorage` with monotonic `(epoch, head, revision)` CAS fencing (`settle` now returns `SyncSettleResult`, `checkpoints` returns `CheckpointMeta[]`, `reset` accepts optional `expected` and returns `SyncRoomUpdateResult`, and `peek()`, `readSnapshot()`, and `updateSchema()` are required for custom adapters), immutable writer marks/receipts, and automatic legacy Durable Object SQLite migration in `plitejs/sync/cloudflare`
  - Add lineage-ordered named schema evolution (`updateSchema` and `migrate`), `OutboxHead.schema` kept recovery, and public `unload` / `checkpointEvery` options on `createSyncServer`
  - Add `SyncGrant.meta`, async `onAdmit` policy admission (`'policy'` + `code`), two-mode `projectRead` with turn-free fail-closed `server.getDocument`, ordered out-of-turn `onSettled`/`onRefused` observers, and `retentionMs`/`onBeforeCompact` history archival
  - Add dependency-free `plitejs/sync/postgres` exporting `postgresStorage` and `postgresSyncSchemaSql`
  - Add optional SSR hydration via `initial?: SyncDocumentSnapshot` on `sync()` and digest verification in `hello`

- [`ee4dfda`](https://github.com/udecode/plate/commit/ee4dfda0b6360520c57684ab0fc42d530cc6a741) by [@zbeyens](https://github.com/zbeyens) – Make `tx.roots()` callable inside transactions, spec builders, and `editor.can` dry runs to read draft roots without mutating committed root caches. Isolate throwing post-commit admission, guard publication, and queued notification callbacks so committed listeners and `afterCommit` still run, enforce allowlisted `editor.update` bounds for `changes`, `plugins`, `records`, and `roots`, and strip nested `txOnly` controls recursively in spec builders and dry runs.

## 54.0.0-beta.10

### Patch Changes

- [`abfc9a4`](https://github.com/udecode/plate/commit/abfc9a41572dc4dd5e46ed7014c1c51df12e9dbe) by [@zbeyens](https://github.com/zbeyens) –

  - Classify WAI-ARIA widgets inside `contenteditable="false"` chrome (including SVG role widgets) as interactive controls so outer editor focus and keyboard handlers yield to them.
  - Resolve live-region speaker focus per focused browsing context across iframes.
  - Gate `aria-multiline` and `aria-readonly` on `EditorContent` by WAI-ARIA 1.2 role compatibility when a caller overrides `role`.
  - Resolve void nodes across open Shadow DOM boundaries in `DOMEditor.resolveNode`.

- [`c591cd0`](https://github.com/udecode/plate/commit/c591cd0613a1f001ec0b934b4556ea5f779a551a) by [@zbeyens](https://github.com/zbeyens) –

  - Keep `editor.can` dry runs from firing plugin `on.transactionChange` listeners, marking the live DOM node map dirty, or advancing the live element ID counter.
  - Resolve `joinKeepsPrefixOccupant` against the provided state's root when evaluating the main root while the editor's live selection is in a named root.

- [`951e6b1`](https://github.com/udecode/plate/commit/951e6b1bffba2ddee0d72d2fcd9e4e8b6af6d367) by [@zbeyens](https://github.com/zbeyens) – Return `undefined` or `false` instead of throwing when reading ranges, adjacent points, or edge checks on an empty container element such as a `rowSpan`-covered table row.

- [`91be3d4`](https://github.com/udecode/plate/commit/91be3d4d8c3f5defee24353a5e88f9df3c5cf378) by [@zbeyens](https://github.com/zbeyens) –

  - Forward caller `onInputCapture` and `onKeyDownCapture` handlers on editable roots

- [`0a9ee2d`](https://github.com/udecode/plate/commit/0a9ee2d18f087f37fd5d642071ebc683c863f7bb) by [@zbeyens](https://github.com/zbeyens) –

  - Add `access: 'read'`, optional `expiresAt`, `server.updateGrant`, `server.disconnect`, and `onError` to `plitejs/sync/server`
  - Move auth tokens out of `Sec-WebSocket-Protocol` into protocol v2 `hello` and `reauth` frames (`SYNC_PROTOCOL = 2`)
  - Add discriminated `SyncStatus` (`opening | connecting | connected | offline | stopped`), core write admission, `restart()`, `whenSynced()`, `resetOutbox()`, and lossless `SyncKeptItem.text` / `exportChange()` to `plitejs/sync`
  - Add row-per-batch IndexedDB outbox (`editor-sync-outbox-v2`), cold-boot `(room, actor)` LRU snapshot cache (`clearSyncCache`), drain-time plain text coalescing, and browser lifecycle / 50 ms presence throttling
  - Persist Cloudflare Durable Object connection state in SQLite (`sync_connections`) with `< 128 B` attachments, subclass-safe `alarm()`, `ping`/`pong` auto-response, and typed `SyncRoomHost<TServer>.server`

- [`3dd2aca`](https://github.com/udecode/plate/commit/3dd2aca24c8ed6b341f9ac265f906e0999c957e4) by [@zbeyens](https://github.com/zbeyens) – Normalize drag auto-scroll speed by elapsed frame time and avoid redundant selection clears and full-document mark scans during block selection drags.

- [`5b82e78`](https://github.com/udecode/plate/commit/5b82e78d4060c83c3151151639af8eeb5d090614) by [@zbeyens](https://github.com/zbeyens) – Rebase v4 steps over an incremental mutable state instead of re-indexing and cloning the document per pair, and skip stale deferred mouseup selection imports after a newer edit or selection placement.

- [`70edc57`](https://github.com/udecode/plate/commit/70edc57be833ec64ff65067c9d3bb2a19763e190) by [@zbeyens](https://github.com/zbeyens) – Escalate colliding created element IDs across all v4 element-creating step pairs (`insert_node`, `split_node`, `wrap_inline`) during `rebaseV4Changes`, and read `state.records` dynamically in `docViewFromMutableState` so multi-step register rebases see prior register updates.

- [`c006703`](https://github.com/udecode/plate/commit/c006703caf41807bc7e3e95bb3846430aa3b9c3b) by [@zbeyens](https://github.com/zbeyens) – Drop the `lodash` runtime dependency so `plitejs` ships with zero runtime dependencies, and remove eight low-level DOM helpers (`CAN_USE_DOM`, `closestShadowAware`, `getActiveElement`, `hasShadowRoot`, `isAfter`, `isBefore`, `isDOMSelection`, `normalizeDOMPoint`) from `plitejs/dom`.

  **Migration:** Replace those removed `plitejs/dom` helpers with standard browser DOM APIs or `editor.api.dom.*`.

## 54.0.0-beta.9

### Minor Changes

- [`6d42192`](https://github.com/udecode/plate/commit/6d42192fbac7ed9e1cf06ede2782888cb05484c4) by [@zbeyens](https://github.com/zbeyens) – Move `editor.api.dom.resolveDropTarget` to `editor.api.dom.drag.resolveTarget`, add lossless anchor-preserving `editor.api.dom.clipboard.cut`, fold `DOMEditorClipboardCapability` into `DOMClipboardApi`, strip embeds from handle drag previews, populate `DataTransfer` for read-only drags, scale `paddingSide` on zoomed roots, and guard drag scroll repaints by session and owner.

- [`4e2c7f5`](https://github.com/udecode/plate/commit/4e2c7f5cd3148017ce3c32d977cb94f84e55f43b) by [@zbeyens](https://github.com/zbeyens) –

  - Add fingerprint-neutral `slice: { plainText?: boolean }` on block text element schemas, flattening semantic pastes at the top of `planPaste` (dropping `slice.roots`) and skipping rich clipboard formats only when `text/plain` differs from `text/html`.
  - Make external drops atomic on refused, no-op, and non-writable targets, and fix `eventCarriesBlockFragment` to unwrap shared open block ancestors before checking for block payloads.
  - Replace `BaseCodeBlockPlugin`'s three paste-flattening hooks with `slice: { plainText: true }` and guard `InputRulesPlugin` `insertData` rules against exact Plite clipboard slices.

- [`ea41af5`](https://github.com/udecode/plate/commit/ea41af5d2dfc4ed8e4cee09edf79cba205428d3c) by [@zbeyens](https://github.com/zbeyens) – Add `{ intent?: TransferIntent }` to `editor.read.transfer.check`, refuse non-writable text transfer sources and targets before commit, and verify owned content-root integrity on range transfers.

### Patch Changes

- [`4d4154c`](https://github.com/udecode/plate/commit/4d4154ce856834c94fba1788c66f634bde5286e8) by [@zbeyens](https://github.com/zbeyens) – Replace `<PagedEditorContent />`, Pretext off-DOM layout engines (`measurePages`, `createPretextPageLayoutEngine`, `createEstimatedPageLayoutEngine`, `usePageLayoutFragments`), live 2-up spread mode, and the `@chenglou/pretext` peer dependency with a zero-remount native-DOM `PaginationSurface` wrapper, `usePageLayout(editableRef)`, and `useTableRowPageBreak(element)` over standard `<EditorContent />`.

- [`ef4c7e5`](https://github.com/udecode/plate/commit/ef4c7e58008c8b0c792aa01d88f8be87ccabeca8) by [@zbeyens](https://github.com/zbeyens) – Collapse `RenderTextProps` back to a single host type by removing `RenderTextHostProps`, `RenderTextPieceProps`, and `piece`, and delete legacy paged-projection, soft-line-end, view-line, and placed-drag internals from `plitejs/dom` and `plitejs/react`.

- [`d6fc49f`](https://github.com/udecode/plate/commit/d6fc49f8adef848addf49020c923a80cbb9067eb) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Android `insertReplacementText` over non-DOM-sync text so it replaces the expanded target range instead of inserting at the collapsed caret.
  - Fix Korean and Android composition replacements with explicit toggled marks so mark-on and mark-off states apply to expanded syllable replacements in one undoable edit.
  - Fix Android fallback selection reads inside Shadow DOM roots by reading the shadow-root selection before falling back to `window.getSelection()`.
  - Fix Android cross-root `beforeinput` routing to redirect sibling-root selections to the target root editor and skip duplicate desktop `insertText` probing when no `onDOMBeforeInput` handler is attached.
  - Fix Android line rebuild resolution for nested blocks and inline elements so `rebuildLine` remounts the lowest enclosing block(s).

- [`15809ad`](https://github.com/udecode/plate/commit/15809ad682051b2b52758ac1020ecdceae058a34) by [@zbeyens](https://github.com/zbeyens) –

  - Add `replace` option to `tx.nodes.wrap` to replace existing inline wrappers per block atomically without unwrapping refused blocks
  - Add `editor.read.schema.canWrap` to check whether an element can wrap or land at a target location

- [`2647b18`](https://github.com/udecode/plate/commit/2647b18b388e93da39b4f994b7e48ec2fd4962cb) by [@zbeyens](https://github.com/zbeyens) – Stop narrowing `createEditor` and `useCreateEditor` document types from `initialValue`, remove `EditorValueFromOptions` and `PluginsFromOptions` from public root exports, and fix `useCreateEditor` inherited option handling

  **Migration:** Seeded editors without a schema plugin now infer broad `Value` (assignable to `Editor`). Pass an explicit value type parameter (`createEditor<MyValue>()` or `createEditor<MyValue, typeof plugins>({ plugins, initialValue })`) or install a schema plugin when you need a narrower document type.

- [`cd3128c`](https://github.com/udecode/plate/commit/cd3128c67d5f41caaecf4f4f41ffa37709b83e90) by [@zbeyens](https://github.com/zbeyens) – Avoid whole-block stringification on plain typing in `subscribeTypedText` and reject non-collapsed selection replacements in Suggesting mode

- [`97deee1`](https://github.com/udecode/plate/commit/97deee16613bc1b94317f4876bf209f6eddee701) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `editor.anchor.save`, `editor.anchor.restore`, and `EditorDocumentRange` (persist plain ranges or feature-level anchors beside the document and recreate live runtime anchors on load)
  - Project `anchor.resolve()` through its capture view by default so `anchor.resolve()` matches `anchor.resolve(captureView)` in Authored previews
  - Unify v4 ID-addressed point mapping across live anchors, anchor history recovery, history selection restore, and sync presence (threading the confirmed outbox base through unsent presence batches)
  - Fix `DecorationSource` refresh lifecycle bugs: stop auto-retrying throwing observer pushes outside commits, preserve pending typing and outer observer keys across nested observer pushes, guard freshness resets by generation, and run initial full refresh when `observe()` only refreshes partially or throws synchronously

- [`273b78e`](https://github.com/udecode/plate/commit/273b78e81c72c0e11cf420e6dc833c65a96bab31) by [@zbeyens](https://github.com/zbeyens) – Preserve `authorId` in `<EditorRoot>` and `createPliteRootEditor`, isolate `<EditorStatic>` foreign-document authored reads, move `projectAuthoredRange` to `plitejs/internal`, and move `createAuthoredPlugin` and `AuthoredTestOptions` to `plitejs/testing`.

- [`8c37372`](https://github.com/udecode/plate/commit/8c37372655d68dfdb2661568141a517659177775) by [@zbeyens](https://github.com/zbeyens) – Remove unused `insertFragmentData`, `insertTextData`, `dom({ clipboard: false })`, `tx.dom.insertData`, `DOMClipboardInsertDataHandler`, `DataTransferFormatPhase`, six internal `plitejs/dom` clipboard helpers, and five dead `plitejs/internal` slice exports.

- [`12abcd6`](https://github.com/udecode/plate/commit/12abcd6eba77baaa963c67812edab6ca874d8805) by [@zbeyens](https://github.com/zbeyens) – Add `AuthoredChange.incarnations`, `authored.read.groupMembers(groupId)`, and optional `incarnation` filtering on `authored.read.outcome(id, incarnation?)`, plus internal element-ID minting admission and authored projection helpers used by Plate comments, migrations, and DOCX import.

- [`4202bdd`](https://github.com/udecode/plate/commit/4202bddf14cf1443b880f5eb4c0f452d7a51129e) by [@zbeyens](https://github.com/zbeyens) –

  - Fix re-entrant commits delivering a later commit's snapshot to outer `subscribeCommit` and `afterCommit` listeners or rolling `editor.read.lastCommit()` backward.
  - Fix named-root selections leaking onto main-root snapshots built by selection-only commits or cold snapshot reads.
  - Type `BaseEditor.subscribeCommit` with `EditorCommitListener<V>` instead of `EditorCommitListener<any>`.

- [`c276846`](https://github.com/udecode/plate/commit/c27684615cf9604c7130d1929854a3a7a4e1a101) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `projectAuthoredDocument` without `{ editor }` keeping split paragraphs and links apart in the `accepted` projection
  - Fix `proposeComparison` blocking when plugin corrections append blocks or when a comparison merges table cells

- [`84e1614`](https://github.com/udecode/plate/commit/84e1614bea549878eed2e23198d7a607f3fa1c35) by [@zbeyens](https://github.com/zbeyens) –

  - Move `readEditorSchemaContract`, `diffEditorSchemaContracts`, and the `EditorSchemaContract*` types off `plitejs` onto the new public headless subpath `plitejs/compiler`.
  - Remove `restoreEditorSchemaContract`, `compileEditorSchemaContract`, and unused compiler exports from `plitejs` and `plitejs/internal`.
  - Slim serialized `EditorSchemaContract` output to `formatVersion: 2` by dropping restoration-only derived tables while keeping a `formatVersion: 1` compatibility reader in `readEditorSchemaContract`.
  - Fix `COMPILED_SCHEMA_CACHE` so `recordSets` callbacks (`namedBy.names`, `keep`) are stripped on cache storage and rebound per editor, and include `contentRoots[slot].structure` in the compiled schema fingerprint (`storageRevision: 4`) and `EditorSchemaDelta` while keeping `storageRevision: 3` contracts readable.

- [`36056dc`](https://github.com/udecode/plate/commit/36056dc89a983328eb9c5a483bb026c9a53d009d) by [@zbeyens](https://github.com/zbeyens) –

  - Fix cross-grid range deletion starting inside a read-only grid and ending inside a writable grid so writable grid cells are preserved cleanly.

- [`d83d8a1`](https://github.com/udecode/plate/commit/d83d8a1602f47017edeeb8981e3301a87977ff3d) by [@zbeyens](https://github.com/zbeyens) – Harden `editor.api.dom.clipboard.cut` against locked owned roots, active reads/updates, authored preview, and focus/selection-only commits during `await`, and report a `lossy` diagnostic when all paste formats are refused.

- [`aee2a86`](https://github.com/udecode/plate/commit/aee2a868f1ac98dfdc4008048333f77e5d4000f9) by [@zbeyens](https://github.com/zbeyens) – Remove `tx.fragment.replace` and `editor.update.fragment.replace` in favor of `slice.replace(ContentSlice.closed(...))`, and expose `slice` on `EditorCorrectionTransaction`.

- [`7c83372`](https://github.com/udecode/plate/commit/7c83372b4a5175a65985e52fe526ed49e04a81c8) by [@zbeyens](https://github.com/zbeyens) – Remove 22 internal DOM marker, Android text-diff, hotkey compiler, and engine-detection helpers from public `plitejs/dom`, and fix `DOMEditor.hasEditableTarget` for interactive controls inside read-only and writable editors.

  **Migration:** Inspect `data-editor-*` DOM attributes directly when checking rendered DOM elements (or use `NodeApi`, `ElementApi`, and `TextApi` from `plitejs` when checking model nodes), use `isHotkey` from `plitejs/dom` instead of `createCompiledHotkeyMatcher`, and check `event.detail === 3` instead of `TRIPLE_CLICK`.

- [`d75f0fb`](https://github.com/udecode/plate/commit/d75f0fb452e87bc7601c124345a257fd24be1d1e) by [@zbeyens](https://github.com/zbeyens) – Remove `DocumentChange.transform`, `DocumentChange.prototype.correct`, `DocumentChange.primaryClassification`, `DocumentChange.rootClassifications`, and the `isSetValued` option from `DocumentChange.between`.

- [`7ae7805`](https://github.com/udecode/plate/commit/7ae78059e93c950ed36cce1b788c88d6177afa41) by [@zbeyens](https://github.com/zbeyens) –

  - Unify `editor.api.dom` on one nullable lookup contract by removing `assertDOMNode`, `assertDOMPoint`, `assertDOMRange`, `assertDocumentOrShadowRoot`, `assertEventRange`, `assertNode`, `assertPath`, `assertPoint`, `assertRange`, `findKey`, `hasRange`, `isReadOnly`, and `resolvePath`, and replacing `getWindow()` with `resolveWindow(): Window | null`.
  - Remove `DOMResolutionError`, `Key`, `DOMCoverage`, `DOMCoverageSession`, `DOMCoverageBoundaryEdge`, `DOMCoveragePointResult`, `DOMCoverageMaterializeHandler`, `DOMCoverageMaterializeResult`, `isTrackedMutation`, and `getEditorDOMRoot` from `plitejs/dom`.
  - Isolate `editor.api.dom.resolveNode`, `resolvePoint`, and `resolveRange` per owning view and enforce painted-text freshness on `editor.api.dom.resolveRangeRect`.

  **Migration:** Replace `editor.api.dom.assert*` with nullable `editor.api.dom.resolve*`, replace `editor.api.dom.getWindow()` with `editor.api.dom.resolveWindow()`, replace `editor.api.dom.findKey(node)` with `editor.key(node)`, replace `editor.api.dom.resolvePath(node)` with `editor.read.nodes.path(node)`, replace `editor.api.dom.isReadOnly()` with `editor.api.react.isReadOnly()` (or `editor.read.view.isReadOnly()` for document view policy without the `<EditorContent readOnly />` prop), and replace detached `DOMCoverage.create` calls with `slots.contentBoundary` or `slots.externalText` passed to element renderers (`RenderElementProps.slots`).

- [`164c49d`](https://github.com/udecode/plate/commit/164c49dfca9806b455180aed6ade211ddfa4bd5a) by [@zbeyens](https://github.com/zbeyens) – Allow `DOMDropTargetOptions['files']` to accept a readonly array of `EditorElement` blocks so file drops can validate multi-kind drafts at drop time.

- [`0de8480`](https://github.com/udecode/plate/commit/0de8480b7654cb8379c1f06e9a8312360ac6a920) by [@zbeyens](https://github.com/zbeyens) –

  - Move slice deletion from `tx.fragment.delete`, `editor.update.fragment`, `editorCommands.deleteFragment`, `EditorFragmentDeletionOptions`, `EditorTransactionFragmentApi`, and `DeleteFragmentCommand` onto `tx.slice.delete`, `editor.update.slice.delete`, `editorCommands.deleteSlice`, `EditorSliceDeletionOptions`, and `DeleteSliceCommand`.
  - Support single-block `NodeSelection` in `tx.break.exit` and refuse inserting default children into read-only containers or read-only-owned roots.
  - Enforce full-ancestor and owner-root read-only refusal across marks, `tx.blocks.*`, `NodeSelection` deletion, and hanging slice replacements.
  - Unify whole-block landing between commands and raw `tx.text.insert`, `tx.slice.delete`, `tx.break.insert`, and `tx.break.insertSoft`.
  - Guard unselectable block voids on boundary deletion, treat zero-distance collapsed deletes at non-editable nodes as no-ops, prevent extra empty lines on hanging container deletes, stop pulling forward collapsed delete carets into untouched empty non-void inlines, and preserve required prefix occupants on two-block `min: 2` forced-layout joins when a default remainder can build.

- [`e490ae5`](https://github.com/udecode/plate/commit/e490ae5a953a416822fbe374675a0712ee898354) by [@zbeyens](https://github.com/zbeyens) – Add `contentMarks?: boolean` on `SchemaElementInput` (default `true`) so text-admitting elements can reject `role: 'content'` text properties (formatting marks) while keeping `role: 'metadata'` text properties (such as `authored`) legal across schema compilation, contract/fingerprint serialization, `addMark`, mixed-range `toggleMark`, `getProperty`, `tracksPlaces`, and `AuthoredPlugin`.

- [`dca98ac`](https://github.com/udecode/plate/commit/dca98ac7c8cbcdb9c52a11ec0a0d05e03340aecb) by [@zbeyens](https://github.com/zbeyens) – Enforce root-only transfer admission for `slice: { endMatter: true }` elements across block drops, side wraps, and text-range point drops, and let plugins adjust colliding end-matter slices during paste landing.

- [`11b3a12`](https://github.com/udecode/plate/commit/11b3a12459d4541c352eff58300af4324f581f69) by [@felixfeng33](https://github.com/felixfeng33) – Allow `slots.externalText` on non-void text-only blocks whose schema declares `min: 1` without requiring `max: 1`, as long as the rendered element currently holds a single text leaf. Multi-leaf elements (such as code blocks holding pending suggestion marks) can now fall back to native `slots.children()` rendering and remount `externalText` once back to one leaf.

- [`69a42cb`](https://github.com/udecode/plate/commit/69a42cb8b6f113e5693654204d0b4d4f9473c16e) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `ExternalTextDispatchResult`; external-text `dispatch`, `select`, `navigateOut`, and `deleteOut` now return `void` and synchronously reset the view (`changes: null`) when rejected or stale.
  - Reset active external-text compositions (`changes: null`) when the editor or block becomes read-only, and reset on refused `deleteOut` without moving focus.
  - Add `ExternalTextOptions.fallback` so `slots.externalText` falls back automatically to native children in Suggesting mode, when pending authored changes touch the block, or when the block holds multiple text leaves, while preserving read-only external views in authored previews and handing focus cleanly across mode swaps.
  - Add optional `ExternalTextView.scrollIntoView` and `'scrollIntoView'` on `EditorLifecycleError`, and route `DOMEditor.scrollIntoView` for ranges, points, and paths targeting external-text views through internal reveal plus outer `scrollMargin` scrolling.
  - Replace whole-root external-text `querySelectorAll` preflight scans with O(1) per-runtime projection claims (supporting React StrictMode and `<Activity>` transitions), cache structural external-text bindings per snapshot while keeping dynamic non-writable checks live, and preserve adapter sync on re-entrant commits and batched split/unsplit transitions.

- [`ba572f2`](https://github.com/udecode/plate/commit/ba572f221e8c9047a7e3f8300b79f00d186985dc) by [@zbeyens](https://github.com/zbeyens) – Fix Unicode case-folding in literal case-insensitive `NodeApi.findTextRanges`, keep two-axis registered `scrollElement` horizontal scrolling active with `scrollMargin`, and avoid marking failed or deferred decoration refreshes as fresh.

- [`5999853`](https://github.com/udecode/plate/commit/599985367390f10eb3e402ce5b6af7d6b8267522) by [@zbeyens](https://github.com/zbeyens) –

  - Split inline text runs around inline void elements in `NodeApi.findTextRanges` so matches cannot bridge inline voids
  - Fix case-insensitive literal match offsets in `NodeApi.findTextRanges` when text contains characters whose lowercase form changes UTF-16 length (such as `'İ'`)

- [`8c3001b`](https://github.com/udecode/plate/commit/8c3001be87cf7be433f0c3a29e0e87de1c11ecdd) by [@zbeyens](https://github.com/zbeyens) – Fix structural comparison matching and inline diff generation for multi-edit paragraphs, short table cells, shifted void blocks, and inline link delete, merge, wrap, and unwrap edits.

- [`f41097b`](https://github.com/udecode/plate/commit/f41097b7f404d24d38217538c7eabda7d3c7760a) by [@zbeyens](https://github.com/zbeyens) –

  - Add `history: 'isolate'`, `tx.history.isolate()`, and canonical tag `'history-isolate'` for standalone undo steps that block both automatic and explicit merges, and keep `history: 'new-batch'` / `tx.history.newBatch()` open for compatible follow-up edits within `newBatchDelay`
  - Add `History.fromJSON(editor, json, { value })` to validate saved history against a replacement document for atomic `tx.value.replace` + `tx.history.restore`, and report an explicit mismatch error when restored history does not match the committed document
  - Remove internal `unsettle`, `rest`, and `carried` fields from public `Batch`, cut `CarriedRun`, `HistoryBatchJSON`, `HistoryControlTx`, and `SerializedEditorSelection` re-exports from `plitejs/history`, and narrow `HistoryJSON.undos`/`redos` to `readonly unknown[]`
  - Clear history on plugin-removal migrations even when schema identity does not change, isolate different property keys on single-node merges, and avoid cloning retained batches when trimming at `maxDepth`

- [`11a24eb`](https://github.com/udecode/plate/commit/11a24eb3e4a66f5255b8e5f54d48f83310e23245) by [@zbeyens](https://github.com/zbeyens) –

  - Prevent focus settling and selection guards from reclaiming focus from external iframes

- [`23c21ba`](https://github.com/udecode/plate/commit/23c21bad23f3e741e8b72ce036f21aae348348b9) by [@zbeyens](https://github.com/zbeyens) –

  - Remove `SchemaElementShapeFor`, `BaseElement`, `BaseNode`, `BaseText`, `BasePoint`, and `BaseRange`; use `SchemaElementFor`, `Element`, `Node`, `Text`, `Point`, and `Range` instead.
  - Add an optional second element-type parameter to `ElementOf<N, TType>` and export `EditorRuntimeCarrier` and `EditorRuntimeOwnerOf<TEditor>` so `getEditorRuntimeOwner` preserves editor types while stripping view-only `root`.
  - Enforce own-key document root lookups and reject `Object.prototype` root names across document, selection, schema, anchor, history, content-slice, and Yjs boundaries.
  - Fix view scoping on `tx.break.exit`, `view.read.schema.{createDefaultChild,copy,canPlace}`, and `tx.schema.canWrap`, prevent prepared-key residue from discarded specs and rolled-back updates, and deduplicate repeated node references in standalone document views.

- [`8bcb16c`](https://github.com/udecode/plate/commit/8bcb16ca53c2036fd9e01c29d99e98be9b229998) by [@zbeyens](https://github.com/zbeyens) –

  - Add `editor.read.persisted(options?)` to read canonical `{ document, schema, selection? }` envelopes across named roots, `NodeSelection`, authored preview lenses, and captured-document views.
  - Rename `PersistedDocumentInput` to `PersistedDocument`, export `PersistedSelection`, widen `InitialValue<V>` to accept `PersistedDocument<V>`, widen `CreateEditorOptions.initialSelection` to `PersistedSelection`, and accept `PersistedDocument` in `createEditor({ initialValue })`.
  - Remove `readEditorSelection` from `plitejs` (use `editor.read.persisted({ selection: true })` to persist selections) and move `SerializedEditorSelection` to `plitejs/history`.
  - Unify envelope detection to require both `document` and `schema` without `children`, reject `meta.__proto__` on persisted document ingress, normalize `-0` in `valueCodecs.number`, and remove unused persistence exports from `plitejs/internal`.

- [`9e41cf5`](https://github.com/udecode/plate/commit/9e41cf5b5bc832c86ac0609385ac5d282966b099) by [@zbeyens](https://github.com/zbeyens) – Size the empty-block placeholder inside a dedicated `[data-editor-placeholder-container]` wrapper instead of writing an inline `min-height` style onto the editable host element, so CSS `min-height` classes work without `!important`.

- [`1cfe8ca`](https://github.com/udecode/plate/commit/1cfe8ca784476767d6f98e93d27669a4c773d812) by [@zbeyens](https://github.com/zbeyens) –

  - Memoize named content-root reads during plain-text serialization and skip fallback root traversal when an encoder returns output, preventing exponential work and duplicate diagnostics on nested named roots.

- [`8ae1716`](https://github.com/udecode/plate/commit/8ae171652e3b9ec1010433cebf88b2fd8316bdc5) by [@zbeyens](https://github.com/zbeyens) –

  - Reject unknown fields in `definePlugin` with a `TypeError` naming the unknown key
  - Preserve validated compiled schema identity through plugin publication so live compartment swaps match validated schema state

- [`29bcbd6`](https://github.com/udecode/plate/commit/29bcbd62fd52eae12183b302bcb3ebdecc40df9c) by [@zbeyens](https://github.com/zbeyens) – Rename `definePluginSlot` and `PluginSlot*` to `definePluginCompartment` and `PluginCompartment*`, remove `PluginSlotLike`, enforce nominal compartment identity and sound replaceable capability typing, enforce the 3-law `migrate` / `'history-skip'` / Suggesting-mode contract, and tighten view plugin write authority and lifecycle re-entry guards.

  **Migration:** Replace `definePluginSlot` with `definePluginCompartment`, replace `PluginSlot` / `PluginSlotValue` with `PluginCompartment` / `PluginCompartmentValue`, remove `PluginSlotLike`, and read replaceable compartment plugin APIs through `editor.plugin(MyPlugin)` after checking `installed`.

  ```ts
  // Before
  import { definePluginSlot } from 'plitejs';

  const mode = definePluginSlot('mode');
  const editor = createEditor({ plugins: [mode.of(MyPlugin)] as const });
  editor.api.myPlugin.run();

  // After
  import { definePluginCompartment } from 'plitejs';

  const mode = definePluginCompartment('mode');
  const editor = createEditor({ plugins: [mode.of(MyPlugin)] as const });
  const portal = editor.plugin(MyPlugin);
  if (portal.installed) {
    portal.api.run();
  }
  ```

- [`ac8c7cb`](https://github.com/udecode/plate/commit/ac8c7cb1fc8674ba5a1930eed982829cfacb2d5f) by [@zbeyens](https://github.com/zbeyens) –

  - Add headless `writePolicy: 'propose-only'` view confinement on `createEditorView`, keeping writes in `propose` mode out of human undo history and refusing direct mutations, `setView`, `decide`, and React mounting.
  - Propagate `setEditorReadOnly(editor, true)` reactively to derived views and `proposeComparison`, and return `{ status: 'blocked' }` from `history.undo`, `history.redo`, and `history.record` on read-only or `propose-only` views.
  - Add `editor.update.result(policy?, fn)` for structured `committed | unchanged | refused` outcomes without triggering UI refusal listeners, and export `isAuthoredRefusal` from `plitejs/authored`.
  - Add reload-stable `editor.read.revision()` and `editor.read.nodes.revision(id)` (`tx.nodes.revision(id)` inside updates), and restrict named-root `nodes.byId(id)` to the view's own root.
  - Support atomic same-update `tx.authored.withdraw()` + `tx.authored.propose()` with full rollback on empty or refused replacements, block table withdrawals that cover foreign pending marks, and admit compound batches in native sync (`SYNC_RULES = 9`).
  - Add lifecycle-managed per-change `data?: EditorJsonObject` metadata (`authored-meta`) on `tx.authored.propose`, `proposeComparison`, and `AuthoredChange`, bulk `decide({ action, all: true, authorId? })`, narrowed `AuthoredView` union arms, stored-author ownership enforcement on `tx.authored.propose({ changeId })`, and uniform `authoredVeto` enforcement on forced proposals.

- [`e62fe85`](https://github.com/udecode/plate/commit/e62fe85c3ba3a488778234833a06f81c21a2db12) by [@zbeyens](https://github.com/zbeyens) – Reposition range geometry overlays and inactive selection carets when preceding sibling elements mount, unmount, or resize above an editable surface.

- [`bf9b87c`](https://github.com/udecode/plate/commit/bf9b87c35fc8b27c05ba7903d5d0413ea0cd76db) by [@zbeyens](https://github.com/zbeyens) – Clean up `plitejs/react` hook exports and drop caller generics from `useElement`

  - Rename `useElementPath` to `usePath` (keeps returning `null` outside an element renderer)
  - Remove caller type parameter on `useElement(): Element`
  - Remove `useOptionalElement`, `useContentRoot`, `ContentRootController`, and `UseContentRootOptions`
  - Remove `setDOMTextSyncRendererCapability`, `setRetainedTextFlowRendererCapability`, and `DOMTextSyncRendererCapabilityContext` from public `plitejs/react`
  - Remove `any` from `useEditorContext` and `useOptionalEditorContext` return types

  **Migration:** Import `usePath` instead of `useElementPath`, remove `<T>` type arguments on `useElement()`, and replace `useContentRoot` with `slots.contentRoot`, `useChildRoot`, and `useRootChrome`.

- [`18ff3ad`](https://github.com/udecode/plate/commit/18ff3adb651bd676390c4d3ef7cdc06e4d8bbd95) by [@zbeyens](https://github.com/zbeyens) – Fix derived view follow state and unmounted `useEditorRootElement` scoping

  - Preserve live focus, composing, and DOM reach on same-root views derived from `useRootEditor` while keeping source `readOnly` locks
  - Return `null` from `useEditorRootElement` for unmounted non-following views instead of another view's DOM root

- [`3c20b81`](https://github.com/udecode/plate/commit/3c20b81c643bb76c76b66b4eaf86a93fce39bc88) by [@zbeyens](https://github.com/zbeyens) – Add `editor.read.selection.value()` for whole-document semantic selection reads (preserving named roots and `NodeSelection`), add optional `(selector?, options?)` to `useElementPath`, and remove `readEditorSelection`, `useEditorSelection`, `useNodeSelector`, and `useTextSelector` from public `plitejs` and `plitejs/react` exports.

  **Migration:** Replace `readEditorSelection(editor)` with `editor.read.selection.value()`. Replace `useEditorSelection()` with `useEditorSelector((editor) => editor.read.selection(), { dependsOn: ['selection', 'document'] })`. Replace `useNodeSelector` and `useTextSelector` with `useEditorSelector` (using `{ nodeKey }` in `dependsOn`) or `useElementPath`.

- [`3c2d532`](https://github.com/udecode/plate/commit/3c2d53236875b8f418d62e38a29889fe6c4748ee) by [@zbeyens](https://github.com/zbeyens) – Remove `plitejs/yjs` and `defineEffect` shared-effect collaboration hooks (`collab`, `collabReplay`, `collabSnapshot`, `collabTransport`, `getCollabEffects`, `getCollabEffectTypes`), completing the hard cut to native v4 sync (`plitejs/sync`, `plitejs/sync/server`, `plitejs/sync/cloudflare`, and `plitejs/sync/react`)

- [`bfd708c`](https://github.com/udecode/plate/commit/bfd708cf0ad583ed61e71077b2cf3fcc196c5740) by [@zbeyens](https://github.com/zbeyens) –

  - Add `ScrollMargin` and `ScrollIntoViewOptions.scrollMargin` to clear overlays with `scrollMode: 'if-needed'` and merge with CSS `scroll-margin` via `Math.max`
  - Deduplicate commit-triggered decoration reads for node keys an observer already refreshed at the same editor version, keeping first-frame paint fresh while eliminating duplicate reads

- [`b68c1f4`](https://github.com/udecode/plate/commit/b68c1f4a20d0d70d030b736ccb6389a5aa71e263) by [@zbeyens](https://github.com/zbeyens) –

  - Remove the duplicate `SelectionValue` alias (use `EditorSelection`), the one-method `SpanApi` and `SpanInterface` exports (use `LocationApi.isSpan`), and `EditorSelectionTargetOptions`; tighten `LocationApi.isSpan` to reject non-2-length path arrays.
  - Promote persistent `editor.anchor` handles created during a committing `editor.update` into live commit tracking so they map across subsequent commits, while keeping `tx.anchor` and internal transform anchors transaction-scoped.
  - Split document-view snapshot anchors and shared endpoint mapping into dedicated core modules without altering live or history anchor behavior.
  - Preserve named-root metadata when resolving DOM target ranges in `plitejs/react` and recognize expanded target-range boundary spellings (between blocks, next-block offset 0, and adjacent text leaves) without suppressing collapsed cross-block or cross-leaf caret moves.

- [`12f7696`](https://github.com/udecode/plate/commit/12f7696ee57c6937762cc3c966f2825b4269a5e1) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve `editor.read.selection()` object identity (deep-frozen `Range`) across repeated reads, unrelated document, metadata, and state-field commits, and named-root views so React selectors comparing unchanged selections hit `Object.is` with zero deep walk.

- [`8af14ab`](https://github.com/udecode/plate/commit/8af14abf82e9833fc0d3068d3db7d0930d5ea313) by [@zbeyens](https://github.com/zbeyens) – Fix Shift+click selections across nested content roots losing their cross-root selection state when pointer release runs before `selectionchange`.

- [`21b6496`](https://github.com/udecode/plate/commit/21b64962ba74b83736eaf54a8bc3796c2e4722ef) by [@zbeyens](https://github.com/zbeyens) – Store `collab: 'shared'` state fields solely in `records['shared-state']`, isolate non-JSON live state values, add `'configuration'` to `EditorCommitChangeKind`, tighten `StateFieldDescriptor`, and remove `invertEffect`, `mapEffect`, `encodeEditorEffect`, `decodeEditorEffect`, `state.meta()`, and shared `field.effect`

  - Store `collab: 'shared'` state fields only in `records['shared-state']` (migrating legacy `meta` entries on load) so `tx.value.replace`, late install, and multi-peer sync converge on one store
  - Isolate non-JSON live field values (`Date`, `Map`, `Set`, `Uint8Array`, and `SharedArrayBuffer`-backed views) across editor creation, persisted reload, reads, and `useStateFieldValue`
  - Add `'configuration'` to `EditorCommitChangeKind` and remove the `'$configuration'` sentinel from `commit.dirtyStateKeys`
  - Split `StateFieldDescriptor` into `LocalStateFieldDescriptor | SharedStateFieldDescriptor`, model omitted `initial` as `TValue | undefined`, and represent absent transition sides safely
  - Remove `invertEffect`, `mapEffect`, `encodeEditorEffect`, `decodeEditorEffect`, and `state.meta()` (`editor.read.meta()`, `tx.meta()`), and retire `field.effect` on `collab: 'shared'` fields (which now sync and undo exclusively through `set_register` steps)

  **Migration:**

  - Replace `commit.dirtyStateKeys.includes('$configuration')` with `commit.changed.hasAny('configuration')`, and add `'configuration'` to `dependsOn` or `commit.changed.hasAny(...)` checks that relied on `'state'` waking on plugin reconfiguration.
  - Replace `editor.read.meta()` with `editor.read.value().meta` or `editor.read.getField(field)`.
  - Add `persist` and remove `reduce` on `collab: 'shared'` fields, update shared fields via `tx.setField(field, value)` instead of `tx.effects.emit(field.effect, ...)`, handle `undefined` (or supply `initial`) on fields declared without `initial`, and type runtime field parameters as `EditorStateField` rather than `StateFieldDescriptor`.
  - Serialize collaborative changes with `commit.changes.toJSON()` (`set_register` carries shared state fields) and history with `History.toJSON` / `History.fromJSON` instead of calling `encodeEditorEffect` or `decodeEditorEffect`.

- [`ef419a0`](https://github.com/udecode/plate/commit/ef419a0e073513cbe1bc4cb43a96cec9a086d66e) by [@zbeyens](https://github.com/zbeyens) – Add `server.run` to `createSyncServer` for serialized server-side read and write turns with per-actor element ID minting, incremental rollback, and `writePolicy: 'propose-only'` confinement on suggest-only non-deciding grants.

- [`b92cb81`](https://github.com/udecode/plate/commit/b92cb81964e024ed09f7c2ae52dfaa58674ad26e) by [@zbeyens](https://github.com/zbeyens) –

  - Type `editor.plugin(P).update.*` methods as returning `R | undefined` on refusal, keep `editor.plugin(P).update(policy)` non-callable, and preserve generic `<TValue>` inference on `editor.update.setField`.
  - Remove unused one-shot helpers `editor.update.annotations`, `editor.update.effects.all`, `editor.update(policy).result(fn)`, and callable `editor.update(policy)` (use `editor.update.result(fn)` or `tx.annotations` / `tx.effects.all()` inside `editor.update((tx) => ...)`).
  - Harden post-commit notification durability and fix view `lastCommit` / `maxLength` sharing, getter-defined plugin update methods, `tx.blocks.set` property validation, and unfillable block-replacement defaults.

- [`1cf5f56`](https://github.com/udecode/plate/commit/1cf5f560c4719b650b1a1ee62e568998876700b6) by [@zbeyens](https://github.com/zbeyens) – Remove `DOMGeometryRect` from `plitejs/dom` and return frozen `ViewportRect` from `editor.api.dom.visibleRect`, widen `useEditableClip` to accept any four-edge viewport rect (`DOMRect`, `DOMRectReadOnly`, or `ViewportRect`), and avoid scheduling unused animation-frame flushes when only `useEditableClip` is mounted.

  **Migration:** Replace `DOMGeometryRect` imports from `plitejs/dom` with `ViewportRect`.

- [`30d3c2e`](https://github.com/udecode/plate/commit/30d3c2e631e9c367e48675f2f1cc39c1e14dd758) by [@zbeyens](https://github.com/zbeyens) –

  - Add window-scroll virtualization fallback, ignore unbounded `overflow-y: auto` wrappers, retain active IME composing blocks during scroll, and mount all blocks in static flow on print in `VirtualizedEditorContent`

- [`98e19a7`](https://github.com/udecode/plate/commit/98e19a74b54cf84f8d0307ca457af0d0cbbb21ae) by [@zbeyens](https://github.com/zbeyens) –
  - Pass `slots.contentRoot` in `RenderVoidProps` and add `autoFocus` support to content-root slots so void elements mount schema-owned child roots through `slots.contentRoot(slot)` instead of `<EditorContent root>`
  - Throw when `<EditorContent root>` mounts a schema-owned child root inside its owning element renderer
  - Guard live DOM selection reads during active IME composition across `beforeinput`, WebKit Shadow DOM probes, and hidden-end settles, and expire stale text-input repair echo records

## 54.0.0-beta.8

### Minor Changes

- [`a82b280`](https://github.com/udecode/plate/commit/a82b28097f9d8b9042553102a61a091a2fefd19c) by [@zbeyens](https://github.com/zbeyens) – Rename `Editable`, `EditableProps`, `PagedEditable`, `PagedEditableProps`, `PagedEditablePageAttributes`, `PagedEditableRenderPageProps`, `PagedEditablePageView`, `VirtualizedEditable`, and `VirtualizedEditableProps` to `EditorContent`, `EditorContentProps`, `PagedEditorContent`, `PagedEditorContentProps`, `PagedEditorContentPageAttributes`, `PagedEditorContentRenderPageProps`, `PagedEditorContentPageView`, `VirtualizedEditorContent`, and `VirtualizedEditorContentProps`, and thread the `TRoot` generic through `PagedEditorContent` and `PagedEditorContentProps`.

### Patch Changes

- [`513f13d`](https://github.com/udecode/plate/commit/513f13d460d8ca9efaea30cb5ee6080cd33a8ab7) by [@zbeyens](https://github.com/zbeyens) – Keep caret navigation keys in a nested content root from activating the enclosing root's parked caret

- [`e7a8d39`](https://github.com/udecode/plate/commit/e7a8d3982abdac69d27b0541edffe8be04236698) by [@zbeyens](https://github.com/zbeyens) – Fix collapsed caret mark reads at the start of a text node to match the marks applied by typing.

- [`e3b52e9`](https://github.com/udecode/plate/commit/e3b52e91ff9be0a2bd593eb71a3f682e43ffbbec) by [@zbeyens](https://github.com/zbeyens) –

  - Allow point drops to move ranges holding content-root owners without failing validation before landing
  - Join open multi-depth slices into root blocks at block start and end
  - Keep closed object blocks and their captions intact when pasted into a different block type
  - Refuse Enter, typing, and delete over partial ranges inside read-only blocks

- [`52d9cd6`](https://github.com/udecode/plate/commit/52d9cd6b499b37de2af53c61659c83395cd6dd67) by [@zbeyens](https://github.com/zbeyens) –

  - Keep the caret inside a trailing or leading content root instead of entering hidden owner text on arrow navigation
  - Extend `Shift+ArrowRight` past a two-deep nested content root that ends its host into the next outer block, and preserve projected cross-root `Shift+ArrowDown` selection from nested synced blocks in Firefox
  - Keep named-root carets and pending marks unchanged when explicit `main` text or node transforms run
  - Revalidate an existing content root's projected grammar when its owner changes
  - Scale content-root document loading, validation, and replacement linearly in card count
  - Preserve attached document records when reading, fitting, loading, replacing, or viewing documents with `undefined` fields

- [`f9c9045`](https://github.com/udecode/plate/commit/f9c90453a862978accd98a213fbcdb5c0dab5462) by [@zbeyens](https://github.com/zbeyens) – Fix Shift+Tab leaving an external text view when it is the first block in a root

- [`0c22d89`](https://github.com/udecode/plate/commit/0c22d891e39857c7e695dc0e9d43532180311104) by [@zbeyens](https://github.com/zbeyens) –

  - Fix virtualized paged viewport tracking when an ancestor transform scale changes without resizing the editor box
  - Fix vertical arrow navigation across side-by-side spread pages
  - Inherit ancestor text decoration on projected paged runs so links keep their underline

- [`cfd5f29`](https://github.com/udecode/plate/commit/cfd5f290ae512eeabfd2ec462e13d8a4dbd31c63) by [@zbeyens](https://github.com/zbeyens) – Preserve remote and `history: 'skip'` state field updates across local undo and redo instead of overwriting them with earlier local field values.

- [`000cba5`](https://github.com/udecode/plate/commit/000cba5c30fc7dc21dfc282a251b8e86b9387dba) by [@zbeyens](https://github.com/zbeyens) – Keep restored text and paragraph breaks on the right side of concurrent peer insertions during collaborative undo

- [`e262507`](https://github.com/udecode/plate/commit/e2625074f34dfa6617f06d63b4eccfc3078ce331) by [@zbeyens](https://github.com/zbeyens) –

  - Keep a peer's caret at the replacement point when a remote Yjs edit replaces text under it.
  - Preserve document records when applying a `DocumentChange` after an earlier change on a document with no records.

- [`a812676`](https://github.com/udecode/plate/commit/a812676afb50f0708c53412c5307da5600f6db22) by [@zbeyens](https://github.com/zbeyens) –

  - Unify content-root owner-chain resolution in `content-root-navigation.ts`, keeping duplicated synced-block hosts on the focused host during projected selection extension and guarding cross-root focus retries against intervening focus moves.
  - Use shadow-aware selection, containment, and flat-tree visibility checks in `runtime-focus-mouse-events.ts`, `selection-void-target.ts`, `caret-engine.ts`, and `interaction-owner.ts`.
  - Make `refusesReadOnlyWrite` root-aware and refuse partial writes whose range starts or ends inside a read-only inline across `insertText`, `insertBreak`, `deleteSlice`, and `deleteText`.

- [`a9842dc`](https://github.com/udecode/plate/commit/a9842dc2c1c1c22c903e5fcd896d5770a830ae81) by [@zbeyens](https://github.com/zbeyens) – Preserve matching closing tags when aligning open tokens in multi-step slice replacements so table-expanding paste succeeds in documents with pending suggestions.

- [`9e1f707`](https://github.com/udecode/plate/commit/9e1f70738ba3fdcad2159771856c5f0ba8b55cc0) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve paragraph order when dragging whole paragraphs into another paragraph with the authored plugin installed.
  - Drop the withdrawn split end and keep the surviving split end anchored when deleting a pending split paragraph.
  - Keep triple-click followed by Backspace deleting a whole paragraph when that paragraph contains a pending suggestion.

- [`1802cbe`](https://github.com/udecode/plate/commit/1802cbe9d06a4c7a24d37f9f709aa8eba119bb6a) by [@zbeyens](https://github.com/zbeyens) –

  - Fix selecting and copying struck media in a read-only proposed view
  - Keep typed text after struck letters when replacing an inline element and following text in Suggesting mode
  - Fall back from `crypto.randomUUID` so authored changes and sync work on non-secure HTTP origins

- [`7fbc404`](https://github.com/udecode/plate/commit/7fbc4047d2a3e38947ae4998b1c39388a73742e0) by [@zbeyens](https://github.com/zbeyens) – Clear browser-restored DOM caret on keyup while a node selection is active

- [`c48142e`](https://github.com/udecode/plate/commit/c48142ea12a9b374e32a088fc782ddc6f50eb2fb) by [@zbeyens](https://github.com/zbeyens) – Remove redundant `'preserve'` value from `CommandFocusPolicy`; use `'none'` (default) or `'restore-root'`

- [`51aa797`](https://github.com/udecode/plate/commit/51aa7972b33ee4923435367588db552936d5a20e) by [@zbeyens](https://github.com/zbeyens) – Report all changed node keys when an update deletes and recreates a named root.

- [`fb134b5`](https://github.com/udecode/plate/commit/fb134b5c49ded450ffc10cf4734e9b6268a5c3a9) by [@zbeyens](https://github.com/zbeyens) – Remove three-way comparison and `resolveComparison` from `plitejs/diff`, collapse `TwoWayComparison` into `Comparison` without `kind`, and move live comparison import from `proposeAuthoredComparison` to `editor.api.authored.proposeComparison`. `compare` now hashes document `records` alongside `meta` in `before.envelopeFingerprint`, so callers importing through `proposeComparison` should pass `editor.read.value()` as `before` instead of `editor.read.children()`.

  **Migration:**

  ```ts
  // Before
  import { proposeAuthoredComparison } from 'plitejs/authored';
  import { compare, type TwoWayComparison } from 'plitejs/diff';

  const comparison: TwoWayComparison = await compare({ before, after, schema });
  const result = proposeAuthoredComparison(editor, { comparison, groupIds });

  // After
  import { compare, type Comparison } from 'plitejs/diff';

  const comparison: Comparison = await compare({ before, after, schema });
  const result = editor.api.authored.proposeComparison({
    comparison,
    groupIds,
  });
  ```

- [`ec1e083`](https://github.com/udecode/plate/commit/ec1e0831539fd728416f9509ab28a3a11a432c25) by [@zbeyens](https://github.com/zbeyens) – Keep the browser selection anchored inside draggable void elements instead of snapping the caret to the start of the document.

- [`6b19fe1`](https://github.com/udecode/plate/commit/6b19fe15e51a687a18021a4c1f9a93e953563639) by [@zbeyens](https://github.com/zbeyens) – Skip the extra `EditableDOMRoot` render when an `EditorRoot` turns read-only in the same render that already passes `readOnly={true}` to its editable, and scope the editable's read-only view-state subscription to `readOnly` changes.

- [`be622b7`](https://github.com/udecode/plate/commit/be622b76fd5acb5c94b43adcf81fadbba0c87bab) by [@zbeyens](https://github.com/zbeyens) –

  - Refuse partial cross-block edits and pastes into read-only blocks, soft breaks inside read-only blocks, and writes inside named roots owned by read-only elements
  - Preserve named-root selections during explicit-target fragment deletes, node wraps, and full-block text replacements, and fix split unwraps and deleted-range root resolution in named roots

- [`396bdb0`](https://github.com/udecode/plate/commit/396bdb04ac05e78d6a7b0d18c259d4961a2c3350) by [@zbeyens](https://github.com/zbeyens) –

  - Group consecutive typing over a text selection in Suggesting mode or over a block selection in Editing mode into one undo step
  - Preserve empty block containers without inserting text leaves during history serialization, replay, and undo/redo around peer moves
  - Keep a peer-deleted paragraph removed when undoing a merged unwrap and line split

- [`5eca87e`](https://github.com/udecode/plate/commit/5eca87e5bc5aab6e59acb80cc353cdbdc5b2df64) by [@zbeyens](https://github.com/zbeyens) –

  - Fix history redo of an inline link wrap over a teammate's overlapping link wrap so it splits the teammate's overlapping link around the replayed link without throwing a nesting error.
  - Fix history redo over a teammate's replaced or deleted paragraph so edits targeting the removed block drop without overwriting the replacement or typing into a following paragraph.
  - Fix history undo of a block split when a teammate wraps the first half and edits inside it so the wrapper and teammate edits stay intact.

- [`510aa3f`](https://github.com/udecode/plate/commit/510aa3f77a4331e1717fbc3184510bbdb18a637d) by [@zbeyens](https://github.com/zbeyens) –

  - Omit `position: relative` from default inline `EditorElement` wrappers so a native text caret beside an inline element paints above it instead of behind it.

- [`ebb0c29`](https://github.com/udecode/plate/commit/ebb0c2960f13767f21b05f1e687634f1eccb6a8f) by [@zbeyens](https://github.com/zbeyens) –

  - Extend selections into and out of external text views with `Shift+ArrowUp` and `Shift+ArrowDown`
  - Keep editor focus when clicking inside an editor mounted in a shadow root
  - Keep a trailing soft break visible after a refused native key insert
  - Let a touch long press select the pressed word when a range spans unmounted blocks

- [`bc4d528`](https://github.com/udecode/plate/commit/bc4d52819c5b741e19353cbf8913b649e387a96d) by [@zbeyens](https://github.com/zbeyens) – Scope `usePageLayoutFragments` to the owning paged view, retain ancestor owners of descendant caret roots across virtualized and paged views, and stage ancestor-chain reveals in `DOMEditor.scrollIntoView` for unmounted nested roots.

- [`27cab74`](https://github.com/udecode/plate/commit/27cab7475eec47b27fc1d93cc6ec47a3d30b8f4b) by [@zbeyens](https://github.com/zbeyens) – Add non-writable content admission, direct-property Suggesting writes, property-only history skipping, and native DOM/IME/Cut/Android/CodeMirror refusal rollback hooks.

- [`e5956ce`](https://github.com/udecode/plate/commit/e5956ce8b376cd7fa3e8b1162cd6f7842650b143) by [@zbeyens](https://github.com/zbeyens) – Fix double-click glyph side detection after emoji and combining marks in paged views

- [`490a893`](https://github.com/udecode/plate/commit/490a8937d3d87d81caa4c9e87c9a5259f55c87d9) by [@zbeyens](https://github.com/zbeyens) –

  - Keep opening documents with many content roots and reading authored preview roots linear instead of quadratic in the number of roots

- [`096084a`](https://github.com/udecode/plate/commit/096084a0c8e36f8ed38e43e5addd13646dee16fb) by [@zbeyens](https://github.com/zbeyens) –

  - Fix focus selection export over hidden coverage boundaries and after `skip-dom-selection` commits, prevent no-op React rerenders from clearing active programmatic selection guards early, and preserve backward direction for shadow-DOM selection reads

- [`e758786`](https://github.com/udecode/plate/commit/e7587862eda43162ffe7a50b360e97d219644b0c) by [@zbeyens](https://github.com/zbeyens) –

  - Fix pointer, drag, clipboard, Android composition, and DOM integrity caret restoration inside open and closed shadow roots
  - Restore empty-leaf zero-width carets and preserve sibling decorated spans when reverting refused native text inserts
  - Recognize trailing display newlines on custom-rendered leaves as canonical during DOM integrity checks

- [`92fa100`](https://github.com/udecode/plate/commit/92fa1008184872991b66957271c4bea0f891f2a9) by [@zbeyens](https://github.com/zbeyens) – Route document-editor `transfer` step moves (`to: 'next' | 'previous'`) to the selection's root when `from`, `nodes`, and `range` are omitted

- [`3bce3d5`](https://github.com/udecode/plate/commit/3bce3d5a92d66b44a9b4f83cfb7a106fc5df20b5) by [@zbeyens](https://github.com/zbeyens) –

  - Unify `editor.api.dom.scrollIntoView` onto Plite's native scroll engine for all option combinations and remove the `scroll-into-view-if-needed` dependency. Calls with explicit `block`, `inline`, `behavior`, `boundary`, or `scrollMode` options now work inside iframes, preserve negative `scrollLeft` in RTL containers, account for CSS `transform: scale()`, walk nested scroll containers in `if-needed` mode, and respect `visualViewport` offset and root `scroll-padding`.

- [`ebe4818`](https://github.com/udecode/plate/commit/ebe4818306216c3333719af933377d95cf044d8d) by [@zbeyens](https://github.com/zbeyens) – Keep model selection synchronized on plain vertical arrow keys after expanded selections or typing, deliver Shift+Arrow keys to nested child-root editors, and paint projected cross-root selection highlights inside `EditorContent` child roots

- [`9490e1f`](https://github.com/udecode/plate/commit/9490e1fdeb50dc1edbac34d4c46f1eb8af37fdc5) by [@zbeyens](https://github.com/zbeyens) –

  - Preserve sticky horizontal caret column across vertical arrow navigation in paged views and when entering scroll containers in Firefox, and fix cross-realm `getComputedStyle` lookups for iframe editors

- [`2404e28`](https://github.com/udecode/plate/commit/2404e2887f8e9707947c2167ac9630545f8005d6) by [@zbeyens](https://github.com/zbeyens) – Key nested content-root view-boundary nodes by their full owner chain so a nested root inside a host shown multiple times builds and extends selection without throwing duplicate-key errors

- [`389f8ab`](https://github.com/udecode/plate/commit/389f8ab32ef1c86c55ac9273e7adea7789982a2b) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `state.transaction` and `state.transaction.extend` over authored previews and document views
  - Keep read and document-view guards active across lazy `nodes.entries`, `nodes.levels`, and `points.positions` iterator callbacks
  - Fix `tx.slice.replace`, `editor.update.slice.replace`, `state.slice.fit`, and `tx.fragment.replace` over block node selections
  - Keep one teardown owner for reentrant `editor.destroy()` calls and refuse `editor.destroy()` during plugin `acquire` callbacks

- [`6eaee8b`](https://github.com/udecode/plate/commit/6eaee8bca668dede151b5f7eb312abf7dadacd03) by [@zbeyens](https://github.com/zbeyens) – Fix virtualized row height shrinking, host scroll-margin offset, paged host scroll tracking, and mixed-boundary materialization in `VirtualizedEditorContent` and `PagedEditorContent`

- [`ffa8a55`](https://github.com/udecode/plate/commit/ffa8a55ca3939bb05b9aa736bcc9f846b57cc088) by [@zbeyens](https://github.com/zbeyens) –
  - Fix pending mark writes through a named-root view throwing when the caret sits in that root
  - Fix Editing mode with authored review retaining replaced document versions in memory

## 54.0.0-beta.7

### Major Changes

- [`fe90073`](https://github.com/udecode/plate/commit/fe9007333bf6eaa697a7d32c942863067f31b5e4) by [@zbeyens](https://github.com/zbeyens) – Unify Plite selector options, read-only hook, and DOM API with Plate:

  - Rename `EditorSelectorOptions` to `UseEditorSelectorOptions`, add `= unknown` default on `UseStateFieldValueOptions`, and remove public `deferred` from `UseEditorSelectorOptions`, `UseStateFieldValueOptions`, and `EditorRuntimeSelectorOptions` (wrap selector results with React `useDeferredValue` instead).
  - Remove `useOptionalEditorReadOnly` from `plitejs/react`; use `useEditorReadOnly()` directly (returns `false` outside providers).
  - Unexport `DOMEditor` (value and type) from `plitejs/dom`; use `editor.api.dom.*` and `editor.api.dom.clipboard.*`.

### Minor Changes

- [`38eb5de`](https://github.com/udecode/plate/commit/38eb5de630efafc070eb1ab102a141a270cbfda6) by [@zbeyens](https://github.com/zbeyens) – Rename the `authoredRecords` plugin name from `'authored-records'` to `'authoredRecords'` to match the lower camel case plugin naming convention.

- [`353fcec`](https://github.com/udecode/plate/commit/353fcec6ab5b8ad6f3c9a310d20157eeae16f757) by [@zbeyens](https://github.com/zbeyens) – Replace the `shouldUpdate` callback option and internal options (`runtimeEventSource`, `profileId`, `includeRootOrderChanges`, `nodeKey`, `nodeKeys`) on public React selector hooks (`useEditorSelector`, `useEditorState`, `useEditorRuntimeState`, `useRuntimeState`, `useRootState`) with declarative `dependsOn`.

  - Export `EditorSelectorDependency` and `EditorSelectorDependencies` from `plitejs/react`. Pass commit change kinds (such as `'selection'`, `'document'`, or `['properties', 'structure']`), `defineStateField` descriptors, or `{ nodeKey, kind? }` / `{ nodeKeys, kind? }` objects to `dependsOn`.
  - Remove `shouldUpdate` and `runtimeEventSource` from public selector option types, and drop the unused second `TEditor` type parameter on `EditorRuntimeStateSelectorOptions<T = unknown>` (callers passing two type arguments drop the second one); internal mounted-render subscriptions stay private inside `plitejs/react`.
  - Keep `useNodeSelector` and `useTextSelector` from accepting internal render-skip policies through forwarded option objects, and remove `useRootState`'s unconditional root prefilter so record-only writes and version reads stay fresh.

### Patch Changes

- [`82c983d`](https://github.com/udecode/plate/commit/82c983d464e0ea7f605923b9952c1739cc38cd54) by [@zbeyens](https://github.com/zbeyens) – Remove `ElementIdPlugin` and reserve `id` across every editor schema

  - `plitejs` schemas now refuse declaring an element `id` property (naming the reserved `id` key), and editor readers type returned elements with a required `id: string` while detached inputs (`ElementIn`, `InitialValue`) and element guards (`ElementApi.isElement`) keep `id` optional.
  - Removed `ElementIdPlugin`, its `generateId` option, `HtmlExportKit` / `HtmlExportSchemaKit`, and the internal `readElementById` helper; Markdown `<block id>`, Ink, HTML export, and document migrations now read core's reserved `id` directly.

- [`4a54c17`](https://github.com/udecode/plate/commit/4a54c172f9519e27af0d217cafa89c9098ce9cd9) by [@zbeyens](https://github.com/zbeyens) –

  - Fix collapsed deletes, merges, and `points.before`/`points.after` inside or beside non-selectable blocks, childless block atoms, isolating siblings, trailing-inline line breaks, and container hanging ranges

- [`c06c7de`](https://github.com/udecode/plate/commit/c06c7de445579d1141c7d35c3293b66538861d7f) by [@zbeyens](https://github.com/zbeyens) – Add `useEditorRootAreas` to read which named roots have standalone editing areas in the view's presentation and whether a view is the active copy for its root.

- [`93af01d`](https://github.com/udecode/plate/commit/93af01d1961d61d84b5e404cc5130d5f48d271f3) by [@zbeyens](https://github.com/zbeyens) – Merge derived-read React hooks (`useEditorState`, `useEditorRuntimeState`, `useRuntimeState`, `useRootState`, and `useEditorViewState`) into `useEditorSelector`, add view-state `dependsOn` tokens (`'authored'`, `'composing'`, `'focused'`, `'readOnly'`, and `'view'`), export `useModelEditor` from `plitejs/react`, and fix stale-view `readOnly` locking for absent roots.

- [`132c1ce`](https://github.com/udecode/plate/commit/132c1cee796c088490a851eeb96810f012bc3807) by [@zbeyens](https://github.com/zbeyens) – Remove `EditorElement`, `EditorLeaf`, and `EditorText` from `plitejs/react` public exports

  **Migration:** Spread `attributes` onto your own element in `renderElement`, `renderLeaf`, or `renderText`:

  ```tsx
  const renderElement = ({ attributes, children }: RenderElementProps) => (
    <p {...attributes}>{children}</p>
  );
  ```

- [`55025b2`](https://github.com/udecode/plate/commit/55025b2156d4c99270f3aa00841b9c1fd033502d) by [@zbeyens](https://github.com/zbeyens) – Unify `EditorRoot` `onValueChange` to emit the full `EditorDocumentValue` on document or persisted-state changes, align `CommitContext`, `SelectionChangeContext`, and `ValueChangeContext` to take `<E>`, drop unused `authorId` and `document` props from `EditorRootProps`, and recreate `useCreateEditor` when `options.id` changes

  **Migration:** Read `value.children` (or `value.roots`) in `onValueChange` handlers, and pass the editor type (for example `ValueChangeContext<typeof editor>`) instead of a value array type to commit context generics.

- [`48ff60f`](https://github.com/udecode/plate/commit/48ff60f655572ef57982473e43a9a759e850e44b) by [@felixfeng33](https://github.com/felixfeng33) – Fix creating the `authored` plugin at module scope on Cloudflare Workers, which threw because it drew a random id on creation

- [`caeb87e`](https://github.com/udecode/plate/commit/caeb87e8076a070970ecf68c1916a3005fd6a2c6) by [@felixfeng33](https://github.com/felixfeng33) – Fix Backspace or typing over a block selection in Editing mode leaving another author's pending deletion struck when the selected blocks hold all of it. The write now accepts that deletion, as it already did over a text selection.

- [`b25e5e8`](https://github.com/udecode/plate/commit/b25e5e811f87139603e6b9858dfdb58e248f280f) by [@zbeyens](https://github.com/zbeyens) –

  - When app code moves focus during an editor focus call, a selection export, a caret repair or a queued selection clear, focus and the caret stay where the app put them, and the editor no longer marks itself focused while it does not hold focus

- [`cbf74c3`](https://github.com/udecode/plate/commit/cbf74c3a91f7cd54a8ca146f2ee9c8b53ff7c87c) by [@zbeyens](https://github.com/zbeyens) –

  - Clear a root's pending DOM selection import hold when selection leaves that root or the root blurs, so returning focus within the selectionchange throttle window still exports the root's saved caret to the DOM

- [`9515b86`](https://github.com/udecode/plate/commit/9515b86e72e14abe70cb5402c8dac59f72e3262e) by [@zbeyens](https://github.com/zbeyens) – Add `commit.changed.anchors()` and the `ReadonlyAnchor` type so commit listeners can read the live anchors whose stored value a commit changed without polling every anchor, and restore history anchors immediately on undo and redo commits.

- [`5cad385`](https://github.com/udecode/plate/commit/5cad38535a9382920ac0aa934b7c62f6325a2304) by [@zbeyens](https://github.com/zbeyens) – Keep anchors, peer rebases, and history intact in untouched roots when another named root is created, edited, or deleted in the same update

- [`e9898c6`](https://github.com/udecode/plate/commit/e9898c635d8f7a2ae9fc30daa6d236b2f8e74b7d) by [@zbeyens](https://github.com/zbeyens) –

  - Fix a crash when starting an IME composition over a selection that spans an inline element such as a link

- [`d3a3d25`](https://github.com/udecode/plate/commit/d3a3d25d4e7994b67a1f986ff428c2a43994e1dd) by [@felixfeng33](https://github.com/felixfeng33) – Fix an Editing or Suggesting delete across two quotes that threw `cannot contain "quote"` when another author's pending deletion strikes a quote between them

- [`f4f653b`](https://github.com/udecode/plate/commit/f4f653bab32f17bb8307350f1874e191187c9d08) by [@zbeyens](https://github.com/zbeyens) – Preserve another field or nested editable's DOM selection when `DOMEditor.focus`, WebKit blur, or projected drag clears run without owning the selection

- [`1cc288e`](https://github.com/udecode/plate/commit/1cc288edda4a8172b793dd725678346050557ed7) by [@zbeyens](https://github.com/zbeyens) – Remove block voids spanned by a hanging selection on delete and text insert

- [`1a2a3fa`](https://github.com/udecode/plate/commit/1a2a3fa86788b2f31ae413a0180badb4b48e5ca9) by [@felixfeng33](https://github.com/felixfeng33) – Add `editor.api.history.record(effect, value, { firstWrite })` to record a session step, with `HistoryRecordResult`, `HistoryRecordOptions` and `EditorEffectHistoryKind` exported from `plitejs`. While a `firstWrite` promise runs, the step stays in undo and holds the redo it cleared, so redo returns `busy`. A first write that resolves `blocked` takes the step back and gives back the redo it held. The session effect's replay reads the promise as `firstWrite` on `EditorEffectHistoryReplayContext`, and a first write that rejects reports to the lifecycle error sink with phase `apply`.

  **Migration:** `tx.effects.emit` and `editor.update.effects.emit` now refuse a session effect, one defined with `history: { replay }`, both in types and at runtime. Record it outside any update instead:

  ```ts
  // Before
  editor.update((tx) => tx.effects.emit(threadEffect, step));

  // After
  editor.api.history.record(threadEffect, step);
  ```

  `EditorEffectType<T>` and `EditorEffect<T>` now stand for an effect of any history kind, so `emit` refuses them in types. A state field's `effect`, the effects `getCollabEffects` returns and the effect `defineEffect` returns for a `push` or `skip` effect keep emitting as before. Type your own parameter `EditorEffectType<T, EditorJsonValue, StateFieldHistoryPolicy>` to emit it.

- [`66aca3e`](https://github.com/udecode/plate/commit/66aca3ecacdc82f29ce76aec7cea1d1e9d7c10e2) by [@zbeyens](https://github.com/zbeyens) –

  - Keep focus in the active external text control, editor view, or outside button when an undo or redo runs from another external control, a `focusPolicy: 'preserve'` history control, or `editor.api.history.undo()`.
  - Return focus and the caret to the forked synced-block copy after keyboard redo of an Unsync and after button undo of single- or nested-level Unsyncs, including keyed and delayed-mount slots.
  - Return focus to the last-used slot view when a history control replays a child root rendered by two panes sharing an owner element.

- [`d2cc369`](https://github.com/udecode/plate/commit/d2cc369348f43f57df8b01ef51ba1aeb1dae76e7) by [@zbeyens](https://github.com/zbeyens) – Export `setDOMClipboardFormatKey` and `getPluginSlotInput` from `plitejs/internal` for Plate's DOM plugin activation and dynamic plugin input validation.

- [`83cefab`](https://github.com/udecode/plate/commit/83cefabaabdcba208b22c7803ea50a7906394399) by [@felixfeng33](https://github.com/felixfeng33) – Fix a redo whose owner answers late: it keeps its place in undo when a skipped edit removed the step below it, it leaves undo when the undo limit would have dropped it, and a redo whose every effect a skipped edit removed no longer leaves an undo step that does nothing

- [`1f7b27c`](https://github.com/udecode/plate/commit/1f7b27ced7f71a3f0684f9346dcba63a79cc7940) by [@zbeyens](https://github.com/zbeyens) –

  - Publish multi-source native typing and deferred decoration refreshes in one repaint per node while keeping fast typing across editors with multiple decoration sources.
  - Remove the `plitejs/annotations` entrypoint, `useAnnotationStore`, `useAnnotation`, `useAnnotations`, `UseAnnotationStoreOptions`, and unused `ViewSource*` (`ViewSourceOptions`, `ViewSourceStatus`, `ViewSourceError`, `ViewSourceErrorSink`, `ViewSourcePhase`) exports from `plitejs/react`.

  **Migration:** Replace `plitejs/annotations` and `useAnnotation*` with `editor.anchor`, `commit.changed.anchors()`, and a `DecorationSource` registered through `EditorRoot` or a plugin.

- [`487d022`](https://github.com/udecode/plate/commit/487d02278c34a6ad579460ff1d56d3384fda55cb) by [@felixfeng33](https://github.com/felixfeng33) – Keep one author's change that starts inside that author's previous insertion or deletion on the same review card, such as a join inside a deletion of both its lines, so accepting the card no longer returns `blocked`

- [`ee42782`](https://github.com/udecode/plate/commit/ee4278247503055c392fb3e2d8cc28bab21fd07d) by [@zbeyens](https://github.com/zbeyens) – Keep the destination line's key and stored id when pasting a matching block over an empty or wholly selected line (including inside quotes and under `replaceEmpty` landing policies), and restore the original document when rejecting a suggested multi-line paste at a line's end or over an empty line

- [`815c8e3`](https://github.com/udecode/plate/commit/815c8e3adec8115c90b10683eb39d33ebc1ee251) by [@zbeyens](https://github.com/zbeyens) – Record blocks pasted over part of a paragraph's text or at the end of a paragraph or quote as insertions in Suggesting, even when the document holds another pending change. Rejecting the suggestion now removes the pasted block instead of keeping it or refusing one-text blocks such as code blocks.

- [`d31dbf4`](https://github.com/udecode/plate/commit/d31dbf4ef041d1266d723596ba3851c6a778d232) by [@zbeyens](https://github.com/zbeyens) – Stamp pending DOM selection imports with the editor's placement generation and route deferred selection clears, settles, and caret repair retries through one freshness check so stale timers and pre-placement flags cannot overwrite newer browser or model selections.

- [`12a911e`](https://github.com/udecode/plate/commit/12a911e032146d2ab4ae4572dc1ae1b2b8cd76ab) by [@felixfeng33](https://github.com/felixfeng33) – Fix a letter typed after Backspace removes the last letter of a line that another author's pending join strikes landing at the end of the line before. The letter now stays on that line, in Editing and Suggesting, and accepting the join still puts it after the text of the line before.

- [`170132f`](https://github.com/udecode/plate/commit/170132f8b1a80e2284d33d06b1388432cfaa3a8c) by [@zbeyens](https://github.com/zbeyens) – Rename `plitejs/react`'s editor-creation hook to `useCreateEditor`, make `useEditor()` and `useOptionalEditor()` read the active editor from context, align React read hooks with `useEditor()`, and remove `useCaretEditor` and `UseEditorOptions`.

  - Replace `useEditor(options, deps)` with `useCreateEditor(options, deps)` (and `UseEditorOptions` with `CreateEditorOptions`). Zero-argument `useCreateEditor()` returns `Editor<Value, readonly []>` and rejects input-free type parameters.
  - `useEditor()` and `useOptionalEditor()` take no arguments (passing any argument, including `undefined`, throws at runtime) and return the editing area's editor inside an `Editable` or the active caret root's editor (falling back to `EditorRoot`'s own root) outside every editing area. Note for apps upgrading from bare `useEditor()` with no arguments: `useEditor()` now reads from context instead of creating an empty editor, so switch creation calls to `useCreateEditor()`.
  - Replace `useCaretEditor()` with `useEditor()`.
  - `useEditorSelector`, `useEditorState`, `useEditorSelection`, `useEditorFocused`, `useEditorComposing`, `useEditorReadOnly`, `useStateFieldValue`, and `useSetStateField` now follow `useEditor()` so toolbars read and act on the same active root editor.

- [`d77c7d1`](https://github.com/udecode/plate/commit/d77c7d130811bceae182c260b60337a8f949f3fd) by [@zbeyens](https://github.com/zbeyens) –

  - Allow `tx.records.put` and `tx.records.drop` in the same `editor.update` after a text or node edit whose intermediate draft is not yet canonical, normalizing and validating the draft at commit as usual.

- [`39fa61e`](https://github.com/udecode/plate/commit/39fa61e5662eddb51c3df1003ec7e9581bda7c7c) by [@zbeyens](https://github.com/zbeyens) – Remove unused `@noble/hashes` dependency

- [`14beff3`](https://github.com/udecode/plate/commit/14beff360622902ec014e46c1ea2c14360c1f244) by [@zbeyens](https://github.com/zbeyens) – Store a core-generated `id` on every element in every editor

  - Every editor whose schema declares no `id` element property now stores a unique non-empty string `id` on every element, including kept elements under `preserve` schemas, and supports `nodes.byId(id)` and `at: { id }` without declaring an `id` property.
  - New elements created by insert, split, wrap, paste, or live duplicate repair receive `<scope>.<counter>` ids from each editor's own mint, while loading a document without ids fills missing ids deterministically as `fill.<n>` across roots, spare lines, and Yjs rooms.
  - Empty strings and non-string element ids are refused locally, from peers, and on load with `EditorSchemaValidationError`.
  - Schema fingerprints now include the reserved `id`, so saved envelopes, native sync rooms, Yjs rooms, and saved history created before this change refuse to open with a schema-mismatch error; pass the plain document value to load it with filled ids.

- [`ef3675f`](https://github.com/udecode/plate/commit/ef3675fa62cad77e286fb1440ffff87d4fa97d3b) by [@zbeyens](https://github.com/zbeyens) – Invoke an editable root's registered viewport reveal handler and schedule one cancelable retry when `DOMEditor.scrollIntoView` misses a culled block or range.

- [`e6f8893`](https://github.com/udecode/plate/commit/e6f889312c29b350923f0532445c42d67b5375d8) by [@zbeyens](https://github.com/zbeyens) – Keep right-clicks and middle-clicks from starting projected text drags or collapsing model selection before `contextmenu` fires

- [`ee0a8d7`](https://github.com/udecode/plate/commit/ee0a8d7c17ccff77be76ca586da1c2c2c6395762) by [@felixfeng33](https://github.com/felixfeng33) – Keep the key of a content root declared `ownership: 'shared'` when its owner is copied, pasted, duplicated or dragged, so the copy shows the same root instead of a clone. A root declared by its grammar alone is now `exclusive`: a second owner is refused, an open schema drops the root with its last owner, and an `each` table fill gives each cell its own copy.

  **Migration:** Declare `ownership: 'shared'` on a root that several blocks should show.

  ```ts
  body: { content: schema.content.text(), ownership: 'shared' }
  ```

- [`6606f85`](https://github.com/udecode/plate/commit/6606f858d92dd9efa665963e1ed13369cf95ea6f) by [@felixfeng33](https://github.com/felixfeng33) – Fix deciding a suggested line split in a different order giving a different document once someone moved the split's lower line: rejecting the split now joins the line it cut with the line now after it, as Google Docs does, and waits for another pending suggestion on that next line.

- [`7c07401`](https://github.com/udecode/plate/commit/7c07401a99c99ba5e1451da815cee05bc4b453ab) by [@zbeyens](https://github.com/zbeyens) –

  - Include `PluginReference` in `EditorStateField`, the type `defineStateField` returns, so TypeScript accepts a state field wherever it accepts a plugin reference, such as in `plugins`. Make a state field with `defineStateField`, because an object you build by hand no longer types as one.

- [`a709688`](https://github.com/udecode/plate/commit/a709688b5f2ef2f59f7c5ab61d1b6d836fad8fe7) by [@zbeyens](https://github.com/zbeyens) –

  - Hold one pending row, column or format suggestion per table. Suggesting a second one, adding or removing a single cell, changing a span (including inside an author's own pending inserted table), moving or splitting a row, adding, deleting, wrapping or unwrapping a block or outer table that holds a table, and an undo or redo that changes a table whose value or block window changed since its step while any pending mark waits there or the replayed step held one now refuse with cause-specific messages. After a history restore, an undo or redo that changes a table refuses in a document that holds a verdict or another authored record, unless it withdraws the writer's own pending change. A writer's own undo or redo of their pending row or column goes through when the sync room would take it.
  - Record a whole column as one suggestion in a forced proposal.
  - Refuse in Editing, while a table holds such a suggestion, inserting a row or column, moving a row or cell, removing some but not all columns, merging or splitting cells, and writing a property on the table, a row or a cell.
  - Add `read.authored.gridLocked(node)`, which says whether a table waits as a suggested deletion or holds a pending row, column or format suggestion.

- [`c59e6ec`](https://github.com/udecode/plate/commit/c59e6ec1a94249768896a6453efdb2a06aeb2ab3) by [@zbeyens](https://github.com/zbeyens) – Keep select-all in a virtualized editor from drawing a duplicate native selection highlight while mount focus settles.

- [`c945376`](https://github.com/udecode/plate/commit/c9453761aaa92754b716aca750a3a50013e5f151) by [@felixfeng33](https://github.com/felixfeng33) – Fix Yjs peers reading the upper line's set-valued property on the lower line after one update changed that property on a line and split the line at its start.

## 54.0.0-beta.6

### Patch Changes

- [`9e5dcae`](https://github.com/udecode/plate/commit/9e5dcae01c83cf9396ec9c43a8a0c86133d62dbc) by [@zbeyens](https://github.com/zbeyens) –

  - Make a `nearest` range anchor one point, and drop a `drop` range anchor, when one update deletes all of its text across a mark change, such as from plain into bold text, so a letter typed there later stays outside the range.

- [`2ba256d`](https://github.com/udecode/plate/commit/2ba256de28af7e3686b127b56311cf5a30eaf807) by [@felixfeng33](https://github.com/felixfeng33) – Fix ArrowLeft and ArrowRight, with or without Shift, which spent one press on the edge between two text runs of a block, such as plain text beside bold or suggested text. One press now moves one character.

- [`b4b84ec`](https://github.com/udecode/plate/commit/b4b84ecbe1902bd8587b96062ef05a29def6a000) by [@zbeyens](https://github.com/zbeyens) – Keep pending DOM selection changes when late programmatic selection syncs or caret repairs run.

- [`3b41f03`](https://github.com/udecode/plate/commit/3b41f03bef9f0b15a0e722c8736000be584136ba) by [@felixfeng33](https://github.com/felixfeng33) – Fix accepting one of an author's two suggested line joins blocking: each join, and each line break with text between it and the next, is its own card and decides alone

- [`c58baad`](https://github.com/udecode/plate/commit/c58baadeeaa08598fb961e9b6452526e789b5972) by [@zbeyens](https://github.com/zbeyens) – Speed up accepting and rejecting a suggestion in an editor whose elements store generated ids, such as one with Plate's `ElementIdPlugin`. A decision resolves only the blocks its change touches instead of the whole document.

- [`b1c85dd`](https://github.com/udecode/plate/commit/b1c85dd3fe8c2444239868c1a58f965b4cc2a13c) by [@felixfeng33](https://github.com/felixfeng33) – Fix a decision that returned `blocked` until another author's change was decided when it emptied a line or a quote, unwrapped a quote, or landed a join on a line it removed. The decision now applies, and the other author's change stays pending on what is left. For example, accepting the deletion of a line's text while another author struck the whole line leaves an empty line that the strike still decides, and a line built to keep a quote from being empty joins any insertion or deletion pending on that quote. A change also no longer waits on a change of the same author that the review shows as another card, such as a heading and the deletion of that line's text. Removing a piece of a link that another author split no longer waits on that split. One author's decisions still give the same result in every order.

- [`c49aae2`](https://github.com/udecode/plate/commit/c49aae2334fa1fa096a71fad4ea2f9a1b51aa4e0) by [@felixfeng33](https://github.com/felixfeng33) – Accept another author's whole pending deletion when an Editing write replaces a selection that holds it, in an editor with no shared room or Yjs binding, so Reject all no longer restores text the write removed and one Undo restores both

- [`83dc0fe`](https://github.com/udecode/plate/commit/83dc0fe71961c8b5f33e17b1e4f31717d3fc876c) by [@zbeyens](https://github.com/zbeyens) – Keep a block that a move in Editing carries, such as a paragraph dragged below the next one with the authored plugin, as the same block instead of a deleted copy and a new one. A range anchor inside it, such as a comment thread's text, stays on its text, and other authors' pending suggestions in the block keep their ids. A move in the same command as another edit records as before.

- [`5c03c44`](https://github.com/udecode/plate/commit/5c03c44802f2fbe421e638c1515f9d9a67dc71d7) by [@felixfeng33](https://github.com/felixfeng33) – Fix typing in a line whose last live text was just deleted while another author's deletion of that line is pending. The letter now lands on that line instead of the end of the line before it, in Editing and Suggesting, and also when one update deletes and retypes the text.

- [`5ce5f9f`](https://github.com/udecode/plate/commit/5ce5f9fdade94eb730704d974623596bc0504d78) by [@felixfeng33](https://github.com/felixfeng33) –

  - Fix `Escape` leaving a block selection in place. When no earlier handler takes the key, `Escape` leaves a caret at the end of the block the selection ends on, or right after a selected image or other object. A read-only editor keeps the selection.

- [`89ff464`](https://github.com/udecode/plate/commit/89ff464a7e6a2789d2539dbafc765db79984cdf5) by [@zbeyens](https://github.com/zbeyens) – Undo history no longer reads a document's whole top-level list when it merges an update into the undo step before it. In a document of 10,000 paragraphs, each merged keystroke read all 10,000 before this change and reads none now.

- [`9d8f6eb`](https://github.com/udecode/plate/commit/9d8f6eb69c1559db6e469176932459b42d5a1639) by [@zbeyens](https://github.com/zbeyens) – Undo history now merges an update that writes only properties of several nodes into the step before it inside the merge window. Both updates must write the same properties on the same nodes, in one root or across several. An update on one node keeps merging whatever properties it writes. Two updates in one composition that write properties across several roots merge only when they touch the same roots. A `new-batch` update still starts its own step.

- [`5745de8`](https://github.com/udecode/plate/commit/5745de862d185d1409b4ff2b7e4515d473f1ad47) by [@zbeyens](https://github.com/zbeyens) –

  - Fix character transpose, the `insertTranspose` input, leaving the text unchanged in a mounted editor.

- [`4132cf0`](https://github.com/udecode/plate/commit/4132cf0cf5eb218f6ce21870056ac78f416eda6c) by [@felixfeng33](https://github.com/felixfeng33) – Fix a node inserted into a line that a suggested deletion emptied landing beside that line, which left an extra empty line and kept the inserted node after Reject all

- [`e362966`](https://github.com/udecode/plate/commit/e3629669d926514f2e55d0928e9816bcd0e9416f) by [@zbeyens](https://github.com/zbeyens) –

  - In an editor whose elements store ids, give each element a load finds without an id a `fill.<n>` id, so every editor that loads one document holds the same ids. A repeated id stays on its first element. `createEditor` with an `initialValue` no longer throws on an element without an id, and a loaded element under Plate's `ElementIdPlugin` gets a `fill.` id instead of an `element-` id.

- [`5f89a38`](https://github.com/udecode/plate/commit/5f89a38508701888ff6e9cb2797e1aac00e1849c) by [@zbeyens](https://github.com/zbeyens) – Fix a suggested paste that adds a block after the paragraph it pastes over, in a document that already holds a suggestion. The added block now shows as inserted, and rejecting the suggestion removes it. Before, a streamed AI answer that opened a code block left an empty code block behind.

- [`e12ef78`](https://github.com/udecode/plate/commit/e12ef78d733cdbc5a5ae8663fc8f4afbab22b050) by [@zbeyens](https://github.com/zbeyens) –

  - Fix a paste of whole blocks into an empty block of the same type replacing that block, so a paste rule that remembered the line lost it. A YouTube or other provider link copied with a space before or after it, or as HTML in a paragraph, and pasted on an empty line now becomes a media embed under `MediaEmbedRules.autoEmbed({ variant: 'paste' })`. A heading or other block of another type still replaces the empty block.

- [`a47c979`](https://github.com/udecode/plate/commit/a47c979a66f3d80b970717cb58c59b9b298853ed) by [@zbeyens](https://github.com/zbeyens) – In an editor whose elements store ids, such as with Plate's `ElementIdPlugin`, insert pasted lines as an editor without ids does. The paste replaced a piece of the line, so undoing it after a collaborator's concurrent move could drop the letters they typed.

- [`8578908`](https://github.com/udecode/plate/commit/857890880f84ac8e3c542a6e02ff420308038b26) by [@felixfeng33](https://github.com/felixfeng33) – Fix a crash when a view switches to the accepted preview after an undo that rebuilds the whole preview, such as undoing Accept all after a struck word was dragged. The preview now shows the accepted text.

- [`5ac5638`](https://github.com/udecode/plate/commit/5ac5638e3af22d4ee90578f0eeeb7634747b5bd9) by [@zbeyens](https://github.com/zbeyens) – Preserve replaced stored nodes when rebuilding an authored preview root so root owners keep their new keys and placement metadata.

- [`45a1db3`](https://github.com/udecode/plate/commit/45a1db35eeb97c64ca259f74e8d8e47beae3f6c3) by [@zbeyens](https://github.com/zbeyens) – Keep text typed beside a concurrently removed inline element on its own line when rebasing document changes

- [`5ac62f7`](https://github.com/udecode/plate/commit/5ac62f7dbde559baa5fac4da8cadb148f0b5b14d) by [@zbeyens](https://github.com/zbeyens) – In an editor whose elements store ids, such as with Plate's `ElementIdPlugin`, refuse to load a document whose element id is an empty string, a number or an object. The load throws an `EditorSchemaValidationError` instead of keeping or replacing the id.

- [`f234c5b`](https://github.com/udecode/plate/commit/f234c5b179e08d3b08a711830b1c5eb0621013f9) by [@felixfeng33](https://github.com/felixfeng33) – Fix rejecting a suggested line break that dropped another author's pending format on the emptied line, such as an alignment or a heading. The format now stays pending on the line that remains, and accepting or rejecting it works as before.

- [`6ff3575`](https://github.com/udecode/plate/commit/6ff35759331cd592ebd98041661867452cd38ecf) by [@zbeyens](https://github.com/zbeyens) – Keep element ids when content is replaced

  - In an editor whose elements store ids, `tx.value.replace`, `tx.nodes.replace` and `tx.nodes.replaceChildren` give each incoming element without an id the id of the old element it replaces. Elements pair by equal content, in order, then by order between those pairs. Replacing a document with equal content keeps every id and records no change.
  - An id an incoming element already holds stays on that element. An element with no counterpart gets a new id.

- [`d8c1a41`](https://github.com/udecode/plate/commit/d8c1a41975443dbdbc40ba22ecd976beff7086a0) by [@zbeyens](https://github.com/zbeyens) –

  - Keep a heading that became the required title when a schema migration runs in the same update, instead of adding an empty title above it
  - Keep the id of a required title that an update rebuilds, in an editor whose elements all hold ids

- [`9eea162`](https://github.com/udecode/plate/commit/9eea162632049240dae787e8853f35c36357446c) by [@zbeyens](https://github.com/zbeyens) –

  - Keep the target of `editor.api.dom.scrollIntoView` inside the part of the page a reader sees when the call passes no options. On a phone with the keyboard open, the target stops above the keyboard instead of behind it, on iOS Safari and on Android Chrome. The page's `scroll-padding` keeps the target clear of a fixed bar, and when the page cannot scroll far enough, the editor's scroll container scrolls the rest. An expanded selection scrolls to its focus end.
  - Scroll to the caret's line when the caret sits on an empty line, where the browser reports an empty caret box. This also applies when the call passes options.

- [`612328a`](https://github.com/udecode/plate/commit/612328a1935c069a5d2f563ad10fe4fc6837f07e) by [@felixfeng33](https://github.com/felixfeng33) – Fix undo after a run of Backspace or Delete in Suggesting mode, which took back one struck character per step. The run now undoes in one step, as it does in Editing.

- [`90d380b`](https://github.com/udecode/plate/commit/90d380b76ce972b8d86579434934c57cff3682b2) by [@felixfeng33](https://github.com/felixfeng33) – Land struck text dragged in Suggesting as the mover's insertion, with its old place still struck, so accepting everything keeps the moved text at the drop

- [`a7b6c57`](https://github.com/udecode/plate/commit/a7b6c5723a163cc74c1dd13a9db33d380b6fc6be) by [@felixfeng33](https://github.com/felixfeng33) – Fix the sync room refusing a suggester's undo of their own withdrawal when the undo puts back another author's pending change. The room now takes back the writer's own entry at suggest access too, as long as the access the writer holds now still covers that entry, so a writer whose access was lowered cannot undo what only the old access let them write.

- [`cb58319`](https://github.com/udecode/plate/commit/cb58319cfe4594f476d5df0a4b19cc508e0557af) by [@zbeyens](https://github.com/zbeyens) – Accept a collaborator's honest edits beside a suggestion in a sync room whose editors store element ids, such as with Plate's `ElementIdPlugin`. The room refused an edit, its undo or redo, an accept and a withdrawal that stored a spare line, and held back for review a decision that crossed a collaborator's concurrent change, such as a suggested wrap or unwrap. Such a decision also dropped the spare line the collaborator's change stored, and lost the collaborator's suggested unwrap of the quote that held the decided line. Accepting a suggested delete across lines that empties the first line now keeps the id that the same delete keeps in a plain editor.

- [`3699047`](https://github.com/udecode/plate/commit/36990472acf4298e2b69cc8bb617efa3b1267dc8) by [@zbeyens](https://github.com/zbeyens) – Drop the spare blocks an author's suggestion stored once that author takes the suggestion back, such as with a Backspace over a suggested Enter, so the document's review marks and `records` keep no spare for a change that is no longer pending.

- [`0f10367`](https://github.com/udecode/plate/commit/0f10367e6b1e44adb49c55d8c5c354019499ef3c) by [@felixfeng33](https://github.com/felixfeng33) – Fix typing inside struck text landing after the pending deletion: the letter now lands at the caret and splits the deletion around it, as an input method already did

- [`5a07fe3`](https://github.com/udecode/plate/commit/5a07fe364ea8d5c2d89ba109c2e298967ac67abe) by [@felixfeng33](https://github.com/felixfeng33) – Fix a letter typed inside a struck line that another author's deletion joined into the line before landing at the end of that line: it now lands at the caret

- [`88fa2bb`](https://github.com/udecode/plate/commit/88fa2bb55661aa8a09ebffee2775a77529b5c9d6) by [@zbeyens](https://github.com/zbeyens) – In an editor whose elements store ids, such as with Plate's `ElementIdPlugin`, undo after a collaborator moves or deletes a line as an editor without ids does. After an Enter at a line's start, the undo could skip a step, drop the letters the collaborator typed or give back the wrong lines.

- [`d1acacc`](https://github.com/udecode/plate/commit/d1acacce0887f53677d36ec655e4333ab204b847) by [@zbeyens](https://github.com/zbeyens) –

  - Move focus to the view that made a step when an undo or redo key in another view of the same `Editable` replays it, such as Mod+Z in the page after typing in a synced block's second copy. The caret goes back to where it was before that typing. Focus stays where the key was pressed when that view is gone, hidden or read-only, or when the step's selection ran from one view into another. It also stays when either view renders in a slot that passes `nodeSelectionFocus`. A step whose plugin history effect settles after the replay, such as creating a comment thread, also leaves focus where the key was pressed.
  - Keep focus in a focused external control when its undo or redo changes a root that another view shows, such as a synced block's copy. When the undo takes back typing in a second external control, focus still moves into that control.
  - Keep the caret in a view where an undo or redo key was pressed when the step was made in another root. After undoing a Delete that the page made across into one synced copy, a Delete in another copy now edits that copy instead of the first one.
  - Keep the caret in the editable that a focus handler moves focus into, instead of moving it back to the editable that received focus first.

- [`ee98035`](https://github.com/udecode/plate/commit/ee98035b92c89077b7b9940bcb8e3f8131ad0195) by [@zbeyens](https://github.com/zbeyens) – Keep the letters a collaborator typed when you undo a change of yours that crossed theirs, in an editor whose elements store ids, such as one with Plate's `ElementIdPlugin`.

- [`533646d`](https://github.com/udecode/plate/commit/533646d922a0c69eb15e6e1501e0db7f5d0221b9) by [@zbeyens](https://github.com/zbeyens) –
  - Fix undo focusing another copy of a shared content root instead of the copy the caret left, when the undo gives that root back to a block, as undoing Unsync of a synced block does.

## 54.0.0-beta.5

### Patch Changes

- [`dee395d`](https://github.com/udecode/plate/commit/dee395d68e25980340ce470257e16c1d37486ac5) by [@zbeyens](https://github.com/zbeyens) –
  - Keep a range anchor made with `deletion: 'nearest'` on its text when a drag moves all of that text within one root, instead of leaving it collapsed where the text was. Undo and redo move it back and forth. A drag of part of the range leaves the anchor on the part that stays, unless the drop rebuilds the block that holds that part. A Suggesting move keeps the anchor on the struck original until the move is decided. A copy, a drag into another editor or root and an editor bound to Yjs or `plitejs/sync` map the range as before.

## 54.0.0-beta.4

### Patch Changes

- [`c5f9275`](https://github.com/udecode/plate/commit/c5f9275d8afb6ffc77c77551e9e74d6956fc243a) by [@felixfeng33](https://github.com/felixfeng33) – Fix accepting a line typed right after another author's pending join, which returned `blocked` until that join was decided. The accept now applies. The line stays where it is stored, and accepting the join later still places it after the joined line, as deciding both at once does.

- [`7428002`](https://github.com/udecode/plate/commit/74280028c1c3a0840d2ea5f983104206e85c6a5a) by [@zbeyens](https://github.com/zbeyens) – Fix `EditorRoot`'s `readOnly` letting a write through in the render that sets it, such as from a removed control's cleanup or a custom element's `connectedCallback`. That write now throws through an `Editable`, `PagedEditable` or `VirtualizedEditable`, also when the render mounts, removes, hides or suspends it. An `EditorReadOnlyProvider` that sets no `readOnly` no longer makes those editables writable.

- [`708a247`](https://github.com/udecode/plate/commit/708a2470c94d02a66a823d1fd05f3c2ff0ad9a6e) by [@felixfeng33](https://github.com/felixfeng33) – Fix accepting a join, or rejecting a split, that merges a line another author inserted or struck, which returned `blocked` until that author's change was decided. The merge now applies, and the other author's change stays pending on its text. Accepting the deletion of a line while another author's join onto it is pending keeps the line empty until the join is decided, as Google Docs does. Decisions of different authors can still give different results in different orders.

- [`a8d490e`](https://github.com/udecode/plate/commit/a8d490eeddc3031ceea145693201a55ed46fc18d) by [@zbeyens](https://github.com/zbeyens) – Add `nodes.byId(id)` to reads and transactions, and accept `{ id }` as a node target

  - `editor.read.nodes.byId(id)`, or `tx.nodes.byId(id)` inside an update, returns the element that holds the stored `id` as `{ key, node, path, root? }`, or `null` when no element holds it.
  - Node reads and node transforms accept `at: { id }`, such as `editor.update.nodes.move({ at: { id }, to })`, and a write reaches the element in its own root. An id that no element holds changes nothing.
  - Add `WithNodeTarget<Options>` and `PlacedTarget<T>` to type a plugin method whose `at` takes every node target.
  - Both need a schema that declares `id` as a generated, unique string on every element type, as Plate's `ElementIdPlugin` does. With any other schema they throw.

  **Migration:** In an editor whose elements store ids, `unique.holder('id', value)` throws. Use `nodes.byId(value)`.

- [`263988d`](https://github.com/udecode/plate/commit/263988d12543f1b88f94df987de6f2c22730bd40) by [@zbeyens](https://github.com/zbeyens) –

  - Fix pasting a copy that ends in a quote, such as text copied from a paragraph into the quote after it or across two quotes, into the middle of a paragraph, which changed nothing. The first copied line now joins the text before the caret, and the last lands in a quote with the text after the caret.
  - Fix pasting two titles into the middle of a block, which changed nothing. Each pasted block now takes the type its place allows. In a title, the second title becomes a paragraph, as it does when you press Return in a title.

- [`dc2d018`](https://github.com/udecode/plate/commit/dc2d0182b361c78e257819f47251993efef70ecf) by [@zbeyens](https://github.com/zbeyens) –

  - Fix the text after the caret taking the last pasted block's properties, such as `checked`, and losing the destination block's, such as `align`, when you paste a copy of quoted paragraphs into the middle of a quoted paragraph. It now keeps the destination block's properties, as Return splits them.
  - Fix pasting blocks that equal the destination block into its middle keeping a `split: 'drop'` property and the destination's unique value on the text after the caret. That text now gets the properties Return gives it.

- [`6016f0d`](https://github.com/udecode/plate/commit/6016f0da5257dc6752e84cc43e51e7e96b73b0dc) by [@zbeyens](https://github.com/zbeyens) –

  - Add `editor.read.ranges.isEmpty(range)`, which answers whether a range covers no letter and no whole void element, such as a mention.
  - Add the `hideEmpty` option to `createAnnotationStore`. An annotation whose range covers nothing then resolves with `range: null`, leaves `getAnnotationsAt`, and its listeners hear when its text is deleted or comes back, or when a plugin reconfigure changes what counts as content.
  - Fix a view without a preview reading the preview its editor shows. It now reads the stored document.

- [`64c3257`](https://github.com/udecode/plate/commit/64c32576914dc34edf9a3225da8bdc177bb50df8) by [@zbeyens](https://github.com/zbeyens) –

  - Keep a view that sets its own authored mode showing that mode while the editor it comes from shows a review preview. The view `EditorRoot` mounts copies the editor's mode when it mounts, so call `setView` on that mounted view to change what it shows.
  - Fix a document view read throwing while the editor it comes from shows a review preview.

- [`c16a73c`](https://github.com/udecode/plate/commit/c16a73c0c5c24de614973e4d84f0c0f5f2743d78) by [@zbeyens](https://github.com/zbeyens) –
  - Fix `nodes.byId`, `unique.holder` and `at: { id }` targets in a transaction over a view of another document. They find the element that held the value in the view's document, where a copy the transaction inserted before that element used to take the value. This holds in the main root and in named roots, and inside a `collaboration`-tagged update of the source editor.
  - Refuse a spec that a transaction over a view of another document built when the source editor applies it, with `Cannot apply a transaction spec outside its base state.`

## 54.0.0-beta.3

### Patch Changes

- [`cccbe29`](https://github.com/udecode/plate/commit/cccbe29c2ef277001e4bc9c1aac92e8e5b793be0) by [@zbeyens](https://github.com/zbeyens) – Fix Next.js production builds with Turbopack's default scope hoisting, where a page with an editor failed to prerender with `Editor read registrations must be created by the plugin read factory`. Apps no longer need `experimental.turbopackScopeHoisting: false`.

- [`18448e7`](https://github.com/udecode/plate/commit/18448e77a2959b390df58552c551e36a9d548225) by [@zbeyens](https://github.com/zbeyens) – Fix a delete into a code block turning all of its lines into text of the block before it. Delete at the end of the block before joins only the first code line, and the code block keeps its other lines and its language. A range delete that covers the whole block before removes that block and keeps the code block whole.

- [`18448e7`](https://github.com/udecode/plate/commit/18448e77a2959b390df58552c551e36a9d548225) by [@zbeyens](https://github.com/zbeyens) – Fix a click right of a code line putting the caret at another line's end or at the block's start. A click past a line's end now puts the caret at that line's end, and a click on an empty line puts it on that line.

- [`44ce4cb`](https://github.com/udecode/plate/commit/44ce4cb2dd551e17acd58f7a49aa211f07b751bd) by [@zbeyens](https://github.com/zbeyens) – Fix Backspace and Delete next to mentions, inline voids and inlines a caret may not stop in

  - Word Backspace and word Delete count a mention or another inline void as one word, and remove only that atom with the spaces between it and the caret.
  - Backspace and Delete inside or at the edge of a writable inline with `selectable: false` remove one character, as they do in a link.
  - Delete that stops before a read-only inline leaves the caret before it, so the next Delete removes it and typing works.
  - Backspace and Delete beside a block with `selectable: false` remove it whole even when it holds a mention.

- [`77ca905`](https://github.com/udecode/plate/commit/77ca90539f73cd6bddbcd4c7fb0c4a1dab584123) by [@zbeyens](https://github.com/zbeyens) – Open closed content, such as a closed details, when a block drag rests on its block for 800 ms, so the drop can land inside. The content's `onMaterialize` callback runs with the new `drag` reason; ignore that reason to keep the content closed during a drag.

- [`1861fc4`](https://github.com/udecode/plate/commit/1861fc48528693ece514c4d3cc775383ada4564b) by [@zbeyens](https://github.com/zbeyens) – Fix the range a paste or a transfer copy returns with the authored plugin in Editing, which started one character late when the pasted text joined the text before it.

- [`eff0999`](https://github.com/udecode/plate/commit/eff0999e8ba281964882aa5f776c7fc04d0f68c1) by [@zbeyens](https://github.com/zbeyens) –

  - Return `stale` from an external-text view's `dispatch` when the editor refuses the edit, such as one Suggesting cannot record, and reset the view to the editor's text.
  - Keep the undo boundary when the editor refuses an external-text edit, so the next edit after a composition gets its own undo step.

- [`7ca1ad5`](https://github.com/udecode/plate/commit/7ca1ad5d3a5b6dd6fa812b60f9047729a0556fec) by [@zbeyens](https://github.com/zbeyens) – Fix ArrowDown and ArrowUp in Firefox into a block that scrolls, such as a code block with `overflow-x: auto`, which put the caret at the end of the block instead of on its nearest line

- [`022a98b`](https://github.com/udecode/plate/commit/022a98b252147243b9650a4178e574952533a9c0) by [@zbeyens](https://github.com/zbeyens) – Run a plugin's `update` factory the first time an update or a correction reads its group, not at the start of every update, so updates that never read a group skip it

- [`0b0f932`](https://github.com/udecode/plate/commit/0b0f9326a08ad366d4f7dd1ad43cbcdf360a472f) by [@zbeyens](https://github.com/zbeyens) – Fix pasting blocks at a caret inside a link. A quote pasted in the middle of a link in a quoted paragraph no longer splits the quote in three, and blocks pasted at a link's start or end land just outside the link instead of joining into one line.

- [`8623edf`](https://github.com/udecode/plate/commit/8623edf160e107071a9f2503cfd6fe4af9f194a7) by [@zbeyens](https://github.com/zbeyens) – Fix the caret after pasting a link right before another link, or an inline void such as a mention right before another inline void, so a typed letter lands between the two

- [`d472a04`](https://github.com/udecode/plate/commit/d472a04e8a5bcec2e90b3329046440cc2626bbf9) by [@zbeyens](https://github.com/zbeyens) – Fix the caret and selection in mixed content and around marked controls

  - Home and End stay on the text before or after a block nested in a text block.
  - After a command removes a text element's only text, a typed letter lands in that element.
  - A click after a double-click in decorated text, such as a lint underline, puts the caret at the clicked offset.
  - A read-only editor keeps its selection painted after a command that re-renders it, such as Add comment.
  - A triple-click selects only the clicked line in a code block or a block with line breaks, and only the clicked text beside a nested block.
  - A backward selection stays backward after typing over it and undoing.
  - The selection stays painted when focus moves to a marked control in Firefox or Safari.

- [`7ca1ad5`](https://github.com/udecode/plate/commit/7ca1ad5d3a5b6dd6fa812b60f9047729a0556fec) by [@zbeyens](https://github.com/zbeyens) – Fix Undo and Redo pressed in an independent editor nested in a void element, which ran the outer editor's history instead of its own

- [`674a565`](https://github.com/udecode/plate/commit/674a565e3f73ed1984c808533e3bf6e294a01b86) by [@zbeyens](https://github.com/zbeyens) –

  - Fix a paste into a code block, or any element whose schema allows one text, being refused in Editing and in your own pending code block in Suggesting.
  - Fix a letter or newline typed in Editing at the start or end of a pending code block, or in an empty one, being refused. The text now joins the block's suggestion.
  - Fix a letter or paste in Editing being refused in a code block whose text holds another author's pending format, such as a color.
  - Refuse typing, Enter, paste, Backspace, Delete and mark toggles in a code block whose deletion is pending, in Suggesting and Editing, instead of landing the edit beside the block or in its struck text. The refusal reaches `subscribeRefusals` as `unrepresentable`. Decide the block's pending deletion first.

- [`60c44c5`](https://github.com/udecode/plate/commit/60c44c532a70d967ec322e76bdfe07d15035a947) by [@zbeyens](https://github.com/zbeyens) – Fix `RangeGeometry.clipRect` and `visible` for an Editable whose text paints outside its own box without clipping, such as a board's. A popup placed by `useSelectionGeometry`, such as the floating toolbar, now shows over that text, and `useEditableClip` cuts by the same area.

- [`16716a6`](https://github.com/udecode/plate/commit/16716a6ba1bccb566d9943d83c1a52d2d022b380) by [@zbeyens](https://github.com/zbeyens) – Give each pasted or duplicated element a new value for every unique property another property's `references` names, such as a field id, and point each copied reference at the copy. A reference whose target the paste or duplicate drops keeps naming the original.

- [`70560ee`](https://github.com/udecode/plate/commit/70560ee1527dc29f995e9002bdf76e415db3a921) by [@zbeyens](https://github.com/zbeyens) – Fix a property write in the same update as a paste, a document replace or a content completion, such as a plugin completing a pasted field's id, which landed on another node or was lost when the authored plugin recorded the update

- [`94e8d60`](https://github.com/udecode/plate/commit/94e8d601632fb77df76472a2e88416cce0882af6) by [@zbeyens](https://github.com/zbeyens) – Fix a closed quote pasted at a caret inside a quoted paragraph losing the text after the caret. A table pasted at a caret inside a table cell keeps the cell's text after the caret too.

- [`19995c7`](https://github.com/udecode/plate/commit/19995c74c45639dca5897295c263343cca9abde3) by [@zbeyens](https://github.com/zbeyens) – Add `namedBy` to a schema record set, so a set declares which set's records point at its records through a `names` function that lists the ids a record points at.

  - An editor created on a saved value leaves out the records of that set that nothing points at and `keep` does not accept, so the next save drops them.
  - `tx.history.restore` stops undo or redo before a step whose replay would point a record at a missing one.
  - Undo and redo skip writes to a record set the current schema retains.

- [`02007e6`](https://github.com/udecode/plate/commit/02007e6cc93732f7a318eb4554a54b7e11e361f5) by [@zbeyens](https://github.com/zbeyens) – Open a document's saved records faster. Each record loads once as text and parses the first time something reads it. Records read back from `editor.read.value()` now always list their keys in sorted order, as records written after the open already did

- [`806ba41`](https://github.com/udecode/plate/commit/806ba41d773c40f130f80f67674c8f026e33c78c) by [@zbeyens](https://github.com/zbeyens) –

  - Return `{ reason, status: 'blocked' }` from `editor.api.history.undo()` and `redo()` when the editor refuses the replay, instead of throwing, and pass it to the Editable's `onHistoryReplay` for a keyboard undo or redo. The step stays in history.
  - Fix history left busy after a session undo or redo, such as a comment thread restore.
  - Send an edit that a plugin makes in reaction to a remote Yjs import or another collaboration update to the other peers.
  - Fix the authored plugin's `subscribeRefusals` passing on refusals from other plugins, such as a node write veto.

- [`60c44c5`](https://github.com/udecode/plate/commit/60c44c532a70d967ec322e76bdfe07d15035a947) by [@zbeyens](https://github.com/zbeyens) – Remove `useSelectionView` from `plitejs/react`. Use `useCaretEditor()` for the editor of the root that holds the caret.

- [`67de7de`](https://github.com/udecode/plate/commit/67de7de401b603c4a71e4283587286517348b093) by [@zbeyens](https://github.com/zbeyens) – Make `useRootEditor()` and `useCaretEditor()` return one editor per root under an `EditorRoot`, so a lock set through that editor holds after the caret leaves its root and comes back. A renderer inside an editing area, such as a shape on a board, gets an editor of its own, so a lock set from outside never reaches it. The editor's `isFocused()`, `isComposing()`, `focus()` and `blur()` act on the editing area that shows its root, and throw while none does.

- [`5c0aff5`](https://github.com/udecode/plate/commit/5c0aff5d261697b1e237946af31fc5230ad72247) by [@zbeyens](https://github.com/zbeyens) – Add `editor.read.schema.canPlace(nodes, { at, replace, root })`, which answers whether `nodes` can land at a slot, or take the place of the child there, under the rule `tx.blocks.insert` enforces. A menu can disable what the parent cannot hold.

- [`b294cdf`](https://github.com/udecode/plate/commit/b294cdf5ebc9fd62d70061c426d885a407491c92) by [@zbeyens](https://github.com/zbeyens) – Fix selector hooks calling a custom `equalityFn` with `null` before the first result. `equalityFn` now takes `(a: T, b: T) => boolean`.

- [`24651f9`](https://github.com/udecode/plate/commit/24651f9a8b2b18aa4c688372f5439939140c77d2) by [@zbeyens](https://github.com/zbeyens) – Fix `tx.blocks.toggle(props, { wrap: true })` wrapping each selected block in its own wrapper. Adjacent selected blocks with the same parent now share one wrapper.

- [`97828f2`](https://github.com/udecode/plate/commit/97828f2d8cd638eb7cfb04b3af52672a4421a515) by [@zbeyens](https://github.com/zbeyens) –

  - Fix `unique.holder` in an authored preview or a projected document view returning the stored document's key and path, or nothing. A read that finds a node by a unique id, such as a board's `read.board.shape`, now works there.

- [`59aa10b`](https://github.com/udecode/plate/commit/59aa10b3a3eef9563da6922c2af40f152d3ea840) by [@zbeyens](https://github.com/zbeyens) – Speed up typing in documents whose schema declares a `unique` property, such as block ids.

- [`25fc8f2`](https://github.com/udecode/plate/commit/25fc8f20106154152fc9ccf8c52c12a72034aee8) by [@zbeyens](https://github.com/zbeyens) – Make `editor.plugin(Plugin)` on a React view editor, such as the one `useRootEditor()` returns, return the same object on every call, so a hook that lists it as a dependency no longer runs again on each render.

- [`1946357`](https://github.com/udecode/plate/commit/19463579aa5562d0a10dbf5e84c8736c5b902d41) by [@zbeyens](https://github.com/zbeyens) – Let `setEditorViewing()` take the editor `createEditor()` returns instead of throwing. That editor has no Mode apart from its lock, so Viewing locks it and leaving Viewing unlocks it, as `setEditorReadOnly()` does.

- [`014d1c8`](https://github.com/udecode/plate/commit/014d1c8b9deca538c10d053383d71d865d2cfd62) by [@zbeyens](https://github.com/zbeyens) – Fix selections across blocks a virtualized editor has not mounted, and arrow keys beside hidden content

  - A Shift-click or Shift+ArrowDown range that reaches unmounted blocks stays selected, and the next letter replaces it.
  - Undo that restores a range far above the viewport scrolls to it and shows it selected.
  - ArrowUp and ArrowDown after a click move into content an app hides, such as a collapsed accordion, instead of skipping past it.

- [`faf5cc3`](https://github.com/udecode/plate/commit/faf5cc3847d5afbf10c948782659bf02b1bdcc17) by [@zbeyens](https://github.com/zbeyens) –

  - Fix Backspace after a triple-click putting the caret at the end of the block above. The caret now starts the block that moves up.
  - Fix Backspace after a triple-click on the last block, a block next to a table or a table's only cell removing it. The block or cell now stays, empty, with the caret in it.
  - Fix Backspace over whole blocks selected as text replacing them with a paragraph. The first block stays, so a checklist item keeps its checkbox.
  - Fix typing over several whole blocks giving the new text the default block type. The text now takes the first block's type.

- [`70d5dc5`](https://github.com/udecode/plate/commit/70d5dc57d61365fc0a03a11bdc6d293e15e9f2b6) by [@zbeyens](https://github.com/zbeyens) –
  - Fix `compare` text changes to mark whole words instead of letters, so "like" to "love" is one change instead of "ik" to "ov"

## 54.0.0-beta.2

## 0.124.1

### Patch Changes

- [#6040](https://github.com/ianstormtaylor/slate/pull/6040) [`20a1a937`](https://github.com/ianstormtaylor/slate/commit/20a1a9371538dda1911d533e0f02b1655ffffa12) Thanks [@12joan](https://github.com/12joan)! - - Harden property accessors against untrusted keys
  - Fix incorrect argument types for the `compare` and `merge` options of `Transforms.setNodes`

## 0.124.0

### Minor Changes

- [#6006](https://github.com/ianstormtaylor/slate/pull/6006) [`72e4f025`](https://github.com/ianstormtaylor/slate/commit/72e4f025761ea7670d4944c0f25fc6da97f1e5f5) Thanks [@skorenb](https://github.com/skorenb)! - Added `force` property to `normalizeNode` passed from `normalize` method

### Patch Changes

- [#6018](https://github.com/ianstormtaylor/slate/pull/6018) [`91321bdc`](https://github.com/ianstormtaylor/slate/commit/91321bdcd2c6c0baef010bbcde3079e11841e69f) Thanks [@12joan](https://github.com/12joan)! - Do not allow paths to contain strings when getting nodes

- [#6024](https://github.com/ianstormtaylor/slate/pull/6024) [`a1729221`](https://github.com/ianstormtaylor/slate/commit/a1729221a0c5785f48493177beb81b4b8ef08594) Thanks [@juliankrispel](https://github.com/juliankrispel)! - Fix normalization hanging when merging text under non-selectable elements

## 0.123.0

### Minor Changes

- [#6000](https://github.com/ianstormtaylor/slate/pull/6000) [`8d9bf305`](https://github.com/ianstormtaylor/slate/commit/8d9bf30595a6fad62ff15e302ab489ff46a2515a) Thanks [@nabbydude](https://github.com/nabbydude)! - Added `Location.isPath`, `Location.isPoint`, `Location.isRange`, and `Location.isSpan` functions, as efficient type discriminators. Use these instead of `Path.isPath`, `Point.isPoint`, `Range.isRange`, and `Span.isSpan` whenever possible.

## 0.122.0

### Minor Changes

- [#5970](https://github.com/ianstormtaylor/slate/pull/5970) [`893cac3e`](https://github.com/ianstormtaylor/slate/commit/893cac3e4ec9233e8499ad93b2b063dddb22371f) Thanks [@nabbydude](https://github.com/nabbydude)! - Optimized normalizeNode implementation, should work the same, but may behave slightly differently if you give it something really malformed

## 0.121.0

### Minor Changes

- # [#5982](https://github.com/ianstormtaylor/slate/pull/5982) [`dd4a77b3`](https://github.com/ianstormtaylor/slate/commit/dd4a77b3c5bb5d2d3cd6a62f49d6f318d30d6727) Thanks [@nabbydude](https://github.com/nabbydude)! - Add `Node.isEditor`, `Node.isElement`, and `Node.isText` as alternative type guards for when we already know the object is a node. Use these new functions instead of `Editor.isEditor`, `Element.isElement`, and `Text.isText` whenever possible, the classic functions are only necessary for typechecking an entirely unknown object.

## 0.120.0

### Patch Changes

- [#5971](https://github.com/ianstormtaylor/slate/pull/5971) [`addf0c51`](https://github.com/ianstormtaylor/slate/commit/addf0c5128bd48693f86a2c97cea133b66dd87e6) Thanks [@nabbydude](https://github.com/nabbydude)! - Removed the last traces of immer and eliminated it as a dependency

## 0.118.1

### Patch Changes

- [#5929](https://github.com/ianstormtaylor/slate/pull/5929) [`fdaa9c80`](https://github.com/ianstormtaylor/slate/commit/fdaa9c8088e81bde2618784b42027be44598d11c) Thanks [@12joan](https://github.com/12joan)! - - Fix error when a non-selectable node has no next or previous node

  - Do not return points from `Editor.positions` that are inside non-selectable nodes
    - Previously, `editor.isSelectable` was handled incorrectly inside `Editor.positions`. When encountering a non-selectable node, it would immediately return the point before or after it (depending on `reverse`), but it would not skip returning points inside the non-selectable node if more than one point was consumed from `Editor.positions`.

- [#5943](https://github.com/ianstormtaylor/slate/pull/5943) [`aaad6717`](https://github.com/ianstormtaylor/slate/commit/aaad6717d2f3a74c2295b59c40bcc86cbb5a9b54) Thanks [@12joan](https://github.com/12joan)! - Fix: The `split: true` option on `Transforms.wrapNodes` does not work correctly when one or more points is at the start or end of a text node.

- [#5926](https://github.com/ianstormtaylor/slate/pull/5926) [`cf10119a`](https://github.com/ianstormtaylor/slate/commit/cf10119ad858b79d624d1e35814f534c20a9d362) Thanks [@12joan](https://github.com/12joan)! - Use generics for the return type of `Node.fragment`

## 0.118.0

### Minor Changes

- [#5923](https://github.com/ianstormtaylor/slate/pull/5923) [`ba33735a`](https://github.com/ianstormtaylor/slate/commit/ba33735a8ca7ca7437e891365451d25a6646a4c7) Thanks [@12joan](https://github.com/12joan)! - - When removing a text node containing the cursor, always perfer placing the cursor in a sibling text node if one exists.
  - Previously, the selection would enter a sibling inline in some circumstances, even when a sibling text node was available.
  - The most noticeable effect of this change occurs when pressing backspace at the start of line N when the last non-empty node in line N-1 is an inline.
    - Before, the cursor would be placed inside the inline.
    - Now, the cursor is placed outside the inline.

## 0.117.2

### Patch Changes

- [#5899](https://github.com/ianstormtaylor/slate/pull/5899) [`94fb04a4`](https://github.com/ianstormtaylor/slate/commit/94fb04a42c0d071c0778dd1369afb360c1ce5f11) Thanks [@12joan](https://github.com/12joan)! - Fix: `editor.selection` is sometimes replaced with a new object even if the selection did not change

## 0.117.0

### Minor Changes

- [#5885](https://github.com/ianstormtaylor/slate/pull/5885) [`c56a98fd`](https://github.com/ianstormtaylor/slate/commit/c56a98fd65183ddd9e0e711e615687bf2437e677) Thanks [@felixfeng33](https://github.com/felixfeng33)! - - Remove `ignoreNonSelectable` option from positions,before,after,nodes.
  - Fix move behavior when encounter non-selectable inline voids.

### Patch Changes

- [#5890](https://github.com/ianstormtaylor/slate/pull/5890) [`9862ae71`](https://github.com/ianstormtaylor/slate/commit/9862ae71bff60d99f423b44937ec9cf662698622) Thanks [@joblolin95](https://github.com/joblolin95)! - Handle backspace correctly for grapheme clusters in Burmese, Hindi, Khmer, Malayalam, Oriya, Punjabi, Tamil, and Telugu.

## 0.116.0

### Patch Changes

- [#5871](https://github.com/ianstormtaylor/slate/pull/5871) [`fb87646e`](https://github.com/ianstormtaylor/slate/commit/fb87646e8643e1d0547134cea9d1f57912f06a92) Thanks [@12joan](https://github.com/12joan)! - - PERF: Use pure JS instead of Immer for applying operations and transforming points and ranges. Immer is now used only for producing fragments.

## 0.115.1

### Patch Changes

- [#5887](https://github.com/ianstormtaylor/slate/pull/5887) [`293aca9c`](https://github.com/ianstormtaylor/slate/commit/293aca9c7aa20ec5b99bbe1130237fa6b7ee758d) Thanks [@12joan](https://github.com/12joan)! - Handle backspace correctly for grapheme clusters in Bengali

## 0.115.0

### Minor Changes

- [#5878](https://github.com/ianstormtaylor/slate/pull/5878) [`11b957a4`](https://github.com/ianstormtaylor/slate/commit/11b957a44171634d032d79ad8feaf548b78e58b0) Thanks [@ahoisl](https://github.com/ahoisl)! - Allow to prevent data-loss in normalizeNode

### Patch Changes

- [#5880](https://github.com/ianstormtaylor/slate/pull/5880) [`de260565`](https://github.com/ianstormtaylor/slate/commit/de260565c70c1a39acd02961f76ede6ff094b881) Thanks [@nabbydude](https://github.com/nabbydude)! - Optimize editor#above and allow passing a location that doesnt exist as long as its parent exists

- [#5875](https://github.com/ianstormtaylor/slate/pull/5875) [`896bc9c7`](https://github.com/ianstormtaylor/slate/commit/896bc9c7c75e929e861e341fc4d7cc7395e8e82a) Thanks [@12joan](https://github.com/12joan)! - Fix: Inserting a fragment containing exactly two blocks merges those blocks together.

- [#5859](https://github.com/ianstormtaylor/slate/pull/5859) [`72532fd2`](https://github.com/ianstormtaylor/slate/commit/72532fd2d7be594251ea26fefb5c1ce8337b76ed) Thanks [@12joan](https://github.com/12joan)! - Optimize `isElement`, `isText`, `isNodeList` and `isEditor` by removing dependency on `is-plain-object` and by performing shallow checks by default. To perform a full check, including all descendants, pass the `{ deep: true }` option to `isElement`, `isNodeList` or `isEditor`.

## 0.114.0

### Minor Changes

- [#5850](https://github.com/ianstormtaylor/slate/pull/5850) [`22a3dda3`](https://github.com/ianstormtaylor/slate/commit/22a3dda36d4362d5dfdb9a75836297dae8cd7f9e) Thanks [@zbeyens](https://github.com/zbeyens)! - - Update `Text.decorations` to return the positions in addition to the leaf nodes: `{ leaf: Text, position?: { start: number, end: number, isFirst: boolean, isLast: boolean } }[]`.

## 0.113.0

### Minor Changes

- [#5843](https://github.com/ianstormtaylor/slate/pull/5843) [`63c0db5b`](https://github.com/ianstormtaylor/slate/commit/63c0db5b862137490baf2883d4378efd0b6311de) Thanks [@12joan](https://github.com/12joan)! - Add `pass` option to `Editor.nodes`, which is passed through to `Node.nodes`.

### Patch Changes

- [#5842](https://github.com/ianstormtaylor/slate/pull/5842) [`463ef3a6`](https://github.com/ianstormtaylor/slate/commit/463ef3a6504020a869fa06e4dd722f72de32677a) Thanks [@wkq](https://github.com/wkq)! - fix: correct dirty path update for Text nodes

## 0.112.0

### Minor Changes

- [#5776](https://github.com/ianstormtaylor/slate/pull/5776) [`5a1c728c`](https://github.com/ianstormtaylor/slate/commit/5a1c728c62bcc6bafe60b9598946bb3adde21cdf) Thanks [@yf-yang](https://github.com/yf-yang)! - Add `merge` optional function to decorations and change related type signatures to `DecoratedRange`. Now developers can specify how two decoration object with the same key but different value are merged together if they overlap"

### Patch Changes

- [#5768](https://github.com/ianstormtaylor/slate/pull/5768) [`4bc552f7`](https://github.com/ianstormtaylor/slate/commit/4bc552f71ff75c4b7ad18386a65dabdd8b4e1bba) Thanks [@ahoisl](https://github.com/ahoisl)! - Keep data in normalization when blocks are not allowed

## 0.110.2

### Patch Changes

- [#5723](https://github.com/ianstormtaylor/slate/pull/5723) [`ee2c4540`](https://github.com/ianstormtaylor/slate/commit/ee2c45408cba9ca827df3bab0696ba5cb5ace886) Thanks [@RavenColEvol](https://github.com/RavenColEvol)! - feat: add Node.getIf method

- [#5725](https://github.com/ianstormtaylor/slate/pull/5725) [`f31167cf`](https://github.com/ianstormtaylor/slate/commit/f31167cf5fa0b4f0385cd4db9123ebe403141e11) Thanks [@WindRunnerMax](https://github.com/WindRunnerMax)! - fix marks at the start of the selection

- [#5729](https://github.com/ianstormtaylor/slate/pull/5729) [`b1a10216`](https://github.com/ianstormtaylor/slate/commit/b1a1021612b504bbc75488d650dc4d3eb926f20c) Thanks [@electroluxcode](https://github.com/electroluxcode)! - feat: add prop surrounds with range

## 0.103.0

### Minor Changes

- [#5621](https://github.com/ianstormtaylor/slate/pull/5621) [`d271c4be`](https://github.com/ianstormtaylor/slate/commit/d271c4be543027be2197f353d7ea61b51e9c48c6) Thanks [@felixfeng33](https://github.com/felixfeng33)! - Add a `shouldMergeNodesRemovePrevNode` editor method to control when `Transforms.mergeNodes` should remove the previous node rather than carrying out a merge operation.

### Patch Changes

- [#5620](https://github.com/ianstormtaylor/slate/pull/5620) [`4470f370`](https://github.com/ianstormtaylor/slate/commit/4470f370570ed1f2dce8b4b58d6117d3a87fa6c0) Thanks [@JohnCosta27](https://github.com/JohnCosta27)! - Making `normalizeNode` capable of normalizing erronous nodes, making slate more resilient.

## 0.102.0

### Minor Changes

- [#5543](https://github.com/ianstormtaylor/slate/pull/5543) [`3aaf3b51`](https://github.com/ianstormtaylor/slate/commit/3aaf3b517c2020c198bffe0f3aa8156746914408) Thanks [@mainhanu](https://github.com/mainhanu)! - Transform.insertNodes & Transform.insertFragment performance optimize

## 0.101.5

### Patch Changes

- [#5316](https://github.com/ianstormtaylor/slate/pull/5316) [`8ba3a9c0`](https://github.com/ianstormtaylor/slate/commit/8ba3a9c0348f73324b7c9ec32a4bbd348564d4f0) Thanks [@GeneralChauhan](https://github.com/GeneralChauhan)! - Punctuation Mark "+" Support Added

## 0.101.4

### Patch Changes

- [#5580](https://github.com/ianstormtaylor/slate/pull/5580) [`a374895b`](https://github.com/ianstormtaylor/slate/commit/a374895b3265ad60dbfe563eaa1a9415a440620e) Thanks [@Kaporos](https://github.com/Kaporos)! - Fix firefox double-click marks issue

## 0.101.1

### Patch Changes

- [#5562](https://github.com/ianstormtaylor/slate/pull/5562) [`91400a8e`](https://github.com/ianstormtaylor/slate/commit/91400a8e341b20194ce2fca078d8ba4b7a0476ea) Thanks [@YaoKaiLun](https://github.com/YaoKaiLun)! - Fix the 'select' parameter of the insertNodes function has been overridden

## 0.100.0

### Minor Changes

- [#5528](https://github.com/ianstormtaylor/slate/pull/5528) [`c4c14882`](https://github.com/ianstormtaylor/slate/commit/c4c14882edf13828f6583a88e50754ce63583bd7) Thanks [@dylans](https://github.com/dylans)! - Update dependencies to React 18, Node 20, TS 5.2, etc.

## 0.94.1

### Patch Changes

- [#5415](https://github.com/ianstormtaylor/slate/pull/5415) [`01f0210b`](https://github.com/ianstormtaylor/slate/commit/01f0210bccfe2c3a81c252f527bad9ded36a68ff) Thanks [@zbeyens](https://github.com/zbeyens)! - `Editor.insertFragment`, `Editor.insertNode`, `Editor.insertText` now accept `options`. For all insert methods, the default location is now the editor selection if `at` is not defined, or the end of document if `editor.selection` is not defined.

## 0.94.0

### Minor Changes

- [#5307](https://github.com/ianstormtaylor/slate/pull/5307) [`3243c7e3`](https://github.com/ianstormtaylor/slate/commit/3243c7e34ac2602618c67c88b1b7df07fde1c2ec) Thanks [@zbeyens](https://github.com/zbeyens)! - New Features:

  - All **`Editor`** and **`Transforms`** methods now call **`editor`** methods. For example: **`Transforms.insertBreak`** now calls **`editor.insertBreak`**.
  - **`editor.setNodes`** now calls **`setNodes`**, an exported function that implements the default editor behavior.
  - You can now override **`editor.setNodes`** with your own implementation.
  - You can use either **`Editor.setNodes`** or **`editor.setNodes`** in your code, and both will use your overridden behavior.

  The **`editor`** object now has many more methods:

  ```tsx
  export interface BaseEditor {
    // Core state.

    children: Descendant[];
    selection: Selection;
    operations: Operation[];
    marks: EditorMarks | null;

    // Overrideable core methods.

    apply: (operation: Operation) => void;
    getDirtyPaths: (operation: Operation) => Path[];
    getFragment: () => Descendant[];
    isElementReadOnly: (element: Element) => boolean;
    isSelectable: (element: Element) => boolean;
    markableVoid: (element: Element) => boolean;
    normalizeNode: (
      entry: NodeEntry,
      options?: { operation?: Operation }
    ) => void;
    onChange: (options?: { operation?: Operation }) => void;
    shouldNormalize: ({
      iteration,
      dirtyPaths,
      operation,
    }: {
      iteration: number;
      initialDirtyPathsLength: number;
      dirtyPaths: Path[];
      operation?: Operation;
    }) => boolean;

    // Overrideable core transforms.

    addMark: OmitFirstArg<typeof Editor.addMark>;
    collapse: OmitFirstArg<typeof Transforms.collapse>;
    delete: OmitFirstArg<typeof Transforms.delete>;
    deleteBackward: (unit: TextUnit) => void;
    deleteForward: (unit: TextUnit) => void;
    deleteSlice: OmitFirstArg<typeof Editor.deleteSlice>;
    deselect: OmitFirstArg<typeof Transforms.deselect>;
    insertBreak: OmitFirstArg<typeof Editor.insertBreak>;
    insertFragment: OmitFirstArg<typeof Transforms.insertFragment>;
    insertNode: OmitFirstArg<typeof Editor.insertNode>;
    insertNodes: OmitFirstArg<typeof Transforms.insertNodes>;
    insertSoftBreak: OmitFirstArg<typeof Editor.insertSoftBreak>;
    insertText: OmitFirstArg<typeof Transforms.insertText>;
    liftNodes: OmitFirstArg<typeof Transforms.liftNodes>;
    mergeNodes: OmitFirstArg<typeof Transforms.mergeNodes>;
    move: OmitFirstArg<typeof Transforms.move>;
    moveNodes: OmitFirstArg<typeof Transforms.moveNodes>;
    normalize: OmitFirstArg<typeof Editor.normalize>;
    removeMark: OmitFirstArg<typeof Editor.removeMark>;
    removeNodes: OmitFirstArg<typeof Transforms.removeNodes>;
    select: OmitFirstArg<typeof Transforms.select>;
    setNodes: <T extends Node>(
      props: Partial<T>,
      options?: {
        at?: Location;
        match?: NodeMatch<T>;
        mode?: MaximizeMode;
        hanging?: boolean;
        split?: boolean;
        voids?: boolean;
        compare?: PropsCompare;
        merge?: PropsMerge;
      }
    ) => void;
    setNormalizing: OmitFirstArg<typeof Editor.setNormalizing>;
    setPoint: OmitFirstArg<typeof Transforms.setPoint>;
    setSelection: OmitFirstArg<typeof Transforms.setSelection>;
    splitNodes: OmitFirstArg<typeof Transforms.splitNodes>;
    unsetNodes: OmitFirstArg<typeof Transforms.unsetNodes>;
    unwrapNodes: OmitFirstArg<typeof Transforms.unwrapNodes>;
    withoutNormalizing: OmitFirstArg<typeof Editor.withoutNormalizing>;
    wrapNodes: OmitFirstArg<typeof Transforms.wrapNodes>;

    // Overrideable core queries.

    above: <T extends Ancestor>(
      options?: EditorAboveOptions<T>
    ) => NodeEntry<T> | undefined;
    after: OmitFirstArg<typeof Editor.after>;
    before: OmitFirstArg<typeof Editor.before>;
    edges: OmitFirstArg<typeof Editor.edges>;
    elementReadOnly: OmitFirstArg<typeof Editor.elementReadOnly>;
    end: OmitFirstArg<typeof Editor.end>;
    first: OmitFirstArg<typeof Editor.first>;
    fragment: OmitFirstArg<typeof Editor.fragment>;
    getMarks: OmitFirstArg<typeof Editor.marks>;
    hasBlocks: OmitFirstArg<typeof Editor.hasBlocks>;
    hasInlines: OmitFirstArg<typeof Editor.hasInlines>;
    hasPath: OmitFirstArg<typeof Editor.hasPath>;
    hasTexts: OmitFirstArg<typeof Editor.hasTexts>;
    isBlock: OmitFirstArg<typeof Editor.isBlock>;
    isEdge: OmitFirstArg<typeof Editor.isEdge>;
    isEmpty: OmitFirstArg<typeof Editor.isEmpty>;
    isEnd: OmitFirstArg<typeof Editor.isEnd>;
    isInline: OmitFirstArg<typeof Editor.isInline>;
    isNormalizing: OmitFirstArg<typeof Editor.isNormalizing>;
    isStart: OmitFirstArg<typeof Editor.isStart>;
    isVoid: OmitFirstArg<typeof Editor.isVoid>;
    last: OmitFirstArg<typeof Editor.last>;
    leaf: OmitFirstArg<typeof Editor.leaf>;
    levels: <T extends Node>(
      options?: EditorLevelsOptions<T>
    ) => Generator<NodeEntry<T>, void, undefined>;
    next: <T extends Descendant>(
      options?: EditorNextOptions<T>
    ) => NodeEntry<T> | undefined;
    node: OmitFirstArg<typeof Editor.node>;
    nodes: <T extends Node>(
      options?: EditorNodesOptions<T>
    ) => Generator<NodeEntry<T>, void, undefined>;
    parent: OmitFirstArg<typeof Editor.parent>;
    path: OmitFirstArg<typeof Editor.path>;
    pathRef: OmitFirstArg<typeof Editor.pathRef>;
    pathRefs: OmitFirstArg<typeof Editor.pathRefs>;
    point: OmitFirstArg<typeof Editor.point>;
    pointRef: OmitFirstArg<typeof Editor.pointRef>;
    pointRefs: OmitFirstArg<typeof Editor.pointRefs>;
    positions: OmitFirstArg<typeof Editor.positions>;
    previous: <T extends Node>(
      options?: EditorPreviousOptions<T>
    ) => NodeEntry<T> | undefined;
    range: OmitFirstArg<typeof Editor.range>;
    rangeRef: OmitFirstArg<typeof Editor.rangeRef>;
    rangeRefs: OmitFirstArg<typeof Editor.rangeRefs>;
    start: OmitFirstArg<typeof Editor.start>;
    string: OmitFirstArg<typeof Editor.string>;
    unhangRange: OmitFirstArg<typeof Editor.unhangRange>;
    void: OmitFirstArg<typeof Editor.void>;
  }
  ```

  Note:

  - None of these method implementations have changed.
  - **`getMarks`** is an exception, as there is already **`editor.marks`** that stores the current marks.
  - **`Transforms.insertText`** has not been moved to **`editor`** yet: there is already an **`editor.insertText`** method with extended behavior. This may change in a future release, but this release is trying to avoid any breaking changes.
  - **`editor.insertText`** has a new argument (third): **`options?: TextInsertTextOptions`** to match **`Transforms.insertText`**.

  Bug Fixes:

  - Moving JSDoc's to the interface type to allow IDEs access to the interface methods.

### Patch Changes

- [#5396](https://github.com/ianstormtaylor/slate/pull/5396) [`bc945eb1`](https://github.com/ianstormtaylor/slate/commit/bc945eb12c612ef2688869d256416c8e37e32c07) Thanks [@Moerphy](https://github.com/Moerphy)! - Correct core normalization that could cause wrong nodes to be removed

## 0.93.0

### Minor Changes

- [#5374](https://github.com/ianstormtaylor/slate/pull/5374) [`b52e08b0`](https://github.com/ianstormtaylor/slate/commit/b52e08b0eafdcf1c77439e282c9dc89a4c72fbf1) Thanks [@12joan](https://github.com/12joan)! - - Add `isSelectable` to `editor` (default true). A non-selectable element is skipped over when navigating using arrow keys.
  - Add `ignoreNonSelectable` to `Editor.nodes`, `Editor.positions`, `Editor.after` and `Editor.before` (default false)
  - `Transforms.move` ignores non-selectable elements

* [#5374](https://github.com/ianstormtaylor/slate/pull/5374) [`b52e08b0`](https://github.com/ianstormtaylor/slate/commit/b52e08b0eafdcf1c77439e282c9dc89a4c72fbf1) Thanks [@12joan](https://github.com/12joan)! - - Add `isElementReadOnly` to `editor`. A read-only element behaves much like a void with regard to selection and deletion, but renders its `children` the same as any other non-void node.

## 0.91.4

### Patch Changes

- [#5311](https://github.com/ianstormtaylor/slate/pull/5311) [`0ac72a62`](https://github.com/ianstormtaylor/slate/commit/0ac72a626c41a9e259dc945b408d09367eca4b3f) Thanks [@zbeyens](https://github.com/zbeyens)! - Fix #5295 regression. `editor.shouldNormalize` new option: `initialDirtyPathsLength: number`

## 0.91.3

### Patch Changes

- [#5295](https://github.com/ianstormtaylor/slate/pull/5295) [`84f811a7`](https://github.com/ianstormtaylor/slate/commit/84f811a79c9b76050cb3dbe424efca3192cc44c6) Thanks [@zbeyens](https://github.com/zbeyens)! - New `editor` method that can be overridden to control when the normalization should stop. Default behavior (unchanged) is to throw an error when it iterates over 42 times the dirty paths length.

  ```ts
  shouldNormalize: ({
    iteration,
    dirtyPaths,
    operation,
  }: {
    iteration: number;
    dirtyPaths: Path[];
    operation?: Operation;
  }) => boolean;
  ```

  - `editor.onChange` signature change: `(options?: { operation?: Operation }) => void` where `operation` is triggering the function.
  - `editor.normalizeNode` signature change: `(entry: NodeEntry, options?: { operation?: Operation }) => void` where `operation` is triggering the function.
  - `EditorNormalizeOptions` new option `operation?: Operation` where `operation` is triggering the function.

## 0.91.1

### Patch Changes

- [#5251](https://github.com/ianstormtaylor/slate/pull/5251) [`6fa4b954`](https://github.com/ianstormtaylor/slate/commit/6fa4b954a5e4c67cff87d00b1253b2a838c0db94) Thanks [@YaoKaiLun](https://github.com/YaoKaiLun)! - Fix the cursor jump to an unexpected position after deleting in android

## 0.90.0

### Patch Changes

- [#5278](https://github.com/ianstormtaylor/slate/pull/5278) [`9c4097a2`](https://github.com/ianstormtaylor/slate/commit/9c4097a26fa92718e6f4fc1f984a70fb5af42ca2) Thanks [@kylemclean](https://github.com/kylemclean)! - Revert to using inline styles for default editor styles

## 0.88.1

### Patch Changes

- [#5235](https://github.com/ianstormtaylor/slate/pull/5235) [`36203b3f`](https://github.com/ianstormtaylor/slate/commit/36203b3f10fc1ee154923c7c75ce7912fec1e6f7) Thanks [@ppiotrowicz](https://github.com/ppiotrowicz)! - Fixed Editor.above method that always returned undefined with Point location

## 0.87.0

### Minor Changes

- [#5206](https://github.com/ianstormtaylor/slate/pull/5206) [`96b7fcdb`](https://github.com/ianstormtaylor/slate/commit/96b7fcdbf98a7c8908f5d9613d9898cb24a8ae47) Thanks [@kylemclean](https://github.com/kylemclean)! - Use stylesheet for default styles on Editable components

## 0.86.0

### Patch Changes

- [#5189](https://github.com/ianstormtaylor/slate/pull/5189) [`fbc9838f`](https://github.com/ianstormtaylor/slate/commit/fbc9838fd72e78bfa9af49013981939773dcca11) Thanks [@SmilinBrian](https://github.com/SmilinBrian)! - Add hanging option to unsetNodes so it matches setNodes

* [#5193](https://github.com/ianstormtaylor/slate/pull/5193) [`6909a8f7`](https://github.com/ianstormtaylor/slate/commit/6909a8f7da0f70b1ef3b5c3a665e8d0d09e6fa99) Thanks [@SmilinBrian](https://github.com/SmilinBrian)! - Stops Editor.unhangRange() from adjusting the range in some cases when it was not actually hanging

- [#5186](https://github.com/ianstormtaylor/slate/pull/5186) [`e416d00b`](https://github.com/ianstormtaylor/slate/commit/e416d00b6c95d05a1e10f738bfbbddd6cb940ab6) Thanks [@SmilinBrian](https://github.com/SmilinBrian)! - Report marks applied to a markableVoid if selection is collapsed

## 0.85.0

### Patch Changes

- [#5135](https://github.com/ianstormtaylor/slate/pull/5135) [`346f6572`](https://github.com/ianstormtaylor/slate/commit/346f6572fc8fdb6504bb18d8676f5bdeef7014eb) Thanks [@SmilinBrian](https://github.com/SmilinBrian)! - Allow void elements to receive marks via markableVoid()

* [#5168](https://github.com/ianstormtaylor/slate/pull/5168) [`3c49ff28`](https://github.com/ianstormtaylor/slate/commit/3c49ff28b3d188f69d8361bd682b7e8d0a1c13b6) Thanks [@i-artist](https://github.com/i-artist)! - Fixed above method that failed to get parentEntry when selection was range

## 0.84.0

### Minor Changes

- [#5137](https://github.com/ianstormtaylor/slate/pull/5137) [`a2184d86`](https://github.com/ianstormtaylor/slate/commit/a2184d86571cfd0d89beb67863c444a988174937) Thanks [@mainhanu](https://github.com/mainhanu)! - transform.delete and transform.insertFragment performance optimize

## 0.82.1

### Patch Changes

- [#5069](https://github.com/ianstormtaylor/slate/pull/5069) [`46d113fe`](https://github.com/ianstormtaylor/slate/commit/46d113fe1e102c87772681fdd90a086e37a3200d) Thanks [@krenzke](https://github.com/krenzke)! - Expose getDirtyPaths method on Editor object to allow for customization

## 0.82.0

### Patch Changes

- [#4988](https://github.com/ianstormtaylor/slate/pull/4988) [`fbab6331`](https://github.com/ianstormtaylor/slate/commit/fbab6331a5ecebd9e98c6c8c87d6f4b3b7c43bd0) Thanks [@BitPhinix](https://github.com/BitPhinix)! - Android input handling rewrite, replace composition insert prefixes with decoration based mark placeholders

## 0.81.3

### Patch Changes

- [#5042](https://github.com/ianstormtaylor/slate/pull/5042) [`11a93e65`](https://github.com/ianstormtaylor/slate/commit/11a93e65de4b197a43777e575caf13d7a05d5dc9) Thanks [@bryanph](https://github.com/bryanph)! - Upgrade next.js and source-map-loader packages

* [#5018](https://github.com/ianstormtaylor/slate/pull/5018) [`f13cd6b9`](https://github.com/ianstormtaylor/slate/commit/f13cd6b9180e18201b2a001b6f5d109218071319) Thanks [@ulion](https://github.com/ulion)! - Fix for insertFragment text/inline + block mixed fragments.

## 0.81.2

### Patch Changes

- [#5029](https://github.com/ianstormtaylor/slate/pull/5029) [`736662f8`](https://github.com/ianstormtaylor/slate/commit/736662f80838902f8560554fae704c13c5d8e227) Thanks [@hanagejet](https://github.com/hanagejet)! - fix: `Path.previous()` dose not working when path is `null`

## 0.81.1

### Patch Changes

- [#5015](https://github.com/ianstormtaylor/slate/pull/5015) [`9ae37287`](https://github.com/ianstormtaylor/slate/commit/9ae372875df1ee3ef6041f5d6bd2f57ee8291ea0) Thanks [@tithanayut](https://github.com/tithanayut)! - Fix deleteBackward behavior for Thai script where deleting N character(s) backward should delete N code point(s) instead of an entire grapheme cluster

## 0.81.0

### Minor Changes

- [#4999](https://github.com/ianstormtaylor/slate/pull/4999) [`fe13a8f9`](https://github.com/ianstormtaylor/slate/commit/fe13a8f9e750569342ee004951e34233ab6614bf) Thanks [@alexandercampbell](https://github.com/alexandercampbell)! - Add new Plite.Scrubber interface to allow scrubbing end user data from exception text. The default behavior remains unchanged.

## 0.80.0

### Minor Changes

- [#4892](https://github.com/ianstormtaylor/slate/pull/4892) [`d2fc25c3`](https://github.com/ianstormtaylor/slate/commit/d2fc25c3c31453597f59cd2ac6ba087a1beb1fe3) Thanks [@suilang](https://github.com/suilang)! - update insertText logic when selection is not collapsed

### Patch Changes

- [#5008](https://github.com/ianstormtaylor/slate/pull/5008) [`e9ea2815`](https://github.com/ianstormtaylor/slate/commit/e9ea2815950fc6b78fb0a2ba0e5d95c8553ac023) Thanks [@steve-codaio](https://github.com/steve-codaio)! - Revert to previous position behavior around inline voids

## 0.78.0

### Minor Changes

- [#4974](https://github.com/ianstormtaylor/slate/pull/4974) [`3b7a1bf7`](https://github.com/ianstormtaylor/slate/commit/3b7a1bf72d0c3951416c771f7f149bfbda411111) Thanks [@dylans](https://github.com/dylans)! - Added types for options and common string literals, thanks @JoshuaKGoldberg

## 0.77.2

### Patch Changes

- [#4952](https://github.com/ianstormtaylor/slate/pull/4952) [`9ce0a08c`](https://github.com/ianstormtaylor/slate/commit/9ce0a08c2a8b2b72df14141a06ca08825a66d472) Thanks [@steve-codaio](https://github.com/steve-codaio)! - Fix positions iteration when starting inside an inline void node

## 0.77.0

### Patch Changes

- [#4939](https://github.com/ianstormtaylor/slate/pull/4939) [`c39c8082`](https://github.com/ianstormtaylor/slate/commit/c39c8082a97dec8fc9ba64568d817ba87e348b48) Thanks [@ahoisl](https://github.com/ahoisl)! - Fix pointRef leaks caused by not unref'ing

## 0.76.1

### Patch Changes

- [#4914](https://github.com/ianstormtaylor/slate/pull/4914) [`aff67312`](https://github.com/ianstormtaylor/slate/commit/aff67312cbfa7e45df5cf6abcaec9f4f7d5f1a89) Thanks [@sennpang](https://github.com/sennpang)! - Fixed Triple click selection and copy&paste in read-only mode

## 0.76.0

### Minor Changes

- [#4873](https://github.com/ianstormtaylor/slate/pull/4873) [`20acca4b`](https://github.com/ianstormtaylor/slate/commit/20acca4bc8f31bd1aa6fbca2c49aaae5f31cadfe) Thanks [@bryanph](https://github.com/bryanph)! - A different behavior for inserting a soft break with shift+enter is quite common in rich text editors. Right now you have to do this in onKeyDown which is not so nice. This adds a separate insertSoftBreak method on the editor instance that gets called when a soft break is inserted. This maintains the current default behavior for backwards compatibility (it just splits the block). But at least you can easily overwrite it now.

  If you rely on overwriting editor.insertBreak for extra behavior for soft breaks this might be a breaking change for you and you should overwrite editor.insertSoftBreak instead.

### Patch Changes

- [#4912](https://github.com/ianstormtaylor/slate/pull/4912) [`43ca2b56`](https://github.com/ianstormtaylor/slate/commit/43ca2b56c8bd8bcc30dd38808dd191f804d53ae4) Thanks [@zhugexinxin](https://github.com/zhugexinxin)! - feat: add merge to setNodes and test

## 0.75.0

### Patch Changes

- [#4889](https://github.com/ianstormtaylor/slate/pull/4889) [`970523f`](https://github.com/ianstormtaylor/slate/commit/970523f881bf1918f91cb9de87c961dfb965e8a1)(https://github.com/ianstormtaylor/slate/commit/970523f881bf1918f91cb9de87c961dfb965e8a1) Thanks [@zhugexinxin](https://github.com/zhugexinxin)! - feat: add custom compare node props

## 0.73.1

### Patch Changes

- [#4858](https://github.com/ianstormtaylor/slate/pull/4858) [`33be22f3`](https://github.com/ianstormtaylor/slate/commit/33be22f3e3a0321ded199b13c0d97ae577c6b941) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Reverted #4804 as it triggered an exception when inserting text with multi-block selection

## 0.73.0

### Minor Changes

- [#4848](https://github.com/ianstormtaylor/slate/pull/4848) [`482b090e`](https://github.com/ianstormtaylor/slate/commit/482b090e6f6f4c5fbc85e6dd2ea65387156ae8b5) Thanks [@rockettomatooo](https://github.com/rockettomatooo)! - fix point transform for insert_text operations to account for affinity

## 0.72.8

### Patch Changes

- [#4804](https://github.com/ianstormtaylor/slate/pull/4804) [`03861afc`](https://github.com/ianstormtaylor/slate/commit/03861afc62c3b27339d20151ca8a3e52f51ff973) Thanks [@suilang](https://github.com/suilang)! - update insertText logic when selection is not collapsed

## 0.72.3

### Patch Changes

- [#4703](https://github.com/ianstormtaylor/slate/pull/4703) [`205d4b7e`](https://github.com/ianstormtaylor/slate/commit/205d4b7e66b30ec911e8968a736593aaf2be1567) Thanks [@e1himself](https://github.com/e1himself)! - Add tests for Editor.unhangRange() behavior

## 0.72.2

### Patch Changes

- [#4729](https://github.com/ianstormtaylor/slate/pull/4729) [`ab62da20`](https://github.com/ianstormtaylor/slate/commit/ab62da2064921f534ce158f20cd853d2d904f6f6) Thanks [@ahoisl](https://github.com/ahoisl)! - chore: add vscode launch.json debug config

* [#4735](https://github.com/ianstormtaylor/slate/pull/4735) [`e5427ddd`](https://github.com/ianstormtaylor/slate/commit/e5427dddfc57b4362b7545e9971cdfb9b05d5c3d) Thanks [@steve-codaio](https://github.com/steve-codaio)! - Optimize path transforms during normalization

## 0.72.0

### Patch Changes

- [#4708](https://github.com/ianstormtaylor/slate/pull/4708) [`2fc7ad92`](https://github.com/ianstormtaylor/slate/commit/2fc7ad924cfbb75de59f685eeabb0375769201b9) Thanks [@bryanph](https://github.com/bryanph)! - Allow `Operation` type to be extended

  For example:

  ```
  import type { BaseOperation } from 'plitejs'

  type CustomOperation =
   | BaseOperation
   | YourCustomOperation
   | AnotherCustomOperation

  declare module 'plitejs' {
    interface CustomTypes {
      Operation: CustomOperation;
    }
  }
  ```

## 0.71.0

### Minor Changes

- [#4672](https://github.com/ianstormtaylor/slate/pull/4672) [`2523dc4f`](https://github.com/ianstormtaylor/slate/commit/2523dc4f6e7fee81baf77a67da4c3adaab921f15) Thanks [@VictorBaron](https://github.com/VictorBaron)! - Fix - deep-equals was always returning true when array props were equals.

### Patch Changes

- [#4671](https://github.com/ianstormtaylor/slate/pull/4671) [`e3afda94`](https://github.com/ianstormtaylor/slate/commit/e3afda946685795237f748e76c7bb051c09cb7fa) Thanks [@unageek](https://github.com/unageek)! - Fixed the issue where the cursor jumps more than one character unexpectedly

## 0.70.0

### Minor Changes

- [#4565](https://github.com/ianstormtaylor/slate/pull/4565) [`5818aca5`](https://github.com/ianstormtaylor/slate/commit/5818aca5038f38465a5769fe944f184be0255341) Thanks [@oliger](https://github.com/oliger)! - Fix issue with unicode 1.1 smileys followed by a variation selector.

### Patch Changes

- [#4638](https://github.com/ianstormtaylor/slate/pull/4638) [`e0f41514`](https://github.com/ianstormtaylor/slate/commit/e0f41514a1e0e866297904be16eff82702e8afd8) Thanks [@e1himself](https://github.com/e1himself)! - Improve typescript type of `props` argument of `Transforms.setNodes()`

## 0.67.1

### Patch Changes

- [#4578](https://github.com/ianstormtaylor/slate/pull/4578) [`67badb7d`](https://github.com/ianstormtaylor/slate/commit/67badb7dd03c6d36d31b90689247553c0386d771) Thanks [@jameshfisher](https://github.com/jameshfisher)! - Allow typing at the end of inline elements

## 0.66.5

### Patch Changes

- [#4552](https://github.com/ianstormtaylor/slate/pull/4552) [`37d60c58`](https://github.com/ianstormtaylor/slate/commit/37d60c58b8d4fb844f31888b518be6c2a01fb110) Thanks [@clauderic](https://github.com/clauderic)! - Only apply Firefox `toPlitePoint()` offset fix when the cloned contents end in `\n\n` instead of just `\n`.

## 0.66.2

### Patch Changes

- [#4523](https://github.com/ianstormtaylor/slate/pull/4523) [`0da12c17`](https://github.com/ianstormtaylor/slate/commit/0da12c17dc0484f065af2a270d352593a65c1577) Thanks [@steve-codaio](https://github.com/steve-codaio)! - Fix setNodes when called with 'split' and a collapsed range

## 0.66.1

### Patch Changes

- [#4518](https://github.com/ianstormtaylor/slate/pull/4518) [`6ec399d4`](https://github.com/ianstormtaylor/slate/commit/6ec399d4db60f1a8d59268c333b43a26dc518b79) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Fixed flaw in deep-equal algorithm when dealing with nested mark objects

* [#4511](https://github.com/ianstormtaylor/slate/pull/4511) [`2af6868d`](https://github.com/ianstormtaylor/slate/commit/2af6868d41b8d797eebdcba5edb18638fe62fd45) Thanks [@dylans](https://github.com/dylans)! - update release process for yarn 3

- [#4516](https://github.com/ianstormtaylor/slate/pull/4516) [`59ca7a8f`](https://github.com/ianstormtaylor/slate/commit/59ca7a8f518c7735c89148ff1d9a8ae9dcf4297f) Thanks [@dylans](https://github.com/dylans)! - another attempt to get the automated changeset workflow working again

## 0.66.0

### Minor Changes

- [#4489](https://github.com/ianstormtaylor/slate/pull/4489) [`1b560de3`](https://github.com/ianstormtaylor/slate/commit/1b560de3e13d08cdc95d7f659a497ff0f07d296a) Thanks [@nemanja-tosic](https://github.com/nemanja-tosic)! - Fix paste to empty node losing structure of first block

* [#4326](https://github.com/ianstormtaylor/slate/pull/4326) [`00259003`](https://github.com/ianstormtaylor/slate/commit/0025900349b2c2ff92c044b97389969fa32a9200) Thanks [@oliger](https://github.com/oliger)! - Add support for [flag](https://emojipedia.org/emoji-flag-sequence/), [keycap](https://emojipedia.org/emoji-keycap-sequence/) and [tag](https://emojipedia.org/emoji-tag-sequence/) unicode sequences.

- [#4276](https://github.com/ianstormtaylor/slate/pull/4276) [`6f47cbbe`](https://github.com/ianstormtaylor/slate/commit/6f47cbbe0d8f320be8baf02a6e26d756d226cfca) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Switched from `fast-deep-equal` to a custom deep equality check. This restores the ability for text nodes with mark values set to `undefined` to merge with text nodes missing those keys.

* [#4431](https://github.com/ianstormtaylor/slate/pull/4431) [`55ff8f00`](https://github.com/ianstormtaylor/slate/commit/55ff8f00e46e5fd0f2aef41da321c02b6d3a0f70) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Fixed regression in #4208 where normalization on empty block nodes could not be overridden

- [#3820](https://github.com/ianstormtaylor/slate/pull/3820) [`c6203a2d`](https://github.com/ianstormtaylor/slate/commit/c6203a2d682325e550d4f4b9fc3ee3ca3429e466) Thanks [@githoniel](https://github.com/githoniel)! - unwrapNode call liftNode in reverse order to keep nested block

* [#4428](https://github.com/ianstormtaylor/slate/pull/4428) [`b47d3fd1`](https://github.com/ianstormtaylor/slate/commit/b47d3fd191c6b76585898ec9b8c490f15dcff2da) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Don't set `null` in `set_node`'s `newProperties` object when using `Transforms.unsetNodes()`

### Patch Changes

- [#4132](https://github.com/ianstormtaylor/slate/pull/4132) [`48b71294`](https://github.com/ianstormtaylor/slate/commit/48b7129447347c9cf7a0535026287896ef59779b) Thanks [@ulion](https://github.com/ulion)! - Make onDomSelectionChange trigger after onClick.

* [#4500](https://github.com/ianstormtaylor/slate/pull/4500) [`50bb3d7e`](https://github.com/ianstormtaylor/slate/commit/50bb3d7e32d640957018831526235ca656963f1d) Thanks [@tubbo](https://github.com/tubbo)! - Upgrade `is-plain-object` to v5.0.0

- [#4482](https://github.com/ianstormtaylor/slate/pull/4482) [`dd752df1`](https://github.com/ianstormtaylor/slate/commit/dd752df11dc90da6bd6add88d1cfa6f00f03912b) Thanks [@Jokcy](https://github.com/Jokcy)! - Fix cursor not correct issue after insert multiple nodes with `Transform.insertNodes`

* [#4296](https://github.com/ianstormtaylor/slate/pull/4296) [`479a7591`](https://github.com/ianstormtaylor/slate/commit/479a759108bc0f903715e08d542307566b077227) Thanks [@kellyjosephprice](https://github.com/kellyjosephprice)! - Fix mergeNodes moving node into parent sibling

- [#4458](https://github.com/ianstormtaylor/slate/pull/4458) [`95c759a1`](https://github.com/ianstormtaylor/slate/commit/95c759a19c1e057bbc99148867298a73b014831d) Thanks [@taj-codaio](https://github.com/taj-codaio)! - Normalization now removes empty text nodes after nonempty nodes with differing styles, but before inline nodes.

* [#4505](https://github.com/ianstormtaylor/slate/pull/4505) [`269e59c9`](https://github.com/ianstormtaylor/slate/commit/269e59c93aea31cdb438e9cc07d34cec0e482798) Thanks [@dylans](https://github.com/dylans)! - Immer 9 security update, refactor to support immer 9 API changes

## 0.65.3

### Patch Changes

- [#4253](https://github.com/ianstormtaylor/slate/pull/4253) [`0214b630`](https://github.com/ianstormtaylor/slate/commit/0214b630778e7fa3b6ebcdf6cd9a8e4cf7351bd3) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Fix `Transforms.wrapNodes` crashing when the `match` function matched only the editor

* [#4049](https://github.com/ianstormtaylor/slate/pull/4049) [`6c844227`](https://github.com/ianstormtaylor/slate/commit/6c8442272105ec78b88d38efecb7aab9bb4e41de) Thanks [@ulion](https://github.com/ulion)! - Fix ios chrome ime double input issue.

- [#4421](https://github.com/ianstormtaylor/slate/pull/4421) [`237edc6e`](https://github.com/ianstormtaylor/slate/commit/237edc6ea616c9171611e632e146872a245bdb0e) Thanks [@jaked](https://github.com/jaked)! - fix decorate bug (#4277) without adding extra layers of render tree

* [#4349](https://github.com/ianstormtaylor/slate/pull/4349) [`236754c4`](https://github.com/ianstormtaylor/slate/commit/236754c4d2811d50f8e116cfd5de8d7619553cd9) Thanks [@imdbsd](https://github.com/imdbsd)! - Add isElementType utility to Element interface

## 0.63.0

### Minor Changes

- [#4230](https://github.com/ianstormtaylor/slate/pull/4230) [`796389c7`](https://github.com/ianstormtaylor/slate/commit/796389c7d3d9cead1493abcba6c678cb9dfa979f) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Applying invalid `insert_node` operations will now throw an exception for all invalid paths, not just invalid parent paths.

### Patch Changes

- [#4245](https://github.com/ianstormtaylor/slate/pull/4245) [`b33a531b`](https://github.com/ianstormtaylor/slate/commit/b33a531bd0395ecb23bd9fd1ac1cd1c3b31f92ca) Thanks [@JonasKruckenberg](https://github.com/JonasKruckenberg)! - Removed lodash dependecy to reduce bundled footprint

* [#4208](https://github.com/ianstormtaylor/slate/pull/4208) [`feb293aa`](https://github.com/ianstormtaylor/slate/commit/feb293aaa2c02fe3ad319bd021e66908ee770a6e) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Fix `Error: Cannot get the start point in the node at path [...] because it has no start text node` caused by normalizing a document where some elements have no children

- [#4230](https://github.com/ianstormtaylor/slate/pull/4230) [`796389c7`](https://github.com/ianstormtaylor/slate/commit/796389c7d3d9cead1493abcba6c678cb9dfa979f) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Exceptions in `editor.apply()` and `Editor.withoutNormalizing()` will no longer leave the editor in an invalid state

* [#4227](https://github.com/ianstormtaylor/slate/pull/4227) [`e6413d46`](https://github.com/ianstormtaylor/slate/commit/e6413d46256f6fc60549974242d3ff6ba61e2968) Thanks [@ulion](https://github.com/ulion)! - Fixed a bug that would allow multiple changes to be scheduled at the same time.

## 0.62.1

### Patch Changes

- [#4193](https://github.com/ianstormtaylor/slate/pull/4193) [`fd70dc0b`](https://github.com/ianstormtaylor/slate/commit/fd70dc0b2c0d06edb9490874fb831161b9759cba) Thanks [@beorn](https://github.com/beorn)! - Fixed insert and remove text operations to no-op without any text.

* [#4078](https://github.com/ianstormtaylor/slate/pull/4078) [`2dad21d1`](https://github.com/ianstormtaylor/slate/commit/2dad21d1d75750e7148b10bdea3ce921a79cbf33) Thanks [@TheSpyder](https://github.com/TheSpyder)! - Fixed inversion of `set_node` operations that delete properties on nodes.

- [#4168](https://github.com/ianstormtaylor/slate/pull/4168) [`95f402c5`](https://github.com/ianstormtaylor/slate/commit/95f402c59414331b2eeca9a19bd2c73c0ab6cd6c) Thanks [@ridhambhat](https://github.com/ridhambhat)! - Fixed a bug in splitting and applying overlapping marks to text nodes.

## 0.62.0

### Minor Changes

- [`c6002024`](https://github.com/ianstormtaylor/slate/commit/c60020244b9d25094edb0ffcca8b49dead9b31dc) - **Updated `Text.equals` to deeply compare text node properties.** Previously it only did a shallow comparison, but this made it harder to keep track of more complex data structures at the text level.

* [#4154](https://github.com/ianstormtaylor/slate/pull/4154) [`7283c51f`](https://github.com/ianstormtaylor/slate/commit/7283c51feb83cb8522bc16efce09bb01c29400b9) Thanks [@ianstormtaylor](https://github.com/ianstormtaylor)! - **Start using [🦋 Changesets](https://github.com/atlassian/changesets) to manage releases.** Going forward, whenever a pull request is made that fixes or adds functionality to Plite, it will need to be accompanied by a changset Markdown file describing the change. These files will be automatically used in the release process when bump the versions of Plite and compiling the changelog.

- [`c6002024`](https://github.com/ianstormtaylor/slate/commit/c60020244b9d25094edb0ffcca8b49dead9b31dc) - **Added support for custom selection properties.** Previously you could set custom properties on the selection objects but it was not a fully supported feature because there was no way to delete them later. Now custom properties are officially supported and deleting them once set is possible.

### Patch Changes

- [`c6002024`](https://github.com/ianstormtaylor/slate/commit/c60020244b9d25094edb0ffcca8b49dead9b31dc) - Fixed `move_node` operations to normalize the node in question.

* [`c6002024`](https://github.com/ianstormtaylor/slate/commit/c60020244b9d25094edb0ffcca8b49dead9b31dc) - Added memoization logic to `Node.isNodeList` and `Editor.isEditor` to speed up common code paths.

- [`c6002024`](https://github.com/ianstormtaylor/slate/commit/c60020244b9d25094edb0ffcca8b49dead9b31dc) - Fixed a bug when merging deeply nested multi-child nodes.

* [`c6002024`](https://github.com/ianstormtaylor/slate/commit/c60020244b9d25094edb0ffcca8b49dead9b31dc) - Fixed a bug when deleting a hanging range with a trailing void block node.

- [`c6002024`](https://github.com/ianstormtaylor/slate/commit/c60020244b9d25094edb0ffcca8b49dead9b31dc) - Fixed a bug in `Editor.positions` which caused it to sometimes skip positions in text nodes that were segmented across inlines or marks.
