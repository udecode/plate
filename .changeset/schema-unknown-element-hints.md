---
'plitejs': patch
---

Add actionable remediation hints to `EditorSchemaValidationError` when an unknown element uses a renamed v53 type (such as `'p'` instead of `'paragraph'`) or when `'paragraph'` is not registered in the editor schema.
