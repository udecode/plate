---
'platejs': patch
---

Harden `platejs/ai` and `platejs/ai/react` agent tools, pagination, and lifecycle

- Remove `createAIDraftSession` and its draft-session types from `platejs/ai` and re-export `AIPlugin`'s draft types (`AIDraftActionResult`, `AIDraftCommentMatch`, `AIDraftMode`, `AIDraftSnapshot`, `AIDraftTableCellRecord`, `AIPluginStatus`) from `platejs/ai/react`.
- Return `nextCursor: string | null` from `editor_list_suggestions` and `editor_list_comments`, return the created message ID as `commentId` in `editor_comment`, and map `block-locked` / `node-write-veto` update refusals to `'locked'` in `editor_suggest_edit` and `editor_set_ink_digitized`.
- Reject invalid or mismatched `editorId` inputs on unnamed agents before calling `allow` in `registerEditorTools` and `createEditorAgent`.
- Revive `useEditorAgent` in layout effect on React StrictMode remounts and apply runtime `debounceDelay` changes in `CopilotPlugin`.
