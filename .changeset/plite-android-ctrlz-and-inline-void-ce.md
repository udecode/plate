---
'plitejs': patch
---

Isolate Android Gboard `Control+Z` IME edits inside the editor runtime so repeated `Control+Z` past an empty undo stack never restores undone text, and default inline-void element attributes to `contentEditable: false` so Android typing after an inline void does not duplicate the first letter.
