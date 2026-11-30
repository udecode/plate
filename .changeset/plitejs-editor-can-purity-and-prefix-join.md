---
'plitejs': patch
---

- Keep `editor.can` dry runs from firing plugin `on.transactionChange` listeners, marking the live DOM node map dirty, or advancing the live element ID counter.
- Resolve `joinKeepsPrefixOccupant` against the provided state's root when evaluating the main root while the editor's live selection is in a named root.
