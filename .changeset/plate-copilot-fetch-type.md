---
'platejs': patch
---

Fix `CopilotCompleteOptions['fetch']` to accept standard `(input, init) => Promise<Response>` functions without requiring Bun's `fetch.preconnect`
