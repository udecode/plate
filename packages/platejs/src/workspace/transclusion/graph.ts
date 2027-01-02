import { type Editor, valueOf } from '../../core';
import type { DocSource } from '../../internal/doc-source';
import { extractPlateDocProjection } from '../projection';
import type { DocId, DocSummary, WorkspaceLinkKind } from '../types';

/** A `DocSource` that can also list its documents, with the ones that have no open editor. */
export interface DocCatalog<
  TEditor extends Editor = Editor,
> extends DocSource<TEditor> {
  list(): readonly DocSummary[];
}

/** A link from one document of a catalog to another. */
export interface DocGraphEdge {
  readonly blockId?: string;
  readonly from: DocId;
  readonly kind: WorkspaceLinkKind;
  readonly to: DocId;
}

/** The links between the documents of a catalog, as they were when it was read. */
export interface DocGraph {
  /** Links to a document. */
  backlinks(id: DocId, kind?: WorkspaceLinkKind): readonly DocGraphEdge[];
  /** Documents whose links of one kind lead back to themselves. */
  cyclic(kind: WorkspaceLinkKind): ReadonlySet<DocId>;
  /** Links from a document. */
  outgoing(id: DocId, kind?: WorkspaceLinkKind): readonly DocGraphEdge[];
  /** Whether links of one kind lead from a document to another. */
  reaches(from: DocId, to: DocId, kind: WorkspaceLinkKind): boolean;
}

/** Reads the links between all documents of a catalog. An open document counts as it is now, without a save. */
export function readDocGraph(source: DocCatalog): DocGraph {
  const summaries = source.list();
  /** Documents by id, title and alias. Null when two documents share a name. */
  const byName = new Map<string, DocId | null>();
  for (const { aliases, id, title } of summaries) {
    for (const name of [id, title, ...aliases]) {
      const key = name.trim().toLowerCase();
      const known = byName.get(key);
      byName.set(key, known === undefined || known === id ? id : null);
    }
  }
  const edges = new Map<DocId, readonly DocGraphEdge[]>();
  for (const { id: from, links } of summaries) {
    const editor = source.editor(from);
    const refs = editor
      ? extractPlateDocProjection(valueOf(editor), from).links
      : links;
    edges.set(
      from,
      (refs ?? []).flatMap((ref) => {
        const to = ref.resolved
          ? ref.targetId
          : byName.get(ref.unresolvedTarget.trim().toLowerCase());
        const { blockId, kind } = ref;
        return to ? [{ ...(blockId ? { blockId } : {}), from, kind, to }] : [];
      })
    );
  }
  const outgoing = (id: DocId, kind?: WorkspaceLinkKind) =>
    (edges.get(id) ?? []).filter((edge) => !kind || edge.kind === kind);
  const reaches = (from: DocId, to: DocId, kind: WorkspaceLinkKind) => {
    const visited = new Set<DocId>();
    const queue = [from];
    for (const id of queue) {
      for (const edge of outgoing(id, kind)) {
        if (edge.to === to) return true;
        if (visited.has(edge.to)) continue;
        visited.add(edge.to);
        queue.push(edge.to);
      }
    }
    return false;
  };
  return {
    backlinks: (id, kind) =>
      [...edges.keys()].flatMap((from) =>
        outgoing(from, kind).filter(({ to }) => to === id)
      ),
    cyclic: (kind) =>
      new Set([...edges.keys()].filter((id) => reaches(id, id, kind))),
    outgoing,
    reaches,
  };
}
