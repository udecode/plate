---
'plitejs': patch
---

Add opt-in `cascade: true` to `AuthoredDecision` (`at`, `changes`, and `groups`) on `editor.update.authored.decide` to decide requested changes together with required same-author dependencies atomically in one commit and undo step while failing closed as `blocked` on foreign-author or opposite-verdict dependencies.
