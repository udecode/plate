---
'platejs': patch
---

- Fix retained-source `exportDocx` dropping tracked-change review metadata when merging into alternate-prefix `fontTable.xml`, `numbering.xml`, or `styles.xml` parts
- Fix retained-source `exportDocx` returning unchanged source bytes when `getAuthor` swaps display names between tracked-change authors
- Fix paragraph spacing and indent tracked-change revisions losing previous values during DOCX export
