---
'platejs': patch
---

Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, `GridContainerDOMProps`, `GridRowDOMProps`, `GridViewportJumpEvent`, `VirtualizedViewportJumpEvent`, and `announceViewportJump` across `platejs/pagination` and `platejs/react/virtualized`, and add O(K) `projectPageSettingsFromSectionBreaks`, `resolveEffectivePageSectionsFromBreaks`, and `collectPageChromePrintStoryRootKeys` helpers to `platejs/page-chrome`
