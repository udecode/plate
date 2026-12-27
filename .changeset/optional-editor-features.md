---
'platejs': patch
---

- Import `externalText` from `platejs/react/external-text` and pass `features={[externalText()]}` only to views that embed a text editor.
- Pass `renderMathML: katex.renderToString` to `exportDocx` for native Word equations. Without a converter, Word equations contain the original TeX.
- Add `AuthoredPlugin` alongside `WorkspacePlugin` for branch review.
- Keep the drag and HTML plugins out of standalone uploads, the table plugin out of drag handles, and the React server renderer out of board exports.
