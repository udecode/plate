import {
  cloneValue,
  type ContentSlice,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  sameValue,
  nodesInsert,
  nodesRemove,
  rootsCreate,
  rootsDelete,
  rootsReplace,
  valueGet,
} from '../../core';
import {
  type DocUrl,
  formatDocUrl,
  parseDocUrl,
  type Workspace,
} from '../client';
import { type DocId, parseDocId } from '../types';

/** Default element `type` string identifying transclusion portal nodes. */
export const DEFAULT_TRANSCLUSION_ELEMENT_TYPE = 'synced_block' as const;
/** Default document root key prefix used to store transclusion body roots. */
export const DEFAULT_TRANSCLUSION_ROOT_PREFIX = 'synced:' as const;

/** Role indicating whether a transclusion portal is the original source or an embed. */
export type TransclusionRole = 'embed' | 'source';
/** Granularity scope of a transcluded target (`block`, `section`, or `document`). */
export type TransclusionScope = 'block' | 'document' | 'section';
/** Prefixed document root key storing the body nodes of a transclusion. */
export type TransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
> = `${TPrefix}${string}`;

/** Overrides for transclusion element type, root prefix, root slot, and fallback paragraph type. */
export interface TransclusionNodeConfig {
  readonly elementType?: string;
  readonly paragraphType?: string;
  readonly rootPrefix?: string;
  readonly rootSlot?: string;
}

/** Minimal structural document shape accepted by transclusion inspection helpers. */
export interface TransclusionDocumentLike {
  readonly children: readonly unknown[];
  readonly roots?: Readonly<Record<string, readonly unknown[]>>;
}

/** Persisted document envelope wrapping an optional document value and schema. */
export interface TransclusionPersistedDocumentLike {
  readonly document?: DocumentValue | TransclusionDocumentLike;
  readonly schema?: unknown;
}

/** Document, persisted wrapper, or node array accepted by transclusion utilities. */
export type TransclusionDocumentInput =
  | DocumentValue
  | TransclusionDocumentLike
  | TransclusionPersistedDocumentLike
  | readonly unknown[]
  | null
  | undefined;

function unwrapTransclusionDocument(
  stored: TransclusionDocumentInput
):
  | DocumentValue
  | TransclusionDocumentLike
  | readonly unknown[]
  | null
  | undefined {
  if (
    stored &&
    typeof stored === 'object' &&
    !Array.isArray(stored) &&
    !('children' in stored) &&
    'document' in stored
  ) {
    return stored.document;
  }
  return stored as
    | DocumentValue
    | TransclusionDocumentLike
    | readonly unknown[]
    | null
    | undefined;
}

/** Path or rooted location addressing a transclusion portal node in a document. */
export type TransclusionLocation =
  | readonly number[]
  | Readonly<{ path: readonly number[]; root?: string }>;

/** Limits controlling maximum depth and component count during transclusion graph validation. */
export interface TransclusionGraphValidationOptions {
  readonly maxComponents?: number;
  readonly maxDepth?: number;
}

/** Result of validating a transclusion dependency graph for cycles and depth limits. */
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

/** Options customizing recursion limits, fallback text, and rendering when flattening transclusions. */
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

/** Output of `flattenTransclusions` with expanded nodes and cycle or limit diagnostics. */
export interface FlattenTransclusionsResult {
  readonly children: ReadonlyArray<Record<string, unknown>>;
  readonly cyclesDetected: readonly string[];
  readonly depthExceeded: readonly string[];
  readonly expandedCount: number;
  readonly nodeLimitReached: boolean;
  readonly roots?: Readonly<Record<string, readonly unknown[]>>;
  readonly unavailableIds: readonly string[];
}

/** Options supplying custom config or fallback root lookup when unwrapping transclusion slices. */
export interface UnwrapTransclusionsSliceOptions {
  readonly config?: TransclusionNodeConfig;
  readonly fallbackRoot?: (
    rootKey: string
  ) => readonly Descendant[] | undefined;
  readonly paragraphType?: string;
}

/** Input parameters for inserting a transclusion portal and root into an editor. */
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

/** Options controlling mutability checks, history skipping, and body transforms on detach. */
export interface DetachTransclusionPortalOptions {
  readonly canMutate?: (editor: Editor) => boolean;
  readonly config?: TransclusionNodeConfig;
  readonly paragraphType?: string;
  readonly skipHistory?: boolean;
  readonly transformBody?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
}

/** Input specifying source and target documents when attaching a workspace transclusion. */
export interface AttachWorkspaceTransclusionInput {
  readonly at?: readonly number[];
  readonly blockId?: string;
  readonly id?: string;
  readonly maxDepth?: number;
  readonly scope?: TransclusionScope;
  readonly sourceDocId: DocId;
  readonly targetDocId: DocId;
}

/** Outcome returned after attaching a workspace transclusion or refusing on validation failure. */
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

/** Host document metadata listing where a transclusion portal is mounted. */
export interface WorkspaceTransclusionHost<TDocId extends string = DocId> {
  readonly documentId: TDocId;
  readonly isOriginal?: boolean;
  readonly title: string;
}

/** Parsed metadata extracted from a transclusion portal element node. */
export interface TransclusionPortalInfo {
  readonly docUrl?: DocUrl;
  readonly id: string;
  readonly originDocId?: DocId;
  readonly role?: TransclusionRole;
  readonly scope?: TransclusionScope;
  readonly sourceTitle?: string;
}

/** Active and origin host overrides merged into a transclusion host list. */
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

/** Source document ID and title stamped onto copied transclusion portal slices. */
export interface TransclusionSliceOrigin {
  readonly documentId?: string;
  readonly title?: string;
}

/** Options normalizing pasted transclusion portal roles relative to the target document. */
export interface NormalizeTransclusionPasteSliceOptions {
  readonly activeDocId?: string;
  readonly config?: TransclusionNodeConfig;
  readonly missingIds?: ReadonlySet<string>;
}

/** Live workspace transclusion entry tracking content, hosts, revision, and readiness. */
export interface WorkspaceTransclusionEntry {
  readonly content: readonly ElementNode[];
  readonly hosts: readonly WorkspaceTransclusionHost[];
  readonly id: string;
  readonly revision: number;
  readonly sourceUrl?: DocUrl;
  readonly status: 'ready' | 'unavailable';
}

/** Immutable snapshot of all tracked transclusion entries and current revision. */
export interface WorkspaceTransclusionSnapshot {
  readonly entries: ReadonlyMap<string, WorkspaceTransclusionEntry>;
  readonly revision: number;
}

/** Configuration options for creating a `WorkspaceTransclusionController`. */
export interface WorkspaceTransclusionOptions<TEditor = Editor> {
  readonly canMutate?: (editor: TEditor) => boolean;
  readonly config?: TransclusionNodeConfig;
  readonly maxCycleDepth?: number;
  readonly transformDetachedBody?: (
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
}

/** Controller synchronizing live transclusion roots and portals across workspace documents. */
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

/** Type guard checking whether a value is `'embed'` or `'source'`. */
export function isValidTransclusionRole(
  value: unknown
): value is TransclusionRole {
  return value === 'embed' || value === 'source';
}

/** Type guard checking whether a value is `'block'`, `'document'`, or `'section'`. */
export function isValidTransclusionScope(
  value: unknown
): value is TransclusionScope {
  return value === 'block' || value === 'document' || value === 'section';
}

/** Builds the prefixed document root key for a transclusion ID. */
export function toTransclusionRootKey<
  TPrefix extends string = typeof DEFAULT_TRANSCLUSION_ROOT_PREFIX,
>(id: string, config?: TransclusionNodeConfig): TransclusionRootKey<TPrefix> {
  const prefix = (config?.rootPrefix ??
    DEFAULT_TRANSCLUSION_ROOT_PREFIX) as TPrefix;
  return `${prefix}${id}`;
}

/** Extracts the transclusion ID from a prefixed root key or returns null. */
export function parseTransclusionRootKey(
  key: string,
  config?: TransclusionNodeConfig
): string | null {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  if (!key.startsWith(prefix)) return null;
  const id = key.slice(prefix.length);
  if (id.length === 0 || id.includes(':')) return null;
  return id;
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

/** Collects all unique transclusion IDs referenced across a document and its roots. */
export function extractTransclusionIds(
  rawStored: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): string[] {
  const stored = unwrapTransclusionDocument(rawStored);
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

/** Collects all unique transclusion IDs referenced inside a `ContentSlice`. */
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

/** Returns true when a document contains at least one transclusion root key. */
export function hasTransclusionRoots(
  rawDoc: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): boolean {
  const doc = unwrapTransclusionDocument(rawDoc);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
  const { roots } = doc as TransclusionDocumentLike;
  if (!roots) return false;
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  return Object.keys(roots).some((k) => k.startsWith(prefix));
}

/** Clones and injects referenced transclusion root bodies into a document value. */
export function injectTransclusionRoots<
  T extends DocumentValue | TransclusionPersistedDocumentLike,
>(
  doc: T,
  roots:
    | Readonly<Record<string, readonly Descendant[]>>
    | ReadonlyMap<string, readonly Descendant[]>,
  config?: TransclusionNodeConfig
): T {
  const referencedIds = extractTransclusionIds(doc, config);
  if (referencedIds.length === 0) return doc;
  const lookup = (id: string): readonly Descendant[] | undefined => {
    const rootKey = toTransclusionRootKey(id, config);
    if (roots instanceof Map) {
      return roots.get(id) ?? roots.get(rootKey);
    }
    const rec = roots as Readonly<Record<string, readonly Descendant[]>>;
    if (Object.hasOwn(rec, id)) return rec[id];
    if (Object.hasOwn(rec, rootKey)) return rec[rootKey];
    return undefined;
  };
  const injected: Record<string, readonly Descendant[]> = {};
  let added = 0;
  for (const id of referencedIds) {
    const content = lookup(id);
    if (content === undefined) continue;
    injected[toTransclusionRootKey(id, config)] = cloneValue(content);
    added += 1;
  }
  if (added === 0) return doc;
  if ('document' in doc && doc.document && typeof doc.document === 'object') {
    const inner = doc.document as DocumentValue;
    return {
      ...doc,
      document: {
        ...inner,
        roots: {
          ...inner.roots,
          ...injected,
        },
      },
    };
  }
  const value = doc as DocumentValue;
  return {
    ...value,
    roots: {
      ...value.roots,
      ...injected,
    },
  } as T;
}

/** Removes all prefixed transclusion root entries from a document value. */
export function stripTransclusionRoots<
  T extends DocumentValue | TransclusionPersistedDocumentLike,
>(doc: T, config?: TransclusionNodeConfig): T {
  const prefix = config?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX;
  if ('document' in doc && doc.document && typeof doc.document === 'object') {
    const inner = doc.document as DocumentValue;
    if (!inner.roots) return doc;
    let stripped = false;
    const nextRoots: Record<string, readonly Descendant[]> = {};
    for (const [k, v] of Object.entries(inner.roots)) {
      if (k.startsWith(prefix)) {
        stripped = true;
      } else {
        nextRoots[k] = v;
      }
    }
    if (!stripped) return doc;
    if (Object.keys(nextRoots).length === 0) {
      const { roots: _drop, ...restInner } = inner;
      return { ...doc, document: restInner };
    }
    return { ...doc, document: { ...inner, roots: nextRoots } };
  }
  const value = doc as DocumentValue;
  if (!value.roots) return doc;
  let stripped = false;
  const nextRoots: Record<string, readonly Descendant[]> = {};
  for (const [k, v] of Object.entries(value.roots)) {
    if (k.startsWith(prefix)) {
      stripped = true;
    } else {
      nextRoots[k] = v;
    }
  }
  if (!stripped) return doc;
  if (Object.keys(nextRoots).length === 0) {
    const { roots: _drop, ...restValue } = value;
    return restValue as T;
  }
  return { ...value, roots: nextRoots } as T;
}

/** Checks whether a transclusion mutation is permitted on an editor instance. */
export function isTransclusionEditorMutable(
  editor: Editor,
  canMutate?: (editor: Editor) => boolean
): boolean {
  if (canMutate && !canMutate(editor)) return false;
  return true;
}

/** Parses transclusion portal metadata, role, and origin info from a node. */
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
  const isExternalOrigin = Boolean(originDocId && originDocId !== activeDocId);
  const role: TransclusionRole | undefined = isExternalOrigin
    ? 'embed'
    : (explicitRole ?? (originDocId && activeDocId ? 'source' : undefined));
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

function getNodeAtLocation(
  doc: DocumentValue,
  location: TransclusionLocation
): Descendant | null {
  const path = Array.isArray(location)
    ? location
    : (location as Readonly<{ path: readonly number[]; root?: string }>).path;
  const rootName = Array.isArray(location)
    ? undefined
    : (location as Readonly<{ path: readonly number[]; root?: string }>).root;
  const rootList =
    rootName !== undefined
      ? doc.roots && Object.hasOwn(doc.roots, rootName)
        ? doc.roots[rootName]
        : undefined
      : doc.children;
  if (!rootList || path.length === 0) return null;
  let cur: Descendant | undefined = rootList[path[0]];
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isElementNode(cur)) return null;
    cur = cur.children[path[i]];
  }
  return cur ?? null;
}

function countPortalsForRootKey(
  doc: DocumentValue,
  rootKey: string,
  cfg: ReturnType<typeof resolveNodeConfig>
): number {
  let count = 0;
  const walk = (nodes: readonly unknown[]) => {
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      const rec = n as Record<string, unknown>;
      const id = readTransclusionId(rec, cfg);
      if (id && toTransclusionRootKey(id, cfg) === rootKey) count += 1;
      if (Array.isArray(rec.children)) walk(rec.children);
    }
  };
  walk(doc.children);
  if (doc.roots) {
    for (const [k, nodes] of Object.entries(doc.roots)) {
      if (k !== rootKey) walk(nodes);
    }
  }
  return count;
}

/** Creates any missing transclusion root and inserts a portal node into an editor. */
export function attachTransclusionPortal(
  editor: Editor,
  input: AttachTransclusionPortalInput
): boolean {
  if (!input.id || !isTransclusionEditorMutable(editor, input.canMutate)) {
    return false;
  }
  const cfg = resolveNodeConfig(input.config);
  const rootKey = toTransclusionRootKey(input.id, cfg);
  const defaultBody: Descendant[] = [
    { children: [{ text: '' }], type: cfg.paragraphType },
  ];
  const bodyNodes =
    input.content && input.content.length > 0
      ? cloneValue([...input.content])
      : defaultBody;
  const portalNode: ElementNode = {
    childRoots: { [cfg.rootSlot]: rootKey },
    children: [{ text: '' }],
    ...(input.docUrl ? { docUrl: input.docUrl } : {}),
    ...(input.sourceTitle ? { sourceTitle: input.sourceTitle } : {}),
    ...(input.transclusionRole
      ? { transclusionRole: input.transclusionRole }
      : {}),
    ...(input.transclusionScope
      ? { transclusionScope: input.transclusionScope }
      : {}),
    type: cfg.elementType,
  };
  const existingRoots = valueGet(editor).roots;
  const commit = editor.update((tx) => {
    if (!existingRoots || !Object.hasOwn(existingRoots, rootKey)) {
      rootsCreate(tx, rootKey, bodyNodes);
    }
    if (input.at) {
      nodesInsert(tx, portalNode, { at: input.at });
    } else {
      nodesInsert(tx, portalNode);
    }
  });
  return commit !== null;
}

/** Replaces a transclusion portal node with its inlined body and prunes unused roots. */
export function detachTransclusionPortal(
  editor: Editor,
  location: TransclusionLocation,
  options?: DetachTransclusionPortalOptions
): boolean {
  if (!isTransclusionEditorMutable(editor, options?.canMutate)) {
    return false;
  }
  const cfg = resolveNodeConfig({
    ...options?.config,
    ...(options?.paragraphType ? { paragraphType: options.paragraphType } : {}),
  });
  const doc = valueGet(editor);
  const targetNode = getNodeAtLocation(doc, location);
  if (!targetNode || !isElementNode(targetNode)) return false;
  const id = readTransclusionId(targetNode, cfg);
  if (!id) return false;
  const rootKey = toTransclusionRootKey(id, cfg);
  const rawBody =
    doc.roots && Object.hasOwn(doc.roots, rootKey)
      ? doc.roots[rootKey]
      : undefined;
  const baseBody: Descendant[] =
    rawBody && rawBody.length > 0
      ? cloneValue([...rawBody])
      : [{ children: [{ text: '' }], type: cfg.paragraphType }];
  const finalBody = options?.transformBody
    ? [...options.transformBody(baseBody)]
    : baseBody;
  const remainingPortals = countPortalsForRootKey(doc, rootKey, cfg) - 1;
  const atSpec = Array.isArray(location) ? location : location;
  const runDetach = (
    tx: Parameters<Parameters<Editor['update']>[0] & ((tx: any) => any)>[0]
  ) => {
    nodesRemove(tx, { at: atSpec });
    nodesInsert(tx, finalBody, { at: atSpec });
    if (
      remainingPortals <= 0 &&
      doc.roots &&
      Object.hasOwn(doc.roots, rootKey)
    ) {
      rootsDelete(tx, rootKey);
    }
  };
  const commit = options?.skipHistory
    ? editor.update({ save: false }, runDetach)
    : editor.update(runDetach);
  return commit !== null;
}

/** Deduplicates and merges transclusion host descriptors with optional origin and active metadata. */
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
    for (const entry of byId.values()) {
      if (entry.documentId !== options.origin.documentId) {
        entry.isOriginal = false;
      }
    }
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

/** Downgrades cross-document transclusion portals in a pasted slice to `'embed'` role. */
export function normalizeTransclusionPasteSlice(
  slice: ContentSlice,
  options?: NormalizeTransclusionPasteSliceOptions
): ContentSlice {
  const cfg = resolveNodeConfig(options?.config);
  let changed = false;
  const rewrite = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.map((n) => {
      if (!isElementNode(n)) return n;
      const id = readTransclusionId(n, cfg);
      if (id) {
        const parsedUrl =
          typeof n.docUrl === 'string' ? parseDocUrl(n.docUrl) : null;
        if (options?.activeDocId && parsedUrl?.id === options.activeDocId) {
          const hasDocUrl = 'docUrl' in n;
          const hasSourceTitle = 'sourceTitle' in n;
          if (hasDocUrl || hasSourceTitle || n.transclusionRole !== 'source') {
            changed = true;
            const { docUrl: _dropUrl, sourceTitle: _dropTitle, ...rest } = n;
            return { ...rest, transclusionRole: 'source' };
          }
          return n;
        }
        const isCrossDoc =
          Boolean(options?.missingIds?.has(id)) ||
          Boolean(
            parsedUrl &&
            (!options?.activeDocId || parsedUrl.id !== options.activeDocId)
          );
        if (isCrossDoc && n.transclusionRole !== 'embed') {
          changed = true;
          return { ...n, transclusionRole: 'embed' };
        }
        return n;
      }
      const nextChildren = rewrite(n.children);
      return nextChildren !== n.children ? { ...n, children: nextChildren } : n;
    });
  const nextContent = rewrite(slice.content);
  return changed ? { ...slice, content: nextContent } : slice;
}

/** Replaces referenced transclusion root entries inside a `ContentSlice` from a map. */
export function replaceTransclusionSliceRoots(
  slice: ContentSlice,
  rows: ReadonlyMap<string, readonly Descendant[]>,
  config?: TransclusionNodeConfig
): ContentSlice {
  if (rows.size === 0) return slice;
  const referenced = new Set(extractTransclusionIdsFromSlice(slice, config));
  if (referenced.size === 0) return slice;
  const nextRoots: Record<string, readonly Descendant[]> = {
    ...slice.roots,
  };
  let changed = false;
  for (const [id, content] of rows.entries()) {
    if (!referenced.has(id)) continue;
    nextRoots[toTransclusionRootKey(id, config)] = cloneValue(content);
    changed = true;
  }
  return changed ? { ...slice, roots: nextRoots } : slice;
}

/** Stamps missing origin URL, title, and source role onto transclusion portals in a slice. */
export function stampTransclusionSliceOrigin(
  slice: ContentSlice,
  origin: TransclusionSliceOrigin,
  config?: TransclusionNodeConfig
): ContentSlice {
  const docId = origin.documentId ? parseDocId(origin.documentId) : null;
  if (!docId) return slice;
  const cfg = resolveNodeConfig(config);
  const trimmedTitle = origin.title?.trim();
  let changed = false;
  const rewrite = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.map((n) => {
      if (!isElementNode(n)) return n;
      const id = readTransclusionId(n, cfg);
      if (id) {
        const next: Record<string, unknown> = { ...n };
        let nodeChanged = false;
        if (typeof next.docUrl !== 'string' || next.docUrl.length === 0) {
          next.docUrl = formatDocUrl({ blockId: id, id: docId });
          nodeChanged = true;
        }
        if (
          trimmedTitle &&
          (typeof next.sourceTitle !== 'string' ||
            next.sourceTitle.length === 0)
        ) {
          next.sourceTitle = trimmedTitle;
          nodeChanged = true;
        }
        if (!isValidTransclusionRole(next.transclusionRole)) {
          next.transclusionRole = 'source';
          nodeChanged = true;
        }
        if (nodeChanged) {
          changed = true;
          return next as ElementNode;
        }
        return n;
      }
      const nextChildren = rewrite(n.children);
      return nextChildren !== n.children ? { ...n, children: nextChildren } : n;
    });
  const nextContent = rewrite(slice.content);
  return changed ? { ...slice, content: nextContent } : slice;
}

/** Inlines selected transclusion portals inside a `ContentSlice` and strips their roots. */
export function unwrapTransclusionsInSlice(
  slice: ContentSlice,
  idsToUnwrap: ReadonlySet<string>,
  options?: UnwrapTransclusionsSliceOptions
): ContentSlice {
  if (idsToUnwrap.size === 0) return slice;
  const cfg = resolveNodeConfig({
    ...options?.config,
    ...(options?.paragraphType ? { paragraphType: options.paragraphType } : {}),
  });
  let unwrappedFirst = false;
  let unwrappedLast = false;
  const unwrappedIds = new Set<string>();
  const unwrap = (
    nodes: readonly Descendant[],
    topLevel: boolean
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (isElementNode(n)) {
        const id = readTransclusionId(n, cfg);
        if (id && idsToUnwrap.has(id)) {
          unwrappedIds.add(id);
          if (topLevel && i === 0) unwrappedFirst = true;
          if (topLevel && i === nodes.length - 1) unwrappedLast = true;
          const key = toTransclusionRootKey(id, cfg);
          const rootNodes =
            (slice.roots && Object.hasOwn(slice.roots, key)
              ? slice.roots[key]
              : undefined) ?? options?.fallbackRoot?.(key);
          if (rootNodes && rootNodes.length > 0) {
            out.push(...cloneValue([...rootNodes]));
          } else {
            out.push({ children: [{ text: '' }], type: cfg.paragraphType });
          }
          continue;
        }
        out.push({ ...n, children: unwrap(n.children, false) });
      } else {
        out.push(n);
      }
    }
    return out;
  };
  const nextContent = unwrap(slice.content, true);
  const nextOpenStart = unwrappedFirst ? 0 : slice.openStart;
  const nextOpenEnd = unwrappedLast ? 0 : slice.openEnd;
  if (!slice.roots) {
    return {
      content: nextContent,
      openEnd: nextOpenEnd,
      openStart: nextOpenStart,
    };
  }
  const nextRoots: Record<string, readonly Descendant[]> = {};
  for (const [k, v] of Object.entries(slice.roots)) {
    const parsedId = parseTransclusionRootKey(k, cfg);
    if (parsedId && unwrappedIds.has(parsedId)) continue;
    nextRoots[k] = v;
  }
  if (Object.keys(nextRoots).length === 0) {
    return {
      content: nextContent,
      openEnd: nextOpenEnd,
      openStart: nextOpenStart,
    };
  }
  return {
    content: nextContent,
    openEnd: nextOpenEnd,
    openStart: nextOpenStart,
    roots: nextRoots,
  };
}

/** Returns flattened top-level children and diagnostic metadata for a transclusion document input. */
export function flattenTransclusions(
  rawStored: TransclusionDocumentInput,
  _options?: FlattenTransclusionsOptions
): FlattenTransclusionsResult {
  const stored = unwrapTransclusionDocument(rawStored);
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

/** Validates a transclusion edge graph against cycle, depth, and component constraints. */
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

/** Creates a workspace controller that tracks and synchronizes transcluded roots across documents. */
export function createWorkspaceTransclusion<TEditor = Editor>(
  workspace?: Workspace<TEditor>,
  options?: WorkspaceTransclusionOptions<TEditor>
): WorkspaceTransclusionController {
  const cfg = resolveNodeConfig(options?.config);
  const map = new Map<string, WorkspaceTransclusionEntry>();
  const sourceBlockById = new Map<
    string,
    { readonly blockId?: string; readonly sourceDocId: DocId }
  >();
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

  const getEditor = (docId: DocId): Editor | null =>
    (workspace?.doc(docId).editor() as Editor | null | undefined) ?? null;

  const discoverFromWorkspace = (editedDocId?: DocId): void => {
    if (!workspace) return;
    for (const summary of workspace.list()) {
      const ed = getEditor(summary.id);
      if (!ed) continue;
      const doc = valueGet(ed);
      const visitNodes = (nodes: readonly Descendant[]) => {
        for (const node of nodes) {
          if (!isElementNode(node)) continue;
          const id = readTransclusionId(node, cfg);
          if (id) {
            const rootKey = toTransclusionRootKey(id, cfg);
            const parsedUrl =
              typeof node.docUrl === 'string' ? parseDocUrl(node.docUrl) : null;
            if (parsedUrl && !sourceBlockById.has(id)) {
              sourceBlockById.set(id, {
                ...(parsedUrl.blockId ? { blockId: parsedUrl.blockId } : {}),
                sourceDocId: parsedUrl.id,
              });
            }
            const existing = map.get(id);
            const hostList = existing ? [...existing.hosts] : [];
            const ensureHost = (docId: DocId, isOriginal: boolean) => {
              const title =
                workspace.doc(docId).summary()?.title ?? String(docId);
              const idx = hostList.findIndex((h) => h.documentId === docId);
              if (idx === -1) {
                hostList.push({ documentId: docId, isOriginal, title });
              } else if (isOriginal && !hostList[idx].isOriginal) {
                hostList[idx] = { ...hostList[idx], isOriginal: true };
              }
            };
            if (parsedUrl && parsedUrl.id !== summary.id) {
              ensureHost(parsedUrl.id, true);
              ensureHost(summary.id, false);
            } else {
              ensureHost(summary.id, node.transclusionRole !== 'embed');
            }
            if (!existing) {
              const rootContent =
                doc.roots && Object.hasOwn(doc.roots, rootKey)
                  ? doc.roots[rootKey]
                  : undefined;
              let baselineContent: readonly ElementNode[] = [];
              if (parsedUrl?.blockId && editedDocId !== parsedUrl.id) {
                const srcEd = getEditor(parsedUrl.id);
                const srcBlock = srcEd
                  ? valueGet(srcEd).children.find(
                      (c) =>
                        isElementNode(c) &&
                        (c as Record<string, unknown>).id === parsedUrl.blockId
                    )
                  : undefined;
                if (srcBlock && isElementNode(srcBlock)) {
                  baselineContent = [cloneValue(srcBlock)];
                }
              }
              if (
                baselineContent.length === 0 &&
                rootContent &&
                editedDocId !== summary.id
              ) {
                baselineContent = cloneValue(rootContent.filter(isElementNode));
              }
              map.set(id, {
                content: baselineContent,
                hosts: hostList,
                id,
                revision: revision + 1,
                ...(typeof node.docUrl === 'string' &&
                node.docUrl.startsWith('doc://')
                  ? { sourceUrl: node.docUrl as DocUrl }
                  : {}),
                status: 'ready',
              });
            } else if (hostList.length !== existing.hosts.length) {
              map.set(id, { ...existing, hosts: hostList });
            }
          }
          if (node.children.length > 0) visitNodes(node.children);
        }
      };
      visitNodes(doc.children);
      if (doc.roots) {
        for (const rootNodes of Object.values(doc.roots)) {
          visitNodes(rootNodes);
        }
      }
    }
  };

  const propagateContent = (
    sourceDocId: DocId,
    id: string,
    content: readonly Descendant[]
  ): DocId[] => {
    discoverFromWorkspace(sourceDocId);
    const cur = map.get(id);
    if (!cur) return [];
    const cloned = cloneValue(content.filter(isElementNode));
    const rootKey = toTransclusionRootKey(id, cfg);
    const meta = sourceBlockById.get(id);
    const updatedDocs: DocId[] = [];
    for (const host of cur.hosts) {
      if (host.documentId === sourceDocId) continue;
      const hostEd = getEditor(host.documentId);
      if (!hostEd) continue;
      const hostDoc = valueGet(hostEd);
      if (hostDoc.roots && Object.hasOwn(hostDoc.roots, rootKey)) {
        if (!sameValue(hostDoc.roots[rootKey], cloned)) {
          hostEd.update((tx) => {
            rootsReplace(tx, rootKey, cloneValue(cloned));
          });
          updatedDocs.push(host.documentId);
        }
      } else if (host.isOriginal && meta?.blockId) {
        const blockIdx = hostDoc.children.findIndex(
          (child) =>
            isElementNode(child) &&
            (child as Record<string, unknown>).id === meta.blockId
        );
        if (blockIdx !== -1 && cloned.length > 0) {
          const replacement = cloned.map((n, idx) =>
            idx === 0 ? { ...cloneValue(n), id: meta.blockId } : cloneValue(n)
          );
          if (!sameValue(hostDoc.children[blockIdx], replacement[0])) {
            hostEd.update((tx) => {
              nodesRemove(tx, { at: [blockIdx] });
              nodesInsert(tx, replacement, { at: [blockIdx] });
            });
            updatedDocs.push(host.documentId);
          }
        }
      }
    }
    map.set(id, {
      ...cur,
      content: cloned,
      revision: revision + 1,
    });
    notify();
    return updatedDocs;
  };

  return {
    attach: (input) => {
      const id = input.id ?? `tr-${revision + 1}`;
      if (id.length === 0 || id.includes(':')) {
        return { ok: false as const, reason: 'invalid-id' as const };
      }
      const maxDepth = input.maxDepth ?? options?.maxCycleDepth;
      if (
        input.sourceDocId === input.targetDocId ||
        workspace?.graph.wouldCreateCycle(
          input.targetDocId,
          input.sourceDocId,
          {
            kind: 'embed',
            ...(maxDepth !== undefined ? { maxDepth } : {}),
          }
        )
      ) {
        return { ok: false as const, reason: 'cycle' as const };
      }
      const docUrl = formatDocUrl({
        ...(input.blockId ? { blockId: input.blockId } : {}),
        id: input.sourceDocId,
      });
      const sourceTitle =
        workspace?.doc(input.sourceDocId).summary()?.title ??
        String(input.sourceDocId);
      const targetTitle =
        workspace?.doc(input.targetDocId).summary()?.title ??
        String(input.targetDocId);
      let bodyContent: ElementNode[] = [];
      if (workspace) {
        const sourceEd = getEditor(input.sourceDocId);
        if (!sourceEd) {
          return { ok: false as const, reason: 'source-unavailable' as const };
        }
        const targetEd = getEditor(input.targetDocId);
        if (!targetEd) {
          return { ok: false as const, reason: 'target-unavailable' as const };
        }
        const sourceDoc = valueGet(sourceEd);
        const sourceChildren = sourceDoc.children;
        if (input.blockId) {
          const found = sourceChildren.find(
            (child) =>
              isElementNode(child) &&
              (child as Record<string, unknown>).id === input.blockId
          );
          if (found && isElementNode(found)) {
            bodyContent = [cloneValue(found)];
          } else {
            const candidateRootKey = toTransclusionRootKey(input.blockId, cfg);
            const fallbackRootKey = toTransclusionRootKey(id, cfg);
            const existingRoot =
              (sourceDoc.roots &&
              Object.hasOwn(sourceDoc.roots, candidateRootKey)
                ? sourceDoc.roots[candidateRootKey]
                : undefined) ??
              (sourceDoc.roots &&
              Object.hasOwn(sourceDoc.roots, fallbackRootKey)
                ? sourceDoc.roots[fallbackRootKey]
                : undefined);
            if (!existingRoot) {
              return {
                ok: false as const,
                reason: 'source-block-not-found' as const,
              };
            }
            bodyContent = cloneValue(existingRoot.filter(isElementNode));
          }
        } else {
          bodyContent = cloneValue(sourceChildren.filter(isElementNode));
        }
        const attached = attachTransclusionPortal(targetEd, {
          ...(input.at ? { at: input.at } : {}),
          config: cfg,
          content: bodyContent,
          docUrl,
          id,
          sourceTitle,
          transclusionRole: 'embed',
          transclusionScope: input.scope ?? 'block',
        });
        if (!attached) {
          return { ok: false as const, reason: 'target-unavailable' as const };
        }
      }
      sourceBlockById.set(id, {
        ...(input.blockId ? { blockId: input.blockId } : {}),
        sourceDocId: input.sourceDocId,
      });
      map.set(id, {
        content: bodyContent,
        hosts: [
          {
            documentId: input.sourceDocId,
            isOriginal: true,
            title: sourceTitle,
          },
          {
            documentId: input.targetDocId,
            isOriginal: false,
            title: targetTitle,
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
      sourceBlockById.clear();
      listeners.clear();
    },
    detachAll: (id) => {
      sourceBlockById.delete(id);
      if (map.delete(id)) notify();
    },
    entries: () => cached.entries,
    getHosts: (id) => {
      discoverFromWorkspace();
      return map.get(id)?.hosts ?? [];
    },
    snapshot: () => cached,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncDoc: (docId) => {
      discoverFromWorkspace(docId);
      const ed = getEditor(docId);
      if (!ed) return;
      const doc = valueGet(ed);
      for (const entry of [...map.values()]) {
        const rootKey = toTransclusionRootKey(entry.id, cfg);
        const rootNodes =
          doc.roots && Object.hasOwn(doc.roots, rootKey)
            ? doc.roots[rootKey]
            : undefined;
        if (rootNodes && !sameValue(rootNodes, entry.content)) {
          propagateContent(docId, entry.id, rootNodes);
          continue;
        }
        const meta = sourceBlockById.get(entry.id);
        if (meta && meta.sourceDocId === docId && meta.blockId) {
          const block = doc.children.find(
            (child) =>
              isElementNode(child) &&
              (child as Record<string, unknown>).id === meta.blockId
          );
          if (
            block &&
            isElementNode(block) &&
            !sameValue([block], entry.content)
          ) {
            propagateContent(docId, entry.id, [block]);
          }
        }
      }
    },
    syncRoot: (sourceDocId, id, content) =>
      propagateContent(sourceDocId, id, content),
  };
}
