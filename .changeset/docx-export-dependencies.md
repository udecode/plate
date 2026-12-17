---
"@platejs/docx-io": patch
---

- Update `xmlbuilder2` to 4.1 so DOCX export no longer pulls `js-yaml` 3.x, which has known prototype pollution and denial-of-service advisories. Node.js users need version 20 or later.
