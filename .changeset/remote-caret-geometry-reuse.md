---
'plitejs': patch
---

Speed up typing in a room with many remote carets:

- Measure a moved caret once per change, instead of again in the render its new position causes and once more after it, so a line wrap that moves 50 carets costs 50 measures instead of 150.
- Reuse a caret's DOM position while its text is unchanged, so typing elsewhere in the document no longer maps every remote caret back to the DOM on each keystroke.
