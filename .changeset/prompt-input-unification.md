---
'platejs': patch
---

- Add `platejs/markdown/live` zero-remark subpath with `commands: false`, void-chip span isolation, bounded inline scanning, and incremental `isLiveMarkdownCodeContext`
- Unify `<mention>` and `<cite>` wire codecs in `platejs/ai/prompt` with explicit `kind` support, XML entity unescaping, and `escapeSlotPlainText` tag-breakout protection
- Fix `reducePromptQueue` idle `promote-next`, `inFlightSteer` overwrite guard, recovery item-cap retention, and `stopReachedRun` pause on `run-ended`, and add optional `maxChars` to `classifyPromptPaste`
- Fix `PromptEditorPlugin` `ReplaceSlice` to preserve inline `promptCite` chips on copy/paste, remove the unused `prompt_chip` schema, and extend `PromptEditorPolicyPort` for `CopilotPlugin`
- Export `getActiveCombobox` from `platejs/react` to inspect active combobox state without DOM queries
