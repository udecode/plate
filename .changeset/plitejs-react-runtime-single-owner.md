---
'plitejs': patch
---

Fix derived view follow state and unmounted `useEditorRootElement` scoping

- Preserve live focus, composing, and DOM reach on same-root views derived from `useRootEditor` while keeping source `readOnly` locks
- Return `null` from `useEditorRootElement` for unmounted non-following views instead of another view's DOM root
