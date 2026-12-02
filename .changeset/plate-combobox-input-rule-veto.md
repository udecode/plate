---
'platejs': patch
---

- Skip elements and marks declaring `inputRuleVeto` (such as code blocks and inline code) in `useCombobox` across trigger opening, active query refreshes, straddling marks, and completion.
- Fix `useCombobox` trigger offset resolution at formatted leaf boundaries and multi-trigger typed chunks.
- Skip idle DOM reads in `useCombobox` ARIA sync when no popup is active.
