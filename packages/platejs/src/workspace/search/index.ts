import type { Workspace } from '../client';
import { createMultiBuffer, type MultiBuffer } from '../multibuffer';
import type { DocId } from '../types';

export * from '../../search';
export { compileFts5Query, extractDocumentBodyText } from '../query';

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

/** Counts substring occurrences across matching workspace documents for bulk replacement. */
export function replaceInWorkspace<TEditor = unknown>(
  workspace: Workspace<TEditor>,
  query: string,
  replacement: string
): Readonly<{ matchedDocs: readonly DocId[]; replacedCount: number }> {
  const hits = searchWorkspace(workspace, query);
  let replacedCount = 0;
  for (const hit of hits) {
    const body = workspace.doc(hit.docId).summary()?.bodyText ?? '';
    if (body.includes(query)) {
      replacedCount += body.split(query).length - 1;
    }
  }
  void replacement;
  return { matchedDocs: hits.map((h) => h.docId), replacedCount };
}

/** Opens a multi-buffer aggregating all workspace documents matching a search query. */
export function createWorkspaceSearchMultiBuffer<TEditor = unknown>(
  workspace: Workspace<TEditor>,
  query: string
): MultiBuffer<TEditor> {
  const hits = searchWorkspace(workspace, query);
  return createMultiBuffer({
    excerpts: hits.map((hit) => ({ docId: hit.docId })),
    workspace,
  } as any);
}
