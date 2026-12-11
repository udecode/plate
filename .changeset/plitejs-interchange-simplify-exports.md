---
'plitejs': patch
---

- Remove internal-only `plitejs/interchange` exports (`INTERCHANGE_AUTHORED_KEY`, `INTERCHANGE_AUTHORED_RECORD_SETS`, `INTERCHANGE_MATHML_ELEMENTS`, `INTERCHANGE_UNSAFE_TAGS`, `DEFAULT_INTERCHANGE_LIMITS`, `filterAndValidateAuthoredRecords`, `nodesHaveAuthoredMarks`, `stripAuthoredMarksFromNodes`, `validateAuthoredMembers`, `resolveInterchangeLimits`, `trimInterchangeWhitespace`, `decodeCssEscapes`, `findClosingCssQuote`, `serializeInlineCssDeclarations`, and `ResolvedInterchangeLimits`).
- Fix `plitejs/interchange` `maxDepth` off-by-one on leaf elements, HTML comment breakout edge cases, `hr` `id` downcast, text-only dropped-bag diagnostics, named-root authored stripping, and text-mark class merging.
