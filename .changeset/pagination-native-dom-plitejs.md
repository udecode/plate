---
'plitejs': patch
---

Replace `<PagedEditorContent />`, Pretext off-DOM layout engines (`measurePages`, `createPretextPageLayoutEngine`, `createEstimatedPageLayoutEngine`, `usePageLayoutFragments`), live 2-up spread mode, and the `@chenglou/pretext` peer dependency with a zero-remount native-DOM `PaginationSurface` wrapper, `usePageLayout(editableRef)`, and `useTableRowPageBreak(element)` over standard `<EditorContent />`.
