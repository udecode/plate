---
"@platejs/slate": patch
---

- Resolve default path-based `mergeNodes` calls from the direct previous sibling instead of document-wide cursor traversal, fixing infinite normalization loops when the leading block is childless or a block is non-selectable and preventing dropped or misdirected sibling block merges.
