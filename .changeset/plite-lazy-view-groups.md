---
'plitejs': patch
---

Lazily construct plugin read and update namespaces on `createEditorView` reads and transactions so lens views only touch plugins accessed on each keystroke.
