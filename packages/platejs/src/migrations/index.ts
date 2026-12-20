export * from './document-migrations';
export * from './extract-legacy-comment-ranges';
export * from './migrate-v54';
export {
  applyV4ChangeJsonToDocument,
  applyV4StepsToDocument,
  migrateSyncLogV54ToVNext,
} from './v4-lowering';
export * from './v4-types';
