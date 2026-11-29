---
'platejs': patch
---

- Place the caret after the inserted inline equation when completing `$...$` via `MathRules.markdown({ variant: '$' })` so typing continues in the surrounding paragraph
- Contribute `inputRuleVeto` from `BaseEquationPlugin` and `BaseInlineEquationPlugin` so input rules do not fire inside equation voids
