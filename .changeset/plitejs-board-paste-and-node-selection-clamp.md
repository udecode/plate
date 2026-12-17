---
'plitejs': patch
---

- Register full DOM capabilities imperatively from React entrypoints so tree-shaking bundlers do not fall back to lean plain-text clipboard on `createEditorView`
- Preserve `NodeSelection` when a child registers a `selectionPolicy: 'skip'` DOM coverage boundary
