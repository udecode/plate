---
'platejs': patch
---

- Add `useTocHeadings`, `useTocActiveHeading`, and `navigateToTocHeading` to `platejs/toc/react` for shared outline heading subscriptions, scroll-spy with click-pinning, and reveal-aware heading navigation.
- Fix `useTocHeadingPage` and `TocPlugin` fold placeholder updates when extending `BaseTocPlugin` via `toReactPlugin` or updating `renderFoldPlaceholder` via `store.set`.
- Remove internal-only `tocPageFlowIndex`, `TocPageFlowBlockHint`, `TocPageFlowSnapshot`, and `BaseTocPlugin.read.blockKey` exports from `platejs/toc`.
