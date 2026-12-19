import { AuthoredPlugin } from '../authored';
import { type Descendant, definePlugin, type DocumentValue } from '../core';
import { createPlateDocProjection } from './projection';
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

/** Default Plate document projection spec extracting titles, links, and tags. */
export const defaultDocProjection = createPlateDocProjection();

/** Structured error code reported by `WorkspaceError` failures. */
export type WorkspaceErrorCode =
  | 'corrupt-storage'
  | 'index-cycle'
  | 'invalid-doc-id'
  | 'not-found'
  | 'permission-denied'
  | 'schema-mismatch'
  | 'transaction-conflict'
  | (string & {});

/** Typed error thrown by workspace storage, indexing, and document operations. */
export class WorkspaceError extends Error {
  override readonly name = 'WorkspaceError';
  readonly code: WorkspaceErrorCode;
  readonly cycle?: readonly string[];
  readonly docId?: string;

  constructor(
    code: WorkspaceErrorCode,
    message: string,
    options?: Readonly<{
      readonly cycle?: readonly string[];
      readonly docId?: string;
    }>
  ) {
    super(message);
    this.code = code;
    if (options?.docId !== undefined) this.docId = options.docId;
    if (options?.cycle !== undefined) {
      this.cycle = Object.freeze([...options.cycle]);
    }
  }
}

/** Context object passed to workspace index extractors for a document. */
export type WorkspaceIndexContext = Readonly<{
  readonly docId: string;
  readonly [key: string]: unknown;
}>;

/** Document cohort operation descriptor applied across a workspace batch. */
export type WorkspaceDocCohortOp = Readonly<{
  readonly docId: string;
  readonly kind: string;
  readonly [key: string]: unknown;
}>;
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

/** Configuration options for `WorkspacePlugin`. */
export interface WorkspacePluginOptions {
  readonly store?: WorkspaceStore;
}

const DEFAULT_WORKSPACE_OPTIONS: WorkspacePluginOptions = {};

/** Plate plugin exposing document management and search over a `WorkspaceStore`. */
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
