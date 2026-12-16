import { AuthoredPlugin } from '../authored';
import { type Descendant, definePlugin, type DocumentValue } from '../core';
import { WorkspaceStore } from './store';

export * from './client';
export * from './helpers';
export {
  createPlateDocProjection,
  type DocProjectionReadContext,
  type DocProjectionSpec,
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
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
  type WorkspaceShapeOp,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
} from './types';

export type WorkspaceTransclusionPeerCoordinator = {
  readonly close: () => Promise<void> | void;
  readonly peers?: () => ReadonlyArray<{ state: unknown; tabId: string }>;
  readonly publish: (topic: string, payload: unknown) => void;
  readonly setPeerState: (state: unknown) => void;
  readonly subscribe: (
    topic: string,
    listener: (message: { readonly payload: unknown }) => void
  ) => () => void;
  readonly subscribePeers: (
    listener: (peers: ReadonlyArray<{ state: unknown; tabId: string }>) => void
  ) => () => void;
};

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
