---
'platejs': patch
---

- Fix DOCX review round-trips dropping review bindings for custom-labeled or multi-level `listLevels` lists and fractional paragraph indents, spacing, or tab stops
- Fix strict DOCX import rejecting header text watermarks (`PowerPlusWaterMarkObject`) as unsupported drawings
- Preserve continuous list numbering for id-less reviewed lists across unedited siblings on DOCX import
- Report a `property-dropped` (`tab-stops`) diagnostic when importing Word tab stops without `BaseIndentPlugin`
