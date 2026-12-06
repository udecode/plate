---
'plitejs': patch
---

Emit neutral `kind: 'grid'` parts (`action`, `count`, `path`, `type`, `unit: 'grid' | 'row' | 'column'`) from `authored.read.details` and `authored.read.groupDetails` for whole-grid, whole-row, and whole-column changes on schemas declaring `structure: { kind: 'grid' }`, folding matching column-size splices and suppressing ancestor-covered inner grid parts. Exhaustive switches on `AuthoredChangePart` and `AuthoredGroupPart` should handle `case 'grid'`.
