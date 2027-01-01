---
'platejs': patch
---

Replace the global `decorationFacet` callback contract with block-local `decoration(...)` lanes (`block`, `container`, `ranges`, `nodes`, `folds`, `selections`, `overlays`, `observe`), `RangeLayer`, `DOMPart`, `HighlightPart`, `cutRange`, `textsIn`, `reviewing`, `mounted.drawOver`, and `platejs/dom` hit-testing helpers (`hitTest`, `annotationsAt`, `observeAnnotationHover`) backed by native `CSS.highlights` and a dense canvas underlay.

Move `LintPlugin`, `lintRun`, and the other lint exports from `platejs/labs/lint` to `platejs/labs/diagnostics`, and remove `platejs/labs/lint`. Findings also paint through the `lint-error`, `lint-warning`, and `lint-info` highlights.

Remove `CodeHighlightPlugin` and `CodeHighlightOptions` from `platejs/react`. `CodeHighlightPlugin` from `platejs` now keeps the last 512 highlighted code chunks and colors code with inline elements at the correct offsets.

Paint comments through the `comment`, `comment-active`, and `comment-2` highlights, and stop searching the document for every thread on each edit.

**Migration:** Change the import paths:

```tsx
import { CodeHighlightPlugin } from 'platejs';
import { LintPlugin } from 'platejs/labs/diagnostics';
```
