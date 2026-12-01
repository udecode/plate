---
'platejs': patch
---

- Fix DOCX export comment anchoring on void blocks (`horizontalRule`, `equation`, captionless `image`, and `toc`), mark preservation on markable `{ dropped, text }` inline voids, `CommentReference` style emission, and JPEG dimension parsing with standalone markers
- Fix DOCX import security and loss-policy gaps: enforce XML/relationship limits and lossy inventory on uppercase `.XML`/`.RELS` part names, block smuggled non-decoded media elements and spoofed hyperlink URLs in `customXml` review parts, report dangling endnote references, reject duplicate review parts, preserve end-of-paragraph to void-block comment anchors, split review-part fallback diagnostics from native revisions, and normalize pre-aborted signals without `.reason`
- Fix Word paste hidden-text detection (`mso-hide: all` and stylesheet `display: none` on elements with resource-bearing inline CSS without inverting `!important` cascade order), container-block HTML wrapping, newline-delimited RTF image hex parsing, and redundant DOM parsing
