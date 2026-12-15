import type { DocumentValue } from '../../core';
import { WorkspaceStore } from '../store';

/**
 * DOM-free & React-free server workspace facade.
 */
export function createServerWorkspace(
  seedDocs?: ReadonlyArray<{
    readonly id: string;
    readonly title?: string;
    readonly value: DocumentValue;
  }>
): WorkspaceStore {
  const store = new WorkspaceStore();
  if (seedDocs) {
    for (const d of seedDocs) {
      store.openDocument(d.id, d.value, d.title ?? d.id);
    }
  }
  return store;
}
