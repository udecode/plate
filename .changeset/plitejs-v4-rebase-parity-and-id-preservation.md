---
'plitejs': patch
---

- Fix v4 replay container validation to check the post-rebase document instead of the pre-rebase base, and reject `set_props` steps that mutate reserved element `id` properties during v4 step validation
- Enforce consistent created element ID collision checks across scoped and `computeAfter: false` v4 rebases, and replace ID-changed elements with balanced element replacements under `preserveElementIds`
