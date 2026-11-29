---
'platejs': patch
---

- Prefix all Plate-serialized HTML data attributes with `data-editor-html-` and report any unclaimed `data-editor-html-*` attribute during HTML parsing.
- Overload `HtmlDecodeContext.preserve` to accept a descendant `Element` target (`preserve(element, ...attributes)`), scoping attribute claims to each claimed element instead of inheriting across descendants.
- Add `unwrap` to `HtmlElementPropertyCreateRule` so `createsElement` rules control which sibling properties survive unwrapping a non-text leading block.
- Add HTML serialization and parsing rules for `BaseCalloutPlugin`, `BaseDatePlugin`, `BaseFilePlugin`, and `BaseTocPlugin`.
- Re-export `serializeHtml`, `HtmlSerializeOptions`, and `HtmlSerializeResult` from `platejs/html/server`.
