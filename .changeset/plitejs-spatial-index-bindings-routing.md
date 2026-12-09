---
'plitejs': patch
---

- Add `plitejs/spatial` with persistent pure-TS `createSpatialTree` (OMT bulk-load, `O(log N)` updates, viewport/point/segment/marquee/lasso queries), `#2`-driven `defineSpatialIndex`, typed CRDT `defineBindingSet` / `createBindingPlugin` / `readBindingsFrom` / `readBindingsTo`, zoom-aware `snapBoundsMove` / `snapBoundsResize` / `snapPointToOutlines`, and `#2`-cached orthogonal `routeOrthogonalConnector` / `defineConnectorRouteIndex`.
- Add `RecordSelection` (`kind: 'record'`) as a built-in `EditorSelection` arm (`SelectionApi.records`, `SelectionApi.isRecord`) with `SelectionBookmark` mapping, history undo/redo restoration, `#4` lens projection and write confinement, and derived `#19` sync presence (`remoteRecordSelection*`, `useSyncRemoteRecordSelection*`).

**Migration:** Exhaustive switches on `EditorSelection` now include `kind: 'record'`. Handle `SelectionApi.isRecord(selection)` where only text, node, multi-range, or grid selections apply.
