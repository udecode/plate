---
'platejs': patch
---

Reuse the outer `EditorRoot` by runtime owner identity, consolidate Plate shell contexts, move built-in placeholder, navigation feedback, list numbering, and tap-order listeners off per-editor React fibers, and defer dormant selection and drag-handle chrome until interaction.
