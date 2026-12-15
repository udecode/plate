---
'@platejs/markdown': patch
---

Keep boolean attribute words and the `class` / `for` attribute renames out of quoted attribute values in `htmlToJsx`, so MDX elements such as `<note label="talks with multiple people" />` deserialize instead of falling back to raw HTML.
