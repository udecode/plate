---
'platejs': patch
---

Validate media and link `url` properties against their role policies in plugin schemas and reject foreign non-image `blob:` and `data:image/` URLs when parsing untrusted clipboard slices.
