---
'@platejs/markdown': patch
---

Keep boolean attribute words and `class` / `for` attribute renames out of quoted attribute values and JSX expression attributes in `htmlToJsx`, so MDX elements such as `<note label="talks with multiple people" />` deserialize instead of falling back to raw HTML.
