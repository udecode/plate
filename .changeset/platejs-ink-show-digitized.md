---
'platejs': patch
---

- Replace `InkViewState.showDigitized` and `InkPlugin.api.setShowDigitized` with `digitizedMode: 'dim' | 'hide' | 'show'` (default `'hide'`) and `setDigitizedMode(mode)`, painting digitized marks at 30% opacity in `'dim'` and full opacity in `'show'` with `data-ink-digitized="true"` while keeping the eraser, Backspace, and Delete off them.
- Add `InkViewState.fingerDraws` and `InkPlugin.api.setFingerDraws(fingerDraws)` with non-passive `touchstart`/`touchmove` stylus palm rejection and pen-over-touch preemption.
- Upgrade `InkContent` with an SVG `<circle data-ink-eraser-ring>` hover/drag indicator, atomic `pointerup` eraser commits filtered by `read.canRemoveMark`, fallback-only `+22px` underline matching, `[data-ink-passthrough]` review-control click-through in draw mode, and Round 2 authored-suggestion styling plus `priorMarkIds` fading in `api.images`.
