---
'plitejs': patch
---

- Fix target classification, model undo/redo, and drag/drop resolution for owned `contentEditable` wrappers, nested editors, child-root focus targets, uppercase `contenteditable="FALSE"`, and Shadow DOM text drops.
- Deliver synchronous `useEditorFocused()` updates across all programmatic focus and blur transitions without duplicate notifications, failed-focus oscillation, or cross-pane blur bleed.
- Prevent detached-root fallback listener leaks and stale cross-document observers across root swaps and unmount cleanup.
