---
'plitejs': patch
---

- Fix DOM lookup, scroll, and fragment selection mapping on writable lens views whose first visible block starts past index 0 or uses a named root.
- Rebind Editable drag lifecycle listeners when a mounted root moves across documents or iframes, and unify mobile visual-viewport shrink detection without extra document selection listeners.
