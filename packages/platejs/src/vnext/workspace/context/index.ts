export { WorkspaceStore } from '../store';
export type { DocId, DocSummary } from '../types';
export function createWorkspaceContext(
  store?: import('../store').WorkspaceStore
) {
  return { store: store ?? null };
}
