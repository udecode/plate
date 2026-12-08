---
'plitejs': patch
---

- Add `plitejs/calc` subpath with `createCalcGraph`, `analyzeCalcDependencies`, `calcNodeKey`, range/field-set reducers (`createSumReducer`, `createCountReducer`, `createMinReducer`, `createMaxReducer`, `createNumberArithmetic`), and editor/workspace/query bridges (`connectEditorCalc`, `connectWorkspaceCalc`, `connectWorkspaceQueryCalc`).
- Add `PN-Counter` (`createPNCounter`, `addPNCounter`, `mergePNCounter`, `readPNCounter`) and writer-max `OR-Set` (`createORSet`, `addORSet`, `removeORSet`, `mergeORSet`, `hasORSet`, `readORSet`, `observeORSetAdds`, `observeRecordSetRemovals`) CRDT aggregates, plus `property.counter()` and commutative `increment` deltas on record-set fields with add-wins `OR-Set` convergence across local oplog merges.
