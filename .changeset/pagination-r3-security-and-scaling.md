---
'platejs': patch
---

- Sanitize page `orientation` in print HTML/CSS compilation, guard Typst preset lookups with `Object.hasOwn`, and honor `continuous` section breaks and `[data-editor-page-section]` page-number resets in print CSS
- Fix `linkHeaderToPrevious` / `linkFooterToPrevious` inheritance and unlinked suppression across `projectPageSections`, `resolvePageHeaderFooterRoots`, and DOCX export, export all 11 paper presets and header/footer margins to OOXML twips, and preserve leading, mid-paragraph, and trailing `<w:br w:type="page"/>` breaks on DOCX import
- Default `pageFlowWidowControl` to `true`, preserve `originTextOffset` and `b.flow` hints in `resolveFlowSource`, default omitted commit `step.root` to `'main'`, compare full page/section/column fields in pagination snapshot equality, and keep `paginationSetPage` undoable and `readOnly`-safe
- Fix pinned-header oversized `cantSplit` table row overflow, continuation-page table footnote leakage, `Δp != 0` checkpoint `cellSplits` and `sectionPageIndex` shifts, `keepWithNext` before explicit breaks, and multi-column footnote definition suppression; switch footnote checkpoints to O(1) prefix counts, add scalar `syntheticLineHeight` uniform line grids, unbiased height calibration, bounded `stopAfterBlockIndex`, lazy O(1) introspector, and zero-copy dense `BlockPlacer`
