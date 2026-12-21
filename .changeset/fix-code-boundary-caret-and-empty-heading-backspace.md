---
'platejs': patch
---

- Fix typing after inline code (`Mod+E`) before trailing text so the caret stays inside editable text instead of landing in a non-editable boundary spacer.
- Fix Backspace at the start of a paragraph below an empty heading to remove the empty heading instead of merging the paragraph into it.
