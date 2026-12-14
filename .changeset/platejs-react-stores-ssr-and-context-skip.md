---
'platejs': patch
---

- Fix SSR `useLayoutEffect` warnings in `EditorRoot` and `EditorContent` providers
- Fix `EditorProvider` `useEditorContainerRef()` returning `null` when passed a base editor from `useCreateEditor()`
- Skip `EditorController` context subscriptions when an explicit `editor` or `target` is passed to `useSpeculativeLanes`, `useSpeculativeLane`, `useAnchorGeometry`, `useAnchorGeometryFrame`, `useRangeGeometry`, `useRangeAnchorGeometry`, `useRangeAnchorGeometryFrame`, `useLineBoxAnchors`, `useLineBoxAnchorsFrame`, `useRegisterAnchor`, and `useGlobalHistoryShortcuts`
