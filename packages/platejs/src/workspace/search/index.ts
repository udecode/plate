import type { Workspace } from '../client';
import { createMultiBuffer, type MultiBuffer } from '../multibuffer';
import type { DocId } from '../types';

export * from '../../search';

/** Search match entry containing document ID, title, and matching snippet. */
export interface WorkspaceSearchHit {
  readonly docId: DocId;
  readonly snippet: string;
  readonly title: string;
}

/** Searches workspace document summaries by case-insensitive substring against title and body. */
export function searchWorkspace<TEditor = unknown>(
  workspace: Workspace<TEditor>,
  query: string
): readonly WorkspaceSearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hits: WorkspaceSearchHit[] = [];
  for (const summary of workspace.list()) {
    const title = summary.title ?? '';
    const body = summary.bodyText ?? '';
    if (
      title.toLowerCase().includes(needle) ||
      body.toLowerCase().includes(needle)
    ) {
      hits.push({
        docId: summary.id,
        snippet: body.slice(0, 160) || title,
        title,
      });
    }
  }
  return hits;
}

/** Opens a multi-buffer aggregating all workspace documents matching a search query. */
export function createWorkspaceSearchMultiBuffer<TEditor = unknown>(
  workspace: Workspace<TEditor>,
  query: string
): MultiBuffer<TEditor> {
  const hits = searchWorkspace(workspace, query);
  return createMultiBuffer<TEditor, TEditor>(workspace, {
    excerpts: hits.map((hit) => ({ doc: hit.docId })),
  });
}
