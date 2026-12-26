---
'platejs': patch
---

- Enforce `maxErrorRatio` and `root` options in `relocateTextQuoteAnchor` and `relocateTextQuoteAnchorInNodes`, supporting bounded Levenshtein fuzzy recovery when `maxErrorRatio > 0` and strict fail-closed exact matching when `maxErrorRatio: 0`.
- Implement `mapSelectionBookmark` over canonical `mapPoint` and preserve named `root` across `createSelectionBookmark`, `mapSelectionBookmark`, and `resolveSelectionBookmark`.
- Return the final resolved location from `anchor.release()`.
