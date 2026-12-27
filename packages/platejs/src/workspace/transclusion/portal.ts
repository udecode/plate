import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  cloneValue,
  isElementNode,
  nodesInsert,
  nodesRemove,
  rootsCreate,
  rootsDelete,
  valueGet,
} from '../../core';
import { formatDocUrl, parseDocUrl } from '../documents';
import type { DocId } from '../types';
import {
  isValidTransclusionRole,
  isValidTransclusionScope,
  readTransclusionId,
  resolveNodeConfig,
  toTransclusionRootKey,
} from './roots';
import type {
  AttachTransclusionPortalInput,
  DetachTransclusionPortalOptions,
  MergeTransclusionHostsOptions,
  TransclusionLocation,
  TransclusionNodeConfig,
  TransclusionPortalInfo,
  TransclusionRole,
  WorkspaceTransclusionHost,
} from './types';

type EditorTx = Parameters<Parameters<Editor['tx']>[0]>[0];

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
  const runDetach = (tx: EditorTx) => {
    nodesRemove(tx, { at: location });
    nodesInsert(tx, finalBody, { at: location });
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
