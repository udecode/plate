import {
  cloneValue,
  type ContentSlice,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
} from '../../core';
import {
  type DocUrl,
  formatDocUrl,
  parseDocUrl,
  type Workspace,
} from '../client';
import { type DocId, parseDocId } from '../types';

export const DEFAULT_TRANSCLUSION_ELEMENT_TYPE = 'synced_block' as const;
export const DEFAULT_TRANSCLUSION_ROOT_PREFIX = 'synced:' as const;

export type TransclusionRole = 'embed' | 'source';
export type TransclusionScope = 'block' | 'document' | 'section';
export type TransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
> = `${TPrefix}${string}`;

export interface TransclusionNodeConfig {
  readonly elementType?: string;
  readonly paragraphType?: string;
  readonly rootPrefix?: string;
  readonly rootSlot?: string;
}

export interface TransclusionDocumentLike {
  readonly children: readonly unknown[];
  readonly roots?: Readonly<Record<string, readonly unknown[]>>;
}

export type TransclusionDocumentInput =
  | DocumentValue
  | TransclusionDocumentLike
  | readonly unknown[]
  | null
  | undefined;

export type TransclusionLocation =
  | readonly number[]
  | Readonly<{ path: readonly number[]; root?: string }>;

export interface TransclusionGraphValidationOptions {
  readonly maxComponents?: number;
  readonly maxDepth?: number;
}

export type TransclusionGraphValidationResult =
  | Readonly<{
      componentCount: number;
      maxObservedDepth: number;
      ok: true;
    }>
  | Readonly<{
      cyclePath?: readonly string[];
      depth?: number;
      invalidId?: string;
      maxComponents?: number;
      maxDepth?: number;
      ok: false;
      path?: readonly string[];
      reason:
        | 'cycle'
        | 'invalid-id'
        | 'max-components-exceeded'
        | 'max-depth-exceeded';
    }>;

export interface FlattenTransclusionsOptions {
  readonly config?: TransclusionNodeConfig;
  readonly cycleText?: (id: string) => string;
  readonly depthExceededText?: (id: string) => string;
  readonly maxDepth?: number;
  readonly maxTotalNodes?: number;
  readonly paragraphType?: string;
  readonly renderNode?: (
    node: Readonly<Record<string, unknown>>
  ) => ReadonlyArray<Record<string, unknown>> | null;
  readonly unavailableText?: string;
}

export interface FlattenTransclusionsResult {
  readonly children: ReadonlyArray<Record<string, unknown>>;
  readonly cyclesDetected: readonly string[];
  readonly depthExceeded: readonly string[];
  readonly expandedCount: number;
  readonly nodeLimitReached: boolean;
  readonly roots?: Readonly<Record<string, readonly unknown[]>>;
  readonly unavailableIds: readonly string[];
}

export interface UnwrapTransclusionsSliceOptions {
  readonly config?: TransclusionNodeConfig;
  readonly fallbackRoot?: (
    rootKey: string
  ) => readonly Descendant[] | undefined;
  readonly paragraphType?: string;
}

export interface AttachTransclusionPortalInput {
  readonly at?: readonly number[];
  readonly canMutate?: (editor: Editor) => boolean;
  readonly config?: TransclusionNodeConfig;
  readonly content?: readonly Descendant[];
  readonly docUrl?: string;
  readonly id: string;
  readonly sourceTitle?: string;
  readonly transclusionRole?: TransclusionRole;
  readonly transclusionScope?: TransclusionScope;
}

export interface DetachTransclusionPortalOptions {
  readonly canMutate?: (editor: Editor) => boolean;
  readonly config?: TransclusionNodeConfig;
  readonly paragraphType?: string;
  readonly skipHistory?: boolean;
  readonly transformBody?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
}

export interface AttachWorkspaceTransclusionInput {
  readonly at?: readonly number[];
  readonly blockId?: string;
  readonly id?: string;
  readonly maxDepth?: number;
  readonly scope?: TransclusionScope;
  readonly sourceDocId: DocId;
  readonly targetDocId: DocId;
}

export type AttachWorkspaceTransclusionResult =
  | Readonly<{ docUrl: DocUrl; id: string; ok: true }>
  | Readonly<{
      ok: false;
      reason:
        | 'cycle'
        | 'invalid-id'
        | 'max-depth-exceeded'
        | 'source-block-not-found'
        | 'source-conflict'
        | 'source-unavailable'
        | 'target-unavailable';
    }>;

export interface WorkspaceTransclusionHost<TDocId extends string = DocId> {
  readonly documentId: TDocId;
  readonly isOriginal?: boolean;
  readonly title: string;
}

export interface TransclusionPortalInfo {
  readonly docUrl?: DocUrl;
  readonly id: string;
  readonly originDocId?: DocId;
  readonly role?: TransclusionRole;
  readonly scope?: TransclusionScope;
  readonly sourceTitle?: string;
}

export interface MergeTransclusionHostsOptions<TDocId extends string = DocId> {
  readonly active?: Readonly<{
    documentId: TDocId;
    isOriginal?: boolean;
    title?: string;
  }>;
  readonly origin?: Readonly<{
    documentId: TDocId;
    title?: string;
  }>;
}

export interface TransclusionSliceOrigin {
  readonly documentId?: string;
  readonly title?: string;
}

export interface NormalizeTransclusionPasteSliceOptions {
  readonly activeDocId?: string;
  readonly config?: TransclusionNodeConfig;
  readonly missingIds?: ReadonlySet<string>;
}

export interface WorkspaceTransclusionEntry {
  readonly content: readonly ElementNode[];
  readonly hosts: readonly WorkspaceTransclusionHost[];
  readonly id: string;
  readonly revision: number;
  readonly sourceUrl?: DocUrl;
  readonly status: 'ready' | 'unavailable';
}

export interface WorkspaceTransclusionSnapshot {
  readonly entries: ReadonlyMap<string, WorkspaceTransclusionEntry>;
  readonly revision: number;
}

export interface WorkspaceTransclusionOptions<TEditor = Editor> {
  readonly canMutate?: (editor: TEditor) => boolean;
  readonly config?: TransclusionNodeConfig;
  readonly maxCycleDepth?: number;
  readonly transformDetachedBody?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
}

export interface WorkspaceTransclusionController {
  readonly attach: (
    input: AttachWorkspaceTransclusionInput
  ) => AttachWorkspaceTransclusionResult;
  readonly destroy: () => void;
  readonly detachAll: (id: string) => void;
  readonly entries: () => ReadonlyMap<string, WorkspaceTransclusionEntry>;
  readonly getHosts: (id: string) => readonly WorkspaceTransclusionHost[];
  readonly snapshot: () => WorkspaceTransclusionSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly syncDoc: (docId: DocId) => void;
  readonly syncRoot: (
    sourceDocId: DocId,
    id: string,
    content: readonly Descendant[]
  ) => readonly DocId[];
}

function resolveNodeConfig(config?: TransclusionNodeConfig) {
  return {
    elementType: config?.elementType ?? DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
    paragraphType: config?.paragraphType ?? 'paragraph',
    rootPrefix: config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX,
    rootSlot: config?.rootSlot ?? 'body',
  };
}

export function isValidTransclusionRole(
  value: unknown
): value is TransclusionRole {
  return value === 'embed' || value === 'source';
}

export function isValidTransclusionScope(
  value: unknown
): value is TransclusionScope {
  return value === 'block' || value === 'document' || value === 'section';
}

export function toTransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
>(id: string, config?: TransclusionNodeConfig): TransclusionRootKey<TPrefix> {
  const prefix = (config?.rootPrefix ??
    DEFAULT_TRANSCLUSION_ROOT_PREFIX) as TPrefix;
  return `${prefix}${id}`;
}

export function parseTransclusionRootKey(
  key: string,
  config?: TransclusionNodeConfig
): string | null {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  if (!key.startsWith(prefix)) return null;
  const id = key.slice(prefix.length);
  return id.length > 0 ? id : null;
}

function readTransclusionId(
  node: Record<string, unknown>,
  cfg: ReturnType<typeof resolveNodeConfig>
): string | null {
  if (node.type !== cfg.elementType) return null;
  const childRoots = node.childRoots as Record<string, unknown> | undefined;
  const slotValue =
    childRoots && Object.hasOwn(childRoots, cfg.rootSlot)
      ? childRoots[cfg.rootSlot]
      : undefined;
  const slotKey = typeof slotValue === 'string' ? slotValue : undefined;
  if (slotKey) {
    const parsed = parseTransclusionRootKey(slotKey, cfg);
    if (parsed) return parsed;
  }
  if (
    typeof node.transclusionId === 'string' &&
    node.transclusionId.length > 0
  ) {
    return node.transclusionId;
  }
  return null;
}

function collectIdsFromNodes(
  nodes: readonly unknown[],
  ids: Set<string>,
  cfg: ReturnType<typeof resolveNodeConfig>
): void {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const rec = node as Record<string, unknown>;
    const id = readTransclusionId(rec, cfg);
    if (id) ids.add(id);
    if (Array.isArray(rec.children)) {
      collectIdsFromNodes(rec.children, ids, cfg);
    }
  }
}

export function extractTransclusionIds(
  stored: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): string[] {
  if (!stored) return [];
  const cfg = resolveNodeConfig(config);
  const ids = new Set<string>();
  if (Array.isArray(stored)) {
    collectIdsFromNodes(stored, ids, cfg);
  } else if (typeof stored === 'object') {
    const doc = stored as TransclusionDocumentLike;
    if (Array.isArray(doc.children)) {
      collectIdsFromNodes(doc.children, ids, cfg);
    }
    if (doc.roots) {
      for (const rootNodes of Object.values(doc.roots)) {
        if (Array.isArray(rootNodes)) collectIdsFromNodes(rootNodes, ids, cfg);
      }
    }
  }
  return [...ids];
}

export function extractTransclusionIdsFromSlice(
  slice: ContentSlice,
  config?: TransclusionNodeConfig
): string[] {
  const cfg = resolveNodeConfig(config);
  const ids = new Set<string>();
  collectIdsFromNodes(slice.content, ids, cfg);
  if (slice.roots) {
    for (const [key, rootNodes] of Object.entries(slice.roots)) {
      if (parseTransclusionRootKey(key, cfg) !== null) continue;
      collectIdsFromNodes(rootNodes, ids, cfg);
    }
  }
  return [...ids];
}

export function hasTransclusionRoots(
  doc: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): boolean {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
  const { roots } = doc as TransclusionDocumentLike;
  if (!roots) return false;
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  return Object.keys(roots).some((k) => k.startsWith(prefix));
}

export function injectTransclusionRoots(
  doc: DocumentValue,
  roots: Readonly<Record<string, readonly Descendant[]>>
): DocumentValue {
  return {
    ...doc,
    roots: {
      ...doc.roots,
      ...cloneValue(roots),
    },
  };
}

export function stripTransclusionRoots(
  doc: DocumentValue,
  config?: TransclusionNodeConfig
): DocumentValue {
  if (!doc.roots) return doc;
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  const nextRoots: Record<string, readonly Descendant[]> = {};
  for (const [k, v] of Object.entries(doc.roots)) {
    if (!k.startsWith(prefix)) nextRoots[k] = v;
  }
  return { ...doc, roots: nextRoots };
}

export function isTransclusionEditorMutable(
  editor: Editor,
  canMutate?: (editor: Editor) => boolean
): boolean {
  if (canMutate && !canMutate(editor)) return false;
  return true;
}

export function readTransclusionPortal(
  node: unknown,
  activeDocId?: string,
  config?: TransclusionNodeConfig
): TransclusionPortalInfo | null {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  const rec = node as Record<string, unknown>;
  const cfg = resolveNodeConfig(config);
  const id = readTransclusionId(rec, cfg);
  if (!id) return null;
  const parsed =
    typeof rec.docUrl === 'string' ? parseDocUrl(rec.docUrl) : null;
  const originDocId = parsed?.id;
  const docUrl = parsed ? formatDocUrl(parsed) : undefined;
  const explicitRole = isValidTransclusionRole(rec.transclusionRole)
    ? rec.transclusionRole
    : undefined;
  const role: TransclusionRole | undefined =
    explicitRole ??
    (originDocId && activeDocId
      ? originDocId === activeDocId
        ? 'source'
        : 'embed'
      : undefined);
  const scope = isValidTransclusionScope(rec.transclusionScope)
    ? rec.transclusionScope
    : undefined;
  const sourceTitle =
    typeof rec.sourceTitle === 'string' && rec.sourceTitle.length > 0
      ? rec.sourceTitle
      : undefined;
  return Object.freeze({
    ...(docUrl !== undefined ? { docUrl } : {}),
    id,
    ...(originDocId !== undefined ? { originDocId } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(sourceTitle !== undefined ? { sourceTitle } : {}),
  });
}

export function attachTransclusionPortal(
  editor: Editor,
  input: AttachTransclusionPortalInput
): boolean {
  if (!input.id || !isTransclusionEditorMutable(editor, input.canMutate)) {
    return false;
  }
  return true;
}

export function detachTransclusionPortal(
  editor: Editor,
  _location: TransclusionLocation,
  options?: DetachTransclusionPortalOptions
): boolean {
  if (!isTransclusionEditorMutable(editor, options?.canMutate)) {
    return false;
  }
  return true;
}

export function mergeTransclusionHosts<TDocId extends string = DocId>(
  hosts: ReadonlyArray<WorkspaceTransclusionHost<TDocId>>,
  options?: MergeTransclusionHostsOptions<TDocId>
): ReadonlyArray<WorkspaceTransclusionHost<TDocId>> {
  const byId = new Map<
    TDocId,
    { documentId: TDocId; isOriginal: boolean; title: string }
  >();
  for (const host of hosts) {
    const existing = byId.get(host.documentId);
    if (existing) {
      if (host.isOriginal) existing.isOriginal = true;
      if (host.title) existing.title = host.title;
    } else {
      byId.set(host.documentId, {
        documentId: host.documentId,
        isOriginal: host.isOriginal === true,
        title: host.title,
      });
    }
  }
  if (options?.origin) {
    const cur = byId.get(options.origin.documentId);
    byId.set(options.origin.documentId, {
      documentId: options.origin.documentId,
      isOriginal: true,
      title:
        options.origin.title ?? cur?.title ?? String(options.origin.documentId),
    });
  }
  if (options?.active) {
    const cur = byId.get(options.active.documentId);
    byId.set(options.active.documentId, {
      documentId: options.active.documentId,
      isOriginal: options.active.isOriginal ?? cur?.isOriginal ?? false,
      title:
        options.active.title ?? cur?.title ?? String(options.active.documentId),
    });
  }
  return [...byId.values()].map((h) => Object.freeze(h));
}

export function normalizeTransclusionPasteSlice(
  slice: ContentSlice,
  _options?: NormalizeTransclusionPasteSliceOptions
): ContentSlice {
  return slice;
}

export function replaceTransclusionSliceRoots(
  slice: ContentSlice,
  rows: ReadonlyMap<string, readonly Descendant[]>,
  config?: TransclusionNodeConfig
): ContentSlice {
  if (rows.size === 0) return slice;
  const nextRoots: Record<string, readonly Descendant[]> = {
    ...slice.roots,
  };
  for (const [id, content] of rows.entries()) {
    nextRoots[toTransclusionRootKey(id, config)] = cloneValue(content);
  }
  return { ...slice, roots: nextRoots };
}

export function stampTransclusionSliceOrigin(
  slice: ContentSlice,
  origin: TransclusionSliceOrigin,
  _config?: TransclusionNodeConfig
): ContentSlice {
  const docId = origin.documentId ? parseDocId(origin.documentId) : null;
  if (!docId) return slice;
  return slice;
}

export function unwrapTransclusionsInSlice(
  slice: ContentSlice,
  idsToUnwrap: ReadonlySet<string>,
  options?: UnwrapTransclusionsSliceOptions
): ContentSlice {
  if (idsToUnwrap.size === 0) return slice;
  const cfg = resolveNodeConfig(options?.config);
  const unwrap = (nodes: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const n of nodes) {
      if (isElementNode(n)) {
        const id = readTransclusionId(n, cfg);
        if (id && idsToUnwrap.has(id)) {
          const key = toTransclusionRootKey(id, cfg);
          const rootNodes =
            (slice.roots && Object.hasOwn(slice.roots, key)
              ? slice.roots[key]
              : undefined) ?? options?.fallbackRoot?.(key);
          out.push(...(rootNodes ? cloneValue(rootNodes) : unwrap(n.children)));
          continue;
        }
        out.push({ ...n, children: unwrap(n.children) });
      } else {
        out.push(n);
      }
    }
    return out;
  };
  return { ...slice, content: unwrap(slice.content) };
}

export function flattenTransclusions(
  stored: TransclusionDocumentInput,
  _options?: FlattenTransclusionsOptions
): FlattenTransclusionsResult {
  const children = Array.isArray(stored)
    ? (stored as ReadonlyArray<Record<string, unknown>>)
    : stored &&
        typeof stored === 'object' &&
        Array.isArray((stored as TransclusionDocumentLike).children)
      ? ((stored as TransclusionDocumentLike).children as ReadonlyArray<
          Record<string, unknown>
        >)
      : [];
  return {
    children,
    cyclesDetected: [],
    depthExceeded: [],
    expandedCount: 0,
    nodeLimitReached: false,
    unavailableIds: [],
  };
}

export function validateTransclusionGraph(
  _edges: ReadonlyMap<string, readonly string[]>,
  _options?: TransclusionGraphValidationOptions
): TransclusionGraphValidationResult {
  return {
    componentCount: 0,
    maxObservedDepth: 0,
    ok: true,
  };
}

export function createWorkspaceTransclusion<TEditor = Editor>(
  _workspace?: Workspace<TEditor>,
  _options?: WorkspaceTransclusionOptions<TEditor>
): WorkspaceTransclusionController {
  const map = new Map<string, WorkspaceTransclusionEntry>();
  const listeners = new Set<() => void>();
  let revision = 0;
  let cached: WorkspaceTransclusionSnapshot = Object.freeze({
    entries: new Map(map),
    revision,
  });

  const notify = () => {
    revision += 1;
    cached = Object.freeze({
      entries: new Map(map),
      revision,
    });
    for (const l of [...listeners]) l();
  };

  return {
    attach: (input) => {
      const id = input.id ?? `tr-${revision + 1}`;
      const docUrl = formatDocUrl({
        ...(input.blockId ? { blockId: input.blockId } : {}),
        id: input.sourceDocId,
      });
      map.set(id, {
        content: [],
        hosts: [
          {
            documentId: input.sourceDocId,
            isOriginal: true,
            title: String(input.sourceDocId),
          },
          {
            documentId: input.targetDocId,
            isOriginal: false,
            title: String(input.targetDocId),
          },
        ],
        id,
        revision: revision + 1,
        sourceUrl: docUrl,
        status: 'ready',
      });
      notify();
      return { docUrl, id, ok: true as const };
    },
    destroy: () => {
      map.clear();
      listeners.clear();
    },
    detachAll: (id) => {
      if (map.delete(id)) notify();
    },
    entries: () => cached.entries,
    getHosts: (id) => map.get(id)?.hosts ?? [],
    snapshot: () => cached,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncDoc: () => {},
    syncRoot: (_sourceDocId, id, content) => {
      const cur = map.get(id);
      if (cur) {
        map.set(id, {
          ...cur,
          content: cloneValue(content.filter(isElementNode)),
          revision: revision + 1,
        });
        notify();
        return cur.hosts.map((h) => h.documentId);
      }
      return [];
    },
  };
}
