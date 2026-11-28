---
'plitejs': patch
---

- Remove `ExternalTextDispatchResult`; external-text `dispatch`, `select`, `navigateOut`, and `deleteOut` now return `void` and synchronously reset the view (`changes: null`) when rejected or stale.
- Reset active external-text compositions (`changes: null`) when the editor or block becomes read-only, and reset on refused `deleteOut` without moving focus.
