---
'platejs': patch
---

- Add `Mod+Enter` shortcut in `BaseDetailsPlugin` summary to toggle disclosure open and closed
- Guard `BaseCalloutPlugin` backward `Delete` unwrap and trailing empty `InsertBreak` exit against locked and schema-constrained parents
- Fix `dateInsert` with an explicit `Point` target so the trailing spacer lands at `at`
- Generalize `BaseEquationPlugin` backward `Delete` selection to work when block equations are nested inside containers
- Avoid inserting a duplicate space in `referenceInsert` with `trailingSpace: true` when followed by an existing space
