---
"@platejs/math": patch
---

- Update `katex` from `0.16.22` to `0.19.1`, which fixes GHSA-238p-pmpm-9mq7 (prototype pollution could bypass KaTeX trust restrictions). Equations keep their layout. KaTeX now prefixes its internal CSS classes (`base`, `strut`, `sizing` become `katex-base`, `katex-strut`, `katex-sizing`), so update custom selectors or a separately loaded KaTeX stylesheet to `0.19.1`.
- Remove the `@types/katex` dev dependency; KaTeX now ships its own types.
