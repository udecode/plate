---
'platejs': patch
---

Reconcile scattered multi-span commits without tearing down untouched viewport blocks or live IME compositions in linear and toroidal views, preserve block DOM elements and React widget state across cross-chunk moves, and keep shifted virtualized block splices free of redundant `data-index` attribute rewrites.
