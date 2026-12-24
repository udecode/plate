---
'platejs': patch
---

- Keep backward `Delete` on an expanded full-block selection after a collapsed `details` block outside the collapsed body when `at` matches the active selection.
- Pass `adjusted: true` to `nodesMove` in the DnD runtime so pre-shifted drops into nested containers (tables, columns, details) are not double-shifted.
