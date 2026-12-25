---
'platejs': patch
---

- Hide viewport-culled widget hosts in `PlateView` and skip them in portal readiness checks so off-screen board shapes never leak unpositioned text at the board origin.
- Subscribe `useEditorHistory` to editor view-state changes so `canUndo` and `canRedo` stay accurate after toggling `readOnly` on and off.
