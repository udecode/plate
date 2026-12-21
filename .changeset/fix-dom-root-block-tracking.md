---
'platejs': patch
---

Skip untracked non-editor siblings when resolving root block elements during in-place DOM updates so prepending external elements inside `Editable` does not shift block indices or drop inline annotations.
