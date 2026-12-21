---
'@platejs/math': minor
---

- Update `katex` from `0.16.22` to `0.18.4` to fix GHSA-238p-pmpm-9mq7 while preserving Node 18/20 compatibility (`commander@^8.3.0`) and existing `KatexOptions` types.
- Remove the `@types/katex` dev dependency now that KaTeX ships bundled types.

**Migration:** KaTeX `0.18.0` prefixed 20 internal CSS classes (`base`, `strut`, `sizing`, `newline`, `tag`, `hline`, `rule`, `stretchy`, `accent`, `overline`, `underline`, `root`, and others). Update previously copied `export-toolbar-button` or `slate-to-html` HTML export stylesheets to `katex@0.18.4`, update custom selectors or HTML sanitizer allowlists targeting KaTeX internal classes, and re-export stored HTML generated under KaTeX `0.16.x`.
