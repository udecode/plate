---
'platejs': patch
---

- Fix `usePlateModelRevision` to subscribe only to `$configuration` publication commits instead of every editor commit, preventing unnecessary re-renders during typing, selection, focus, and blur.
- Fix `useRootEditor` to resolve under `EditorController` and `EditorProvider` while preserving editing-area lock isolation inside `EditorContent`.
- Fix `EditorProvider` `useEditorContainerRef` and `useEditableRef` to read live mounted refs, stabilize `EditorContainer` container ref attachment across active view switches, and fix `EditorContentView` nested lock detection and `scrollSelectionIntoView` handler freshness.
