---
'platejs': patch
---

Replace the global `decorationFacet` callback contract with block-local `decoration(...)` lanes (`block`, `container`, `ranges`, `nodes`, `folds`, `selections`, `overlays`, `observe`), `RangeLayer`, `DOMPart`, `HighlightPart`, `cutRange`, `textsIn`, `reviewing`, `mounted.drawOver`, and `platejs/dom` annotation helpers (`hitTest`, `annotationsAt`, `observeAnnotationHover`, `listAnnotations`, `nextAnnotation`, `announceAnnotations`, `setReviewAccessibilityMode`, `isReviewAccessibilityMode`) backed by native `CSS.highlights` and a dense canvas underlay.

Paint comments, find matches, lint findings, and diagnostics through native `CSS.highlights` without splitting live DOM text nodes, add `commentsSetHovered` / `commentsHoveredIds` / `commentsSubscribeHovered` / `useHoveredCommentIds`, and harden multi-root, inline-void (`\uFFFC`), stale-fix, write-guard, and per-block async settlement semantics in `platejs/labs/lint` and `FindPlugin`.

Remove `CodeHighlightPlugin` and `CodeHighlightOptions` from `platejs/react`. `CodeHighlightPlugin` from `platejs` now keeps the last 512 highlighted code chunks and colors code with inline elements at the correct offsets.

**Migration:** Change the `CodeHighlightPlugin` import path:

```tsx
import { CodeHighlightPlugin } from 'platejs';
```
