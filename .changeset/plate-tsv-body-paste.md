---
'platejs': patch
---

- Add automatic table creation and single-cell fill or expansion when pasting uniform multi-row tab-separated text into `TablePlugin`
- Decode RFC 4180 escaped internal quotes in tab-separated text and refuse structural table paste expansion on grid-locked tables
