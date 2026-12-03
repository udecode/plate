---
'platejs': patch
---

- Admit real Microsoft Word for Mac `0xa220` zero-padded ZIP growth hints, Central-Directory-verified bit-3 data descriptors, canonical Transitional and Strict passive OOXML namespaces, allowlisted Word fields, and XML-only charts and SmartArt under `importDocx(..., { retainSource: true })` while keeping `word/embeddings/*` and active payloads refused.
- Preserve untouched Word body units, custom paragraph styles and legal numbering on in-place edited clauses, `styles.xml`, `theme1.xml`, `numbering.xml`, `settings.xml`, `fontTable.xml`, multi-section headers and footers, and surviving `endnotes.xml` entries when exporting edits with a retained Transitional `DocxSource`, while enforcing non-review disclosure checks on `accepted` and `proposed` exports.
- Add optional symmetric `getAuthor` (sharing `DocxCommentAuthor`) to `exportDocx` and `importDocx` so tracked changes display human author names in Word and verify back to canonical user IDs on re-import without trusting `word/people.xml`.
- Round-trip multiple Word table row revisions (`w:trPr/w:ins`, `w:trPr/w:del`), contiguous whole-column revisions (`w:cellIns`, `w:cellDel`, `w:tblGridChange`), non-crossing row revisions in merged tables, cell vertical alignment (`w:vAlign`), and table, row, and cell property revisions (`w:tblPrChange`, `w:trPrChange`, `w:tcPrChange`, and standalone `w:tblGridChange`) across `exportDocx` and `importDocx`.
