---
'plitejs': patch
---

Simplify `plitejs/search` controller and replacement APIs:

- Remove redundant `SearchController.replaceInTx`, `replaceAllInTx`, and `selectInTx`; call `controller.replace`, `controller.replaceAll`, and `controller.select` directly (they reuse the active editor transaction automatically)
- Fix `expandSearchReplacement` expanding missing named capture groups such as `$<toString>` to inherited `Object.prototype` properties instead of `''`
