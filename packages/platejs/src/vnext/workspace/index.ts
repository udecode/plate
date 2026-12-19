import { AuthoredPlugin } from '../authored';
import { type Descendant, definePlugin, type DocumentValue } from '../core';
import { WorkspaceStore } from './store';

export * from './client';
export {
  type CloudSafeDenialReason,
  type CloudSafeEvaluation,
  type CloudSafePolicy,
  DEFAULT_CLOUD_SAFE_POLICY,
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  parseStrictFrontmatter,
  type StrictFrontmatterResult,
} from './frontmatter-cloud-safe';
export {
  createPlateDocProjection,
  type DocProjectionReadContext,
  type DocProjectionSpec,
  extractPlateDocProjection,
  runDocProjection,
} from './projection';
export {
  type WorkspaceBlobRecord,
  type WorkspaceDocumentEntry,
  type WorkspaceDocumentMeta,
  type WorkspaceQueryHit,
  WorkspaceStore,
} from './store';
export {
  type DocId,
  type DocSummary,
  evaluateShapeFilter,
  isValidDocId,
  parseDocId,
  readSummaryField,
  type ShapeCursor,
  type ShapeFilter,
  type ShapeSpec,
  type WorkspaceDocSnapshotMessage,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
  type WorkspaceShapeOp,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
} from './types';

export interface WorkspacePluginOptions {
  readonly store?: WorkspaceStore;
}

const DEFAULT_WORKSPACE_OPTIONS: WorkspacePluginOptions = {};

export const WorkspacePlugin = definePlugin({
  api: ({ options }) => {
    const store = options.store ?? new WorkspaceStore();
    return {
      close: (id: string) => store.closeDocument(id),
      getStore: () => store,
      list: () => store.listDocuments(),
      open: (
        id: string,
        initial: DocumentValue | readonly Descendant[],
        title?: string
      ) => store.openDocument(id, initial, title),
      search: (query: string) => store.query(query),
    };
  },
  dependencies: [AuthoredPlugin],
  key: 'workspace',
  options: DEFAULT_WORKSPACE_OPTIONS,
});
