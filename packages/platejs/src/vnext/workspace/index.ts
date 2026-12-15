import { AuthoredPlugin } from '../authored';
import {
  cloneValue,
  type Descendant,
  definePlugin,
  type DocumentValue,
  getPlainText,
  isSafeObjectKey,
} from '../core';
import { WorkspaceStore } from './store';
import type { DocId, DocSummary } from './types';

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
  type WorkspaceShapeOp,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
} from './types';

/** Document summary projector contract used by `WorkspaceSyncServer`. */
export interface DocProjectionSpec {
  readonly project: (doc: DocumentValue, docId: DocId) => Partial<DocSummary>;
}

/** Creates the standard headless Plate document summary projector (title, bodyText, properties). */
export function createPlateDocProjection(): DocProjectionSpec {
  return {
    project: (doc, docId) => {
      const bodyText = Array.isArray(doc.children)
        ? getPlainText(doc.children)
        : '';
      const { meta } = doc;
      let title = '';
      if (meta && typeof meta.title === 'string') {
        ({ title } = meta);
      } else if (Array.isArray(doc.children) && doc.children.length > 0) {
        title = getPlainText([doc.children[0]]).trim().slice(0, 120);
      }
      const properties: Record<string, unknown> = {};
      if (meta && typeof meta === 'object') {
        for (const key of Object.keys(meta)) {
          if (!isSafeObjectKey(key) || !Object.hasOwn(meta, key)) continue;
          properties[key] = cloneValue(meta[key]);
        }
      }
      const tags = Array.isArray(meta?.tags)
        ? meta.tags.filter((v): v is string => typeof v === 'string')
        : undefined;
      const aliases = Array.isArray(meta?.aliases)
        ? meta.aliases.filter((v): v is string => typeof v === 'string')
        : undefined;
      return {
        ...(aliases && aliases.length > 0 ? { aliases } : {}),
        ...(bodyText.length > 0 ? { bodyText } : {}),
        docId,
        id: docId,
        properties,
        ...(tags && tags.length > 0 ? { tags } : {}),
        title,
      };
    },
  };
}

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
