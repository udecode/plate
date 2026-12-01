---
'platejs': patch
---

Add optional `actions` (`CalloutAction[]`) schema property and HTML, Markdown, and Word export support to `BaseCalloutPlugin` in `platejs/callout`.

**Migration:** Editors installing `BaseCalloutPlugin` get an updated compiled schema fingerprint; regenerate schema artifacts with `plate generate` if your app pins fingerprints.
