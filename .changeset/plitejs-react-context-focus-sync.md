---
'plitejs': patch
---

- Eliminate full `<EditorRoot>` re-renders on focus/blur and collapse its internal React context stack to five providers
- Unify focus-request retry cancellation under one owner so `blur()`, peer focus claims, and unmount teardown cancel pending retries cleanly
