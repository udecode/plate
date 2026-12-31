---
'platejs': patch
---

- Add `platejs/markdown/live` zero-remark subpath with `commands: false`, void-chip span isolation, bounded inline scanning, and incremental `isLiveMarkdownCodeContext`
- Unify `<mention>` and `<cite>` wire codecs in `platejs/agent/prompt` with explicit `kind` support, XML entity unescaping, `escapeSlotPlainText` tag-breakout protection, and server-safe `parsePromptTurnMetadata` and `formatPromptTitle`
- Fix `reducePromptQueue` idle `promote-next`, `inFlightSteer` overwrite guard, recovery item-cap retention, `stopReachedRun` pause on `run-ended`, and `update-item` skill/slot preservation, and add optional `maxChars` to `classifyPromptPaste`
- Extend `PromptEditorPlugin` with headless cite/mention/text commands, `splitPromptMessageAtPoint`, slot decorations, and `Tab` slot-jump; fix `ReplaceSlice` cite preservation; remove unused `prompt_chip`; and extend `PromptEditorPolicyPort` for `CopilotPlugin`
- Export `getActiveCombobox` and `openComboboxTrigger` from `platejs/react` to inspect and trigger inline comboboxes without DOM queries or synthetic `beforeinput` events
