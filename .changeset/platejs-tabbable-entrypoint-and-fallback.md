---
'platejs': patch
---

- Run `TabbablePlugin` as an exact-view fallback after plugin shortcuts, open comboboxes, nested editors, and void controls, with Shadow DOM and iframe support.
- Rename `TabbableEntry.slateNode` to `node` and simplify `insertTabbableEntries` to return `{ domNode, path }` stops.
