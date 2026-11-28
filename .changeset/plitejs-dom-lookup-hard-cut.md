---
'plitejs': patch
---

- Unify `editor.api.dom` on one nullable lookup contract by removing `assertDOMNode`, `assertDOMPoint`, `assertDOMRange`, `assertDocumentOrShadowRoot`, `assertEventRange`, `assertNode`, `assertPath`, `assertPoint`, `assertRange`, `findKey`, `hasRange`, `isReadOnly`, and `resolvePath`, and replacing `getWindow()` with `resolveWindow(): Window | null`.
- Remove `DOMResolutionError`, `Key`, `DOMCoverage`, `DOMCoverageSession`, `DOMCoverageBoundaryEdge`, `DOMCoveragePointResult`, `DOMCoverageMaterializeHandler`, `DOMCoverageMaterializeResult`, `isTrackedMutation`, and `getEditorDOMRoot` from `plitejs/dom`.
- Isolate `editor.api.dom.resolveNode`, `resolvePoint`, and `resolveRange` per owning view and enforce painted-text freshness on `editor.api.dom.resolveRangeRect`.

**Migration:** Replace `editor.api.dom.assert*` with nullable `editor.api.dom.resolve*`, replace `editor.api.dom.getWindow()` with `editor.api.dom.resolveWindow()`, replace `editor.api.dom.findKey(node)` with `editor.key(node)`, replace `editor.api.dom.resolvePath(node)` with `editor.read.nodes.path(node)`, replace `editor.api.dom.isReadOnly()` with `editor.api.react.isReadOnly()` (or `editor.read.view.isReadOnly()` for document view policy without the `<EditorContent readOnly />` prop), and replace detached `DOMCoverage.create` calls with `slots.contentBoundary` or `slots.externalText` passed to element renderers (`RenderElementProps.slots`).
