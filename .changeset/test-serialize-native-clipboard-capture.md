---
'@platejs/test': patch
---

Serialize `copyPayloadThroughNativeEvent` and `cutPayloadThroughNativeEvent` through `withExclusiveClipboardAccess` so parallel Playwright workers cannot overwrite the OS clipboard during copy/cut/paste tests.
