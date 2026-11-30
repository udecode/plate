---
'platejs': patch
---

- Add pure `readFields(document, options?)` to `platejs/field` for inspecting template and document fields without creating an editor.
- Return structured refusals instead of throwing when untrusted JSON inputs are passed to `applyFieldValues`, `startFieldValues`, `fieldSubmission`, `readFieldAnswers`, or `readFields`.
- Export `FieldAccess` from `platejs/field/react` and return `locked` and `waitsForReview` from `useFieldRead(fieldId)`.
- Refuse mirrored field fills atomically when any same-name sibling or its enclosing block holds a pending authored deletion.
- Fall back to option `value` in plain-text field formatting when an option `label` is blank or whitespace.
