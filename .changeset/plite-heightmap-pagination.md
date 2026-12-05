---
'plitejs': patch
---

Replace `@tanstack/react-virtual` in `plitejs/react/virtualized` with a pure-TypeScript B-tree height map, add `requestMeasure` single-frame DOM read/write batching to `plitejs/react`, add `AnchorGeometry.estimated` for off-screen virtualized targets, add `PageLayoutSnapshot.settled`, window `PaginationSurface` page overlays with viewport-scoped resize observation, and support composing `PaginationSurface` around `VirtualizedEditorContent`
