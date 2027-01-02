---
'platejs': patch
---

Remove exports and options that duplicate another one or that nothing uses:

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
