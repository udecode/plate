---
'platejs': patch
---

- Preflight `BaseMediaPlugin.api.insertUrl` with `editor.can` before opening the URL prompt, and update `ParagraphPlugin`'s toggle shortcut to `mod+alt+digit0`.
- Rename `StructuralRuleContext.read` (`StructuralRuleRead`) to `StructuralRuleContext.state` (`StructuralRuleState`) so structural rules keep access to their plugin's own root-scoped `read` methods.
- Limit void `on.keyDown` cancellation to `event.preventDefault()`, ignore pre-cancelled events, preserve `return false` across `onKeyDown` props, and keep `event.stopPropagation()` stopping later handlers on non-keydown events such as `onPaste`.
- Scope `BaseLockPlugin` authorization nonces to the active update so refused lock or unlock updates do not leak nonces, and notify `editor.can` subscribers when `BaseFieldPlugin` changes `fillRole`.
