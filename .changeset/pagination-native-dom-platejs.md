---
'platejs': patch
---

Replace `<PagedEditorContent />`, Pretext pagination exports (`measurePages`, `createPretextPageLayoutEngine`, `createEstimatedPageLayoutEngine`, `usePageLayoutFragments`), and the `@chenglou/pretext` peer dependency with `PaginationPlugin`, `PaginationContent`, `usePageLayout(editableRef?)`, and `useTableRowPageBreak(element)` for zero-remount Pageless and Paged editing on standard `<EditorContent />`.
