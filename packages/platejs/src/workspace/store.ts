import {
  createEditor,
  definePlugin,
  type DocumentJSON,
  type DocumentSession,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Plugin,
  schemaContribution,
  sessionOf,
} from '../core';
import { cloneValue, getPlainText } from './value-utils.internal';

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

const destroyedSessions = new WeakSet<DocumentSession>();

const WORKSPACE_DEFAULT_ELEMENTS = [
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'codeLine',
  'callout',
  'columnGroup',
  'column',
  'details',
  'summary',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
  'tr',
  'td',
  'th',
  'footnoteDefinition',
  'synced_block',
  'liveBlock',
  'board',
  'boardNote',
  'boardFrame',
  'link',
  'a',
] as const;

const WORKSPACE_INLINE_VOIDS = new Set([
  'inlineEquation',
  'date',
  'mention',
  'field',
  'footnoteReference',
]);

const WORKSPACE_DEFAULT_VOIDS = [
  'hr',
  'horizontalRule',
  'pageBreak',
  'sectionBreak',
  'img',
  'image',
  'video',
  'audio',
  'file',
  'mediaEmbed',
  'toc',
  'equation',
  'inlineEquation',
  'date',
  'mention',
  'field',
  'footnoteReference',
] as const;

const WORKSPACE_DEFAULT_MARKS = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
  'kbd',
  'highlight',
  'color',
  'backgroundColor',
  'fontFamily',
  'fontSize',
  'script',
] as const;

function buildWorkspacePermissivePlugin(
  initial: DocumentJSON | readonly NodeJSON[]
): Plugin {
  const elements = new Map<string, { inline?: boolean; void?: boolean }>();
  const marks = new Set<string>(WORKSPACE_DEFAULT_MARKS);
  const recordNames = new Set<string>();

  for (const t of WORKSPACE_DEFAULT_ELEMENTS) {
    elements.set(t, t === 'link' || t === 'a' ? { inline: true } : {});
  }
  for (const t of WORKSPACE_DEFAULT_VOIDS) {
    elements.set(t, {
      ...(WORKSPACE_INLINE_VOIDS.has(t) ? { inline: true } : {}),
      void: true,
    });
  }

  const walk = (nodes: readonly NodeJSON[]) => {
    for (const n of nodes) {
      if (isTextNode(n)) {
        for (const k of Object.keys(n)) if (k !== 'text') marks.add(k);
      } else if (isElementNode(n)) {
        const hasChildren = n.children.length > 0;
        const prev = elements.get(n.type);
        if (!prev) elements.set(n.type, hasChildren ? {} : { void: true });
        else if (hasChildren && prev.void) {
          elements.set(n.type, prev.inline ? { inline: true } : {});
        }
        walk(n.children);
      }
    }
  };

  if (!('children' in initial)) {
    walk(initial);
  } else {
    walk(initial.children);
    for (const rootNodes of Object.values(initial.roots ?? {})) walk(rootNodes);
    for (const col of Object.keys(initial.records ?? {})) recordNames.add(col);
  }

  const elementSpecs: Record<
    string,
    { content?: string; group?: string; inline?: boolean; void?: boolean }
  > = {};
  for (const [type, info] of elements) {
    elementSpecs[type] = {
      ...(info.void ? { void: true } : { content: '(block|inline|text)*' }),
      group: info.inline ? 'inline' : 'block',
      ...(info.inline ? { inline: true } : {}),
    };
  }
  const markSpecs = Object.fromEntries(
    [...marks].map((m) => [m, { kind: 'json' as const }])
  );

  return definePlugin({
    build: () => [
      schemaContribution({
        elements: elementSpecs,
        marks: markSpecs,
        ...(recordNames.size > 0
          ? { records: { names: [...recordNames] } }
          : {}),
      }),
    ],
    key: 'workspace-schema',
  });
}

function openWorkspaceSession(
  initial: DocumentJSON | readonly NodeJSON[],
  id: string,
  plugins?: readonly Plugin[]
): DocumentSession {
  return sessionOf(
    createEditor({
      id,
      initialValue: initial,
      plugins:
        plugins && plugins.length > 0
          ? plugins
          : [buildWorkspacePermissivePlugin(initial)],
    })
  );
}

function destroyWorkspaceSession(session: DocumentSession): void {
  destroyedSessions.add(session);
  session.destroy();
}

const cloneBlob = (rec: WorkspaceBlobRecord): WorkspaceBlobRecord => ({
  contentType: rec.contentType,
  data: new Uint8Array(rec.data),
  id: rec.id,
});

/** Single unified workspace owner (deduped across client & server). */
export class WorkspaceStore {
  private activeDocId: string | null = null;
  private readonly blobs = new Map<string, WorkspaceBlobRecord>();
  private readonly docs = new Map<string, WorkspaceDocumentEntry>();
  private readonly plugins?: readonly Plugin[];
  private readonly syncedBlocks = new Map<string, readonly NodeJSON[]>();
  private readonly tabs: string[] = [];

  constructor(options?: Readonly<{ plugins?: readonly Plugin[] }>) {
    this.plugins = options?.plugins;
  }

  private registerEntry(
    id: string,
    meta: WorkspaceDocumentMeta,
    session: DocumentSession
  ): WorkspaceDocumentEntry {
    const entry: WorkspaceDocumentEntry = { meta, session };
    this.docs.set(id, entry);
    if (!this.tabs.includes(id)) this.tabs.push(id);
    this.activeDocId ??= id;
    return entry;
  }

  openDocument(
    id: string,
    initial: DocumentJSON | readonly NodeJSON[],
    title = id
  ): WorkspaceDocumentEntry {
    const existing = this.getDocument(id);
    if (existing) return existing;
    return this.registerEntry(
      id,
      { id, title, updatedAt: Date.now() },
      openWorkspaceSession(initial, id, this.plugins)
    );
  }

  putDocument(
    id: string,
    value: DocumentJSON | readonly NodeJSON[],
    title?: string
  ): WorkspaceDocumentEntry {
    const existing = this.docs.get(id);
    const resolvedTitle = title ?? existing?.meta.title ?? id;
    // Validate and construct the replacement session before destroying the prior one.
    const session = openWorkspaceSession(cloneValue(value), id, this.plugins);
    if (existing && !destroyedSessions.has(existing.session)) {
      destroyWorkspaceSession(existing.session);
    }
    return this.registerEntry(
      id,
      {
        ...(existing?.meta.tags ? { tags: existing.meta.tags } : {}),
        id,
        title: resolvedTitle,
        updatedAt: Date.now(),
      },
      session
    );
  }

  getDocument(id: string): WorkspaceDocumentEntry | undefined {
    const entry = this.docs.get(id);
    return entry && !destroyedSessions.has(entry.session) ? entry : undefined;
  }

  listDocuments(): WorkspaceDocumentMeta[] {
    return [...this.docs.values()]
      .filter((e) => !destroyedSessions.has(e.session))
      .map((e) => e.meta);
  }

  closeDocument(id: string): boolean {
    const entry = this.docs.get(id);
    if (!entry) return false;
    destroyWorkspaceSession(entry.session);
    this.docs.delete(id);
    const idx = this.tabs.indexOf(id);
    if (idx !== -1) this.tabs.splice(idx, 1);
    if (this.activeDocId === id) this.activeDocId = this.tabs[0] ?? null;
    return true;
  }

  getActiveDocumentId(): string | null {
    return this.activeDocId;
  }

  setActiveDocument(id: string): boolean {
    if (!this.getDocument(id)) return false;
    this.activeDocId = id;
    return true;
  }

  getTabs(): readonly string[] {
    return this.tabs.slice();
  }

  defineSyncedBlock(blockId: string, nodes: readonly NodeJSON[]): void {
    this.syncedBlocks.set(blockId, cloneValue(nodes));
  }

  resolveTransclusion(blockId: string): readonly NodeJSON[] | undefined {
    const nodes = this.syncedBlocks.get(blockId);
    return nodes ? cloneValue(nodes) : undefined;
  }

  query(text: string): WorkspaceQueryHit[] {
    const q = text.trim().toLowerCase();
    if (!q) return [];
    const hits: WorkspaceQueryHit[] = [];
    for (const [docId, entry] of this.docs) {
      if (destroyedSessions.has(entry.session)) continue;
      const plain = getPlainText(entry.session.state.doc.toJSON().children);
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
    this.blobs.set(record.id, cloneBlob(record));
  }

  getBlob(id: string): WorkspaceBlobRecord | undefined {
    const rec = this.blobs.get(id);
    return rec ? cloneBlob(rec) : undefined;
  }

  destroy(): void {
    for (const entry of this.docs.values()) {
      destroyWorkspaceSession(entry.session);
    }
    this.docs.clear();
    this.tabs.length = 0;
    this.blobs.clear();
    this.syncedBlocks.clear();
    this.activeDocId = null;
  }
}
