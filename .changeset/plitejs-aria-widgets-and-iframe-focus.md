---
'plitejs': patch
---

- Classify WAI-ARIA widgets inside `contenteditable="false"` chrome (including SVG role widgets) as interactive controls so outer editor focus and keyboard handlers yield to them.
- Resolve live-region speaker focus per focused browsing context across iframes.
- Gate `aria-multiline` and `aria-readonly` on `EditorContent` by WAI-ARIA 1.2 role compatibility when a caller overrides `role`.
- Resolve void nodes across open Shadow DOM boundaries in `DOMEditor.resolveNode`.
