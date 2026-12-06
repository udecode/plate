---
'plitejs': patch
---

- Fix Android Suggesting-mode word replacements dropping the shared prefix from the recorded deletion and leaving stale DOM text beside the inserted suggestion.
- Add `anchored` query support to `read.groups` and emit anchor-shift block updates in `AuthoredChangesDelta.blocks` so multi-block suggestion cards anchor to their first shown block across editing and preview views.
