import { AuthoredPlugin } from '../authored';
import { definePlugin } from '../core';

export {
  type WorkspaceBlobRecord,
  type WorkspaceDocumentEntry,
  type WorkspaceDocumentMeta,
  type WorkspaceQueryHit,
  WorkspaceStore,
} from './store';

export const WorkspacePlugin = definePlugin({
  dependencies: [AuthoredPlugin],
  key: 'workspace',
});
