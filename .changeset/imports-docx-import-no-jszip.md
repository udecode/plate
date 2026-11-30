---
'platejs': patch
---

- Remove the optional `jszip` peer dependency from `platejs/docx/import` so import-only apps load without installing `jszip`
- Validate `lossPolicy` and `limits` objects consistently across HTML, Markdown, and DOCX import and serialization APIs
- Order failed Markdown stream snapshots with errors before warnings, report canonical schema property keys on invalid aliased Markdown attributes, route DOCX footnote definition diagnostics through `lossPolicy` and `property-dropped` aggregation, and fix Word HTML paste `fontStyle`, shaded-cell span wrapping, and RTF hex decoding
