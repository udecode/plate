---
'plitejs': patch
---

Allow built-in keyboard actions to run when an `onKeyDown` handler calls `event.stopPropagation()` without `event.preventDefault()` or returning `true`
