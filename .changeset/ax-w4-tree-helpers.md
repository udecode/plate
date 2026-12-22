---
'platejs': patch
---

- Export remaining flat tree and selection helpers (`nodeFindTextRanges`, `nodeExtractProps`, `nodeMatches`, `isNodeList`, `nodeParent`, `nodeAncestor`, `nodeAncestors`, `nodeLevels`, `nodeCommon`, `nodeDescendant`, `nodeFragment`, `isRangeSelection`, `selectionText`, `selectionEquals`) from `platejs` and `platejs/core`.
- Implement the `at` path filter in `nodeFindTextRanges` (and `NodeApi.findTextRanges`), throwing `RangeError` when the target path does not exist.
