import {
  cloneValue,
  createDocumentSession,
  type Descendant,
  type DocumentSession,
  type DocumentValue,
  getPlainText,
} from '../core';

/** Metadata tracked for an open document inside `WorkspaceStore`. */
export interface WorkspaceDocumentMeta {
  readonly id: string;
  readonly tags?: readonly string[];
  readonly title: string;
  readonly updatedAt: number;
}

/** Entry pairing document metadata with its live `DocumentSession` in `WorkspaceStore`. */
export interface WorkspaceDocumentEntry {
  readonly meta: WorkspaceDocumentMeta;
  readonly session: DocumentSession;
}

/** Query match result returned by `WorkspaceStore.query`. */
export interface WorkspaceQueryHit {
  readonly docId: string;
  readonly excerpt: string;
  readonly title: string;
}

/** Binary blob record stored by ID and content type inside `WorkspaceStore`. */
export interface WorkspaceBlobRecord {
  readonly contentType: string;
  readonly data: Uint8Array;
  readonly id: string;
}

function isSessionDestroyed(session: DocumentSession): boolean {
  return (session as { readonly destroyed?: boolean }).destroyed === true;
}

/**
 * Single unified workspace owner (deduped across client & server).
 */
export class WorkspaceStore {
  private activeDocId: string | null = null;
  private readonly blobs = new Map<string, WorkspaceBlobRecord>();
  private readonly docs = new Map<string, WorkspaceDocumentEntry>();
  private readonly syncedBlocks = new Map<string, readonly Descendant[]>();
  private readonly tabs: string[] = [];

  openDocument(
    id: string,
    initial: DocumentValue | readonly Descendant[],
    title = id
  ): WorkspaceDocumentEntry {
    const existing = this.docs.get(id);
    if (existing && !isSessionDestroyed(existing.session)) return existing;
    const session = createDocumentSession(initial, { id });
    const entry: WorkspaceDocumentEntry = {
      meta: { id, title, updatedAt: Date.now() },
      session,
    };
    this.docs.set(id, entry);
    if (!this.tabs.includes(id)) this.tabs.push(id);
    this.activeDocId ??= id;
    return entry;
  }

  putDocument(
    id: string,
    value: DocumentValue | readonly Descendant[],
    title?: string
  ): WorkspaceDocumentEntry {
    const existing = this.docs.get(id);
    const resolvedTitle = title ?? existing?.meta.title ?? id;
    if (existing && !isSessionDestroyed(existing.session)) {
      existing.session.destroy();
    }
    const session = createDocumentSession(cloneValue(value), { id });
    const entry: WorkspaceDocumentEntry = {
      meta: {
        ...(existing?.meta.tags ? { tags: existing.meta.tags } : {}),
        id,
        title: resolvedTitle,
        updatedAt: Date.now(),
      },
      session,
    };
    this.docs.set(id, entry);
    if (!this.tabs.includes(id)) this.tabs.push(id);
    this.activeDocId ??= id;
    return entry;
  }

  getDocument(id: string): WorkspaceDocumentEntry | undefined {
    const entry = this.docs.get(id);
    if (!entry || isSessionDestroyed(entry.session)) return undefined;
    return entry;
  }

  listDocuments(): WorkspaceDocumentMeta[] {
    return [...this.docs.values()]
      .filter((e) => !isSessionDestroyed(e.session))
      .map((e) => e.meta);
  }

  closeDocument(id: string): boolean {
    const entry = this.docs.get(id);
    if (!entry) return false;
    entry.session.destroy();
    this.docs.delete(id);
    const idx = this.tabs.indexOf(id);
    if (idx !== -1) this.tabs.splice(idx, 1);
    if (this.activeDocId === id) {
      this.activeDocId = this.tabs[0] ?? null;
    }
    return true;
  }

  getActiveDocumentId(): string | null {
    return this.activeDocId;
  }

  setActiveDocument(id: string): boolean {
    const entry = this.docs.get(id);
    if (!entry || isSessionDestroyed(entry.session)) return false;
    this.activeDocId = id;
    return true;
  }

  getTabs(): readonly string[] {
    return this.tabs.slice();
  }

  defineSyncedBlock(blockId: string, nodes: readonly Descendant[]): void {
    this.syncedBlocks.set(blockId, cloneValue(nodes));
  }

  resolveTransclusion(blockId: string): readonly Descendant[] | undefined {
    const nodes = this.syncedBlocks.get(blockId);
    return nodes ? cloneValue(nodes) : undefined;
  }

  query(text: string): WorkspaceQueryHit[] {
    const q = text.trim().toLowerCase();
    if (!q) return [];
    const hits: WorkspaceQueryHit[] = [];
    for (const [docId, entry] of this.docs) {
      if (isSessionDestroyed(entry.session)) continue;
      const plain = getPlainText(entry.session.value().children);
      const pos = plain.toLowerCase().indexOf(q);
      if (pos !== -1) {
        hits.push({
          docId,
          excerpt: plain.slice(Math.max(0, pos - 24), pos + q.length + 24),
          title: entry.meta.title,
        });
      }
    }
    return hits;
  }

  putBlob(record: WorkspaceBlobRecord): void {
    this.blobs.set(record.id, {
      contentType: record.contentType,
      data: new Uint8Array(record.data),
      id: record.id,
    });
  }

  getBlob(id: string): WorkspaceBlobRecord | undefined {
    const rec = this.blobs.get(id);
    if (!rec) return undefined;
    return {
      contentType: rec.contentType,
      data: new Uint8Array(rec.data),
      id: rec.id,
    };
  }

  destroy(): void {
    for (const entry of this.docs.values()) {
      entry.session.destroy();
    }
    this.docs.clear();
    this.tabs.length = 0;
    this.blobs.clear();
    this.syncedBlocks.clear();
    this.activeDocId = null;
  }
}
