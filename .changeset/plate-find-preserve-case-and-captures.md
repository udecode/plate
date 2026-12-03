---
'platejs': patch
---

Add `FindReplaceOptions` (`preserveCase` and opt-in `expandCaptures`) to `BaseFindPlugin`'s `update.replace` and `update.replaceAll`, resolving regex captures against each match's pre-mutation text run and skipping identical multi-leaf replacements without mutating marks or history
