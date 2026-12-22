---
'platejs': patch
---

Reuse the root lifecycle record on main-root editor views for function-form `.extend()` plugins without view-local state so commit reconciliation, decorator refreshes, and plugin state stay synchronized across views.
