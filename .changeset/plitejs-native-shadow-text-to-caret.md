---
'plitejs': patch
---

Route `DOMEditor.textToCaret`, `DOMEditor.resolveRange`, `isSelectableDOMSelection`, and `react/editable/` selection readers through Shadow DOM `getComposedRanges`, fix Android zero-width span cleanup (`textContent`), clear `activeSelectionExport` and advance `syncSelectionRepairId` on root swap/unmount, and collapse duplicate keydown classification into single-pass `resolveEditableKeyDownClassification`.
