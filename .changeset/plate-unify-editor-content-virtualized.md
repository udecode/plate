---
'platejs': patch
---

Add `virtualized` prop (`boolean | EditorVirtualizationOptions`) to `EditorContent` and remove `VirtualizedEditorContent`.

**Migration:** Replace `<VirtualizedEditorContent estimatedBlockSize={40} overscan={2} />` from `platejs/react/virtualized` with `<EditorContent virtualized={{ estimatedBlockSize: 40, overscan: 2 }} />` from `platejs/react`. 2D grid windowing (`useGridWindow`, `GridWindowMap`, `useSparseHeightMapViewport`) remains on `platejs/react/virtualized`.
