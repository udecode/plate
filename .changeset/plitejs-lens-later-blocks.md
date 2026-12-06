---
'plitejs': patch
---

- Fix clicking, typing, Backspace and Enter in a lens view whose blocks start after the document's first block, such as a later deck slide. The caret now lands in the view's own blocks instead of throwing `Cannot set selection to a target outside this lens.` or `Invalid text offset`.
- Fix commands that a lens view runs at an explicit target, such as typing over a selection, while the editor has pending authored changes.
