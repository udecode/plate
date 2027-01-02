---
'platejs': patch
---

Fix AI suggestion overlay caching to record live proposal revisions instead of assuming revision `1`, avoiding redundant full-document replays on subsequent reads.
