---
'plitejs': patch
---

Unify `plitejs/pagination` into one edge-safe layout authority and placement engine, decompose `plitejs/pagination/react` into modular files, remove unused line-break decoration and float surfaces, and fix multi-column, section-transition, footnote deferral, lens caret caching, and `ResizeObserver` pagination bugs.

**Migration:** Remove references to `createPaginationLineBreakDecorations`, `PageLineBox`, `PageLineBreak`, `PageFlowFloat`, `PagePlacedFloat`, `PageFloatPlacement`, `PageBlockFloatHint`, `PaginationRenderFloatProps`, `renderFloat`, and multi-page `footnoteSpill` fields (`continuedFromPrev`, `continuedOnNext`, `lineRange`).
