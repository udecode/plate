---
'plitejs': patch
---

Accept React `nativeEvent` composition signals and an optional editor in `isComposingKeyEvent`, re-export `isComposingKeyEvent`, `ComposingKeyEventLike`, and `ComposingEditorLike` from `plitejs/react`, and guard stale-composition teardown and history shortcuts with it.
