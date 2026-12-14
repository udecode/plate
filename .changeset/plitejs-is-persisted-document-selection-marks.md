---
'plitejs': patch
---

- Fix `isPersistedDocument` to accept explicit `selection.marks: undefined` (matching `SelectionApi.isText` and `createEditor`) while rejecting `undefined` entries inside `selection.marks`.
