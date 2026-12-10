export {
  type DocumentBlockBatch,
  type DocumentBlockQuery,
  type DocumentBlockRange,
  type DocumentSkeleton,
  type DocumentSkeletonBlock,
  type ExtractDocumentSkeletonOptions,
  extractDocumentSkeleton,
  type HydratedDocumentBlock,
} from '../../sync/wire/skeleton';
export { openDocumentSkeleton } from './open-skeleton';
export type {
  DocumentBlockSource,
  DocumentSkeletonView,
  DocumentSkeletonViewport,
  DocumentSkeletonViewSnapshot,
  OpenDocumentSkeletonOptions,
} from './skeleton-types';
