---
'platejs': patch
---

Scope `SyncReactPlugin` remote selection decorations to their active root and affected blocks, and skip redundant full-document DOM refreshes for mark-only runtime decorators on mount and collapsed cursor updates.
