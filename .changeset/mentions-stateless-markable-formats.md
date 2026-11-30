---
'platejs': patch
---

Make `BaseMentionPlugin` stateless and preserve marks on markable-inline voids across HTML, Markdown, and DOCX

- Remove unused `TMentionItemBase` and `MentionPluginState` (`initialState.insertSpaceAfterMention`); pass `{ trailingSpace: true }` in `MentionInsertOptions` on `insert()` instead
- Reject blank `label` values in `BaseMentionPlugin` schema (`validationVersion: 1`, updating compiled schema fingerprints) and omit blank labels on insert and decode
- Preserve marks on `markable-inline` void elements across HTML serialization, Markdown mention links, and DOCX export (reporting unmapped schema marks under `lossPolicy: 'reject'`)
