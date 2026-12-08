---
'plitejs': patch
---

Add `virtualized` prop (`boolean | EditorVirtualizationOptions`) to `EditorContent` with threshold activation, hysteresis, and in-flow gap spacers, and remove `VirtualizedEditorContent`.

**Migration:** Replace `<VirtualizedEditorContent estimatedBlockSize={40} overscan={2} />` from `plitejs/react/virtualized` with `<EditorContent virtualized={{ estimatedBlockSize: 40, overscan: 2 }} />` from `plitejs/react`. 2D grid windowing (`useGridWindow`, `GridWindowMap`, `useSparseHeightMapViewport`) remains on `plitejs/react/virtualized`.
