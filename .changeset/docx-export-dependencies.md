---
"@platejs/docx-io": patch
---

- Update `xmlbuilder2` to `^4.1.0` so DOCX export no longer pins `js-yaml` 3.x (`3.14.1`), and reject non-XML input in `parseOmml` so `data-equation-omml` cannot reach `xmlbuilder2`'s YAML parser. Refresh existing lockfiles so `js-yaml` resolves to `4.3.2` or later. Node.js users need version 20 or later.
