---
'platejs': minor
---

Add derived sequential footnote display numbering (`numbering: 'literal' | 'document' | 'page'` and `numberingFormat: 'decimal' | 'lower-roman' | 'upper-roman' | 'lower-alpha' | 'upper-alpha' | 'symbol'`), `BaseFootnotePlugin.read.label({ ref })`, `formatFootnoteOrdinal`, `useFootnoteLabel({ ref })`, and explicit `tx.footnote.renumber()` while keeping stored `ref` keys stable for CRDT sync and GFM Markdown. Also update `PagedFootnotesBand` to stay reactive on ref renames and render page-bottom notes in citation order.
