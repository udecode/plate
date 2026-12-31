---
'platejs': patch
---

- Pass `virtual()` from `platejs/dom` to the `virtual` prop of `PlateView` and `mountEditor`, so apps without it no longer bundle the virtualizer

  **Migration:** Wrap the policy:

  ```tsx
  import { virtual } from 'platejs/dom';

  <PlateView virtual={virtual({ estimate: 32, overscan: 4 })} />;
  ```

- Add `nativeFind`, `deepLinks`, `dragScroll`, `itemPositions`, `gridPositions`, `headingOutline`, and `announceViewportJump` to `platejs/dom` for blocks that a virtual view keeps off the page
- Add `multiCursor` to `platejs/dom` for `Alt` + click carets with an edit, a copy, and a paste at each one
- Keep the scroll position of a virtual view when it prints
