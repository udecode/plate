export { WorkspaceStore } from '../store';
export type { DocId, DocSummary } from '../types';
/** Creates a lightweight workspace context wrapper holding an optional `WorkspaceStore`. */
export function createWorkspaceContext(
  store?: import('../store').WorkspaceStore
) {
  return { store: store ?? null };
}
