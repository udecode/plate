---
'platejs': patch
---

- Isolate `platejs/workspace` and `platejs/workspace/react` default-template helpers from document-transforming template-gallery modules so app shells importing `useWorkspaceDefaultTemplate` or `isWorkspaceDefaultTemplate` do not pull core editor modules into initial route bundles.
