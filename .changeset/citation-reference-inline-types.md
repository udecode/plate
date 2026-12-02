---
'platejs': patch
---

Allow `extractDocumentReferences` and `evaluateReferenceDrift` in `platejs/reference` to recognize custom inline element types via `inlineTypes` (plus built-in `field` inline elements), and move `BaseReferencePlugin` HTML decode priority from `11` to `15` so `BaseReferencePlugin` and `BaseInlineEquationPlugin` coexist without HTML priority collision.
