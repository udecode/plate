---
'plitejs': patch
---

- Confine lazy transaction iterators (`tx.nodes.entries`, `tx.nodes.levels`, `tx.points.positions`) inside lens projections during `view.update()`.
- Keep strict JSON boundary validation and immutable snapshot freezing consistent between development and `NODE_ENV=production`, reject borrowed-constructor prototype spoofing without `Function.prototype.toString`, and memoize shared-reference DAG validation in `isEditorJsonValue`.
- Fix tree-shaken bundles failing on `createSensitivityLens` and detached `editor.branch({ at }).diff()`, guard `process.env.NODE_ENV` reads in neutral ESM builds, and eliminate V8 call-stack overflows on wide `MeasuredSequence` splices and top-level change ranges.
