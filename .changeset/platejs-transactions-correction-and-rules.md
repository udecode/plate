---
'platejs': patch
---

Fix a `BaseIndentPlugin` correction crash on top-level paragraphs when `indentMax: 0` is configured, narrow plugin correction and transform input-rule `tx` types to match their runtime transaction surfaces, and strip nested `txOnly` controls on `state.transaction` portals.
