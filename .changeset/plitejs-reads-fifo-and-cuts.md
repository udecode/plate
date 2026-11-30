---
'plitejs': patch
---

- Deliver `subscribeCommit` and plugin `on.commit` notifications in commit-version FIFO order during re-entrant updates
- Fix `sameResult` comparison for frozen plain objects containing `text` or `children` properties
- Route `usePath` and `useElementSelected` through the shared selector store and isolate duplicate detached projection node keys
- Remove `editor.read.ranges.project` and `ProjectedRangeSegment`
