---
'platejs': patch
---

Harden DOCX `customXml` review-record verification against forged or orphaned `authored-*` records and causal clock jumps (also refusing `retainSource` when a review part fails verification), bound `<style>` inlining matched declarations and merged style bytes in HTML parsing, clamp `mso-tab-count` to `[0, 32]` and strip CSS comments in Word table style cleanup, and detect Excel `Generator` meta tags in `WordPastePlugin`.
