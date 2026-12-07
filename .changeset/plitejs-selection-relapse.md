---
'plitejs': patch
---

- Replace `writeDOMSelection` in `plitejs/dom` with editable-scoped `writeEditableDOMSelection`, `clearEditableDOMSelection`, `captureDOMSelection`, `isElementFocused`, and `isNestedEditableOrInput`.
- Fix lens and authored-preview selection projection, named-root lens lifting, parked bookmark restoration, and history focus without double-lifting.
- Fix span-closed and anti-diagonal grid selection representative ranges, multi-range primary preservation, and cross-root `move_node` / backward node / frozen marks handling in `SelectionBookmark`.
