---
'platejs': patch
---

- Fix `renderStaticHtml` and `createBranch` failing with `SyncPlugin needs a room` when `SyncReactPlugin` or another sync-dependent plugin is installed.
- Fix `dndMenuBlocks` returning an empty list when the caret is inside a nested container block (such as a callout or blockquote).
