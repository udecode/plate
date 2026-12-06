---
'platejs': patch
---

- Add `FormattingPlugin.update.capitalize` (`lowercase`, `uppercase`, `title`) preserving inline marks across split text leaves and multi-block selections in one undo step
- Add `BaseBookmarkPlugin` and `BookmarkPlugin` with Word `CT_Bookmark` slug validation, set/rename/remove/jump commands, and HTML/DOCX round-trip preservation
