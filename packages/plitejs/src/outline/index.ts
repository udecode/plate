export {
  createFoldController,
  type FoldAnchor,
  type FoldController,
  type FoldControllerOptions,
  type FoldRegionInfo,
  type FoldSnapshot,
  type FoldTarget,
} from './fold-controller';
export { createFoldDecorationSource } from './fold-decoration-source';
export {
  buildFoldingRegions,
  type FoldInterval,
  type FoldingRegions,
  type FoldRangeInput,
  MAX_FOLD_INDEX,
} from './folding-regions';
export {
  createHoistController,
  createOutlineHoistLens,
  type HoistController,
  type HoistControllerOptions,
  type HoistInvalidationReason,
  type HoistState,
  type OutlineBreadcrumb,
  type OutlineHoistLensOptions,
} from './hoist';
export {
  computeFoldingRegions,
  createBlockFoldProvider,
  createGroupFoldProvider,
  createHeadingFoldProvider,
  createIndentFoldProvider,
  type FoldProvider,
  type FoldProviderContext,
} from './providers';
