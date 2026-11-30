---
'@platejs/test': patch
---

Remove `@platejs/test/proof`, `@platejs/test/browser`, `openExampleWithOptions`, `defineBrowserFeatureContract`, and `createBrowserFeatureContractRegistry`, and export `PlaceholderShape` from `@platejs/test/playwright`.

**Migration:** Call `openExample(page, name, options)` from `@platejs/test/playwright` instead of `openExampleWithOptions`, and import test utilities from `@platejs/test`, `@platejs/test/react`, or `@platejs/test/playwright`.
