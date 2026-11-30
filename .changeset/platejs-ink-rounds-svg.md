---
'platejs': patch
---

- Add `ink-rounds` (`submitRound`, `read.round`, `read.rounds`) with `ownerField: 'author'` on `ink-marks` and `ink-rounds` plus client `read.canRemoveMark` filtering
- Widen `setDigitized` to store structured `InkDigitizedMeta` (`read.digitized`) and enrich `InkPassage` with spatial `clusters` and `{ author, kind, roundId?, shape }` on `InkPassageMark`
- Export pure-JS zero-DOM `renderInkPassageSvg` from `platejs/ink`
