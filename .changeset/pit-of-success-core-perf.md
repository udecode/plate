---
'platejs': patch
---

- Default `Rule.scope` to `'dirty'` so correction rules skip clean updates; pass `scope: 'document'` on rules that scan the whole document
- Add `firstBlock`, `lastBlock`, `visitBlocks`, and `doc.records(collection)`, freeze plugin options and refuse getters in them, and drop `Session.subscribe(_, since)`
- Paint non-active `FindPlugin` matches via `CSS.highlights` (`::highlight(editor-search)`), keep `data-find-match` / `data-find-active` on the active match and `<mark>` fallbacks, and bound local undo/keystroke memory growth
