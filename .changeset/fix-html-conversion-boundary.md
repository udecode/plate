---
'platejs': patch
---

Fix `serializeHtml` default `lossPolicy: 'reject'`, single-pass server `parseHtml`, detached and server HTML table decoding (`firstElementChild`/`lastElementChild` and `tableRow`/`tableCell` schema detection), trimmed HTML attribute URLs, `htmlSerialize` authored projection fallback and list metadata diagnostics, and rich HTML clipboard paste `onPasteResult` reporting.
