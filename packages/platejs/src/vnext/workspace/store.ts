import {
  cloneValue,
  createDocumentSession,
  type Descendant,
  type DocumentSession,
  type DocumentValue,
  getPlainText,
} from '../core';

export interface WorkspaceDocumentMeta {
  readonly id: string;
  readonly tags?: readonly string[];
  readonly title: string;
  readonly updatedAt: number;
}

export interface WorkspaceDocumentEntry {
  readonly meta: WorkspaceDocumentMeta;
  readonly session: DocumentSession;
}

export interface WorkspaceQueryHit {
  readonly docId: string;
  readonly excerpt: string;
  readonly title: string;
}

export interface WorkspaceBlobRecord {
  readonly contentType: string;
  readonly data: Uint8Array;
  readonly id: string;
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
    if (existing) return existing;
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

  getDocument(id: string): WorkspaceDocumentEntry | undefined {
    return this.docs.get(id);
  }

  listDocuments(): WorkspaceDocumentMeta[] {
    return [...this.docs.values()].map((e) => e.meta);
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
    if (!this.docs.has(id)) return false;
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
    this.blobs.set(record.id, record);
  }

  getBlob(id: string): WorkspaceBlobRecord | undefined {
    return this.blobs.get(id);
  }
}
