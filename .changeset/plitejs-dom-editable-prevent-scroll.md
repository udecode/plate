---
'plitejs': patch
---

Respect explicit `contentEditable={false}` on `EditableDOMRoot` without toggling logical `readOnly`, skip focus repair on non-editable roots without `tabindex`, and pass `{ preventScroll: true }` to internal editable focus calls so overlays can freeze DOM editability without viewport jumps.
