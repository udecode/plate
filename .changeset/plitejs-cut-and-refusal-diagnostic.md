---
'plitejs': patch
---

Harden `editor.api.dom.clipboard.cut` against locked owned roots, active reads/updates, authored preview, and focus/selection-only commits during `await`, and report a `lossy` diagnostic when all paste formats are refused.
