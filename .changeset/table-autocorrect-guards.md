---
'platejs': patch
---

Clamp extreme and staircase raw `rowSpan`/`colSpan` overflow during table paste, ignore `cut` in read-only and authored-preview table views, preserve IME composition during table arrow and select-all keys, return `false` from `useTableResize` on grid-locked or authored-preview tables, and guard column-handle drag start and click-suppression timers in `useTableControls`.
