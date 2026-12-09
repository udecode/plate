---
'platejs': patch
---

Mirror `platejs/outline` 1:1 from `plitejs/outline`, re-export `revealTarget` and `revealEditorTarget`, and register `BaseDetailsPlugin` on `revealTarget` so generic `editor.api.dom.reveal` and `revealSearchMatch` unfold collapsed details blocks automatically.
