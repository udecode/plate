---
'platejs': minor
---

Add Markdown dialect delimiters and literal text escaping for built-in marks

- Add `remarkStringifyOptions.dialect` with `strong` and `emphasis` delimiters, so Slack mrkdwn (`*bold*`, `_italic_`) and other target dialects export without forking the serializer. A delimiter is ASCII punctuation plus an optional `size`, so `{ strong: { marker: '*', size: 2 } }` writes CommonMark `**` without a custom handler.
- Compile each dialect mark to the stringifier's attention algorithm rather than a hand-written handler, so delimiters stay distinguishable and a nested mark keeps both marks. A hand-written `handlers.strong` writes the same bytes as italic and loses one of the marks on readback.
- Add `remarkStringifyOptions.marksEscaping: 'literal'` for dialects with no backslash escape, such as Slack. Text is written as-is and a code span widens its fence to keep its own backticks.
- Reject two built-in marks that write the same delimiter when the editor is created, naming both marks. Previously `handlers.strong` writing `*` with the default italic `*` serialized `bold + italic` to `**x**`, which reads back as bold alone.
- Document dialects in the Markdown plugin guide.

A dialect is export only. It changes the bytes a mark writes, not how a parse reads a mark.
