import {
  type Block,
  type DocumentJSON,
  type Editor,
  type ElementNode,
  elementOf,
  isElementNode,
  type NodeJSON,
  replace,
  rootsCreate,
  rootsDelete,
  rootsReplace,
  span,
  type Transaction,
  valueOf,
} from '../../core';
import { formatDocUrl, parseDocUrl } from '../documents';
import type { DocId } from '../types';
import { cloneValue } from '../value-utils.internal';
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

function spliceAtPath(
  nodes: readonly NodeJSON[],
  path: readonly number[],
  deleteCount: number,
  insertNodes: readonly NodeJSON[]
): NodeJSON[] {
  if (path.length === 0) return [...nodes, ...insertNodes];
  const [head, ...rest] = path;
  const idx = Math.max(0, Math.min(head, nodes.length));
  if (rest.length === 0) {
    return [
      ...nodes.slice(0, idx),
      ...insertNodes,
      ...nodes.slice(idx + deleteCount),
    ];
  }
  const target = nodes[idx];
  if (!target || !isElementNode(target)) return [...nodes];
  return [
    ...nodes.slice(0, idx),
    {
      ...target,
      children: spliceAtPath(target.children, rest, deleteCount, insertNodes),
    },
    ...nodes.slice(idx + 1),
  ];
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
  doc: DocumentJSON,
  location: TransclusionLocation
): NodeJSON | null {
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
  let cur: NodeJSON | undefined = rootList[path[0]];
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isElementNode(cur)) return null;
    cur = cur.children[path[i]];
  }
  return cur ?? null;
}

function countPortalsForRootKey(
  doc: DocumentJSON,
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

function directChildBlocks(
  tx: Transaction,
  parent: Block | null,
  root?: string
): Block[] {
  const { doc } = tx.state;
  const blocks: Block[] = [];
  let pos = parent ? parent.start : 0;
  const limit = parent ? parent.end : doc.size(root);
  while (pos < limit) {
    const [entry] = doc.nodes(span(pos, pos + 1, root));
    if (!entry) break;
    const block = elementOf(tx.state, entry[0]);
    if (!block) break;
    blocks.push(block);
    pos = block.end + 1;
  }
  return blocks;
}

function resolveBlockAtPath(
  tx: Transaction,
  path: readonly number[],
  root?: string
): Block | null {
  if (path.length === 0) return null;
  let parent: Block | null = null;
  let current: Block | null = null;
  for (const idx of path) {
    const siblings = directChildBlocks(tx, parent, root);
    current = siblings[idx] ?? null;
    if (!current) return null;
    parent = current;
  }
  return current;
}

function resolveInsertPosAtPath(
  tx: Transaction,
  path: readonly number[] | undefined,
  root?: string
): number | null {
  if (!path || path.length === 0) return tx.state.doc.size(root);
  const parentPath = path.slice(0, -1);
  const parent =
    parentPath.length > 0 ? resolveBlockAtPath(tx, parentPath, root) : null;
  if (parentPath.length > 0 && !parent) return null;
  const siblings = directChildBlocks(tx, parent, root);
  const idx = Math.max(
    0,
    Math.min(path.at(-1) ?? siblings.length, siblings.length)
  );
  if (idx < siblings.length) return siblings[idx].at;
  return parent ? parent.end : tx.state.doc.size(root);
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
  const defaultBody: NodeJSON[] = [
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
  const currentDoc = valueOf(editor);
  const existingRoots = currentDoc.roots;
  const commit = editor.update((tx) => {
    if (!existingRoots || !Object.hasOwn(existingRoots, rootKey)) {
      rootsCreate(tx, rootKey, bodyNodes);
    }
    const insertPos = resolveInsertPosAtPath(tx, input.at, undefined);
    if (insertPos !== null) {
      replace(tx, insertPos, insertPos, undefined, [portalNode]);
    } else {
      const nextChildren = input.at
        ? spliceAtPath(currentDoc.children, input.at, 0, [portalNode])
        : [...currentDoc.children, portalNode];
      rootsReplace(tx, undefined, nextChildren);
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
  const doc = valueOf(editor);
  const targetNode = getNodeAtLocation(doc, location);
  if (!targetNode || !isElementNode(targetNode)) return false;
  const id = readTransclusionId(targetNode, cfg);
  if (!id) return false;
  const rootKey = toTransclusionRootKey(id, cfg);
  const rawBody =
    doc.roots && Object.hasOwn(doc.roots, rootKey)
      ? doc.roots[rootKey]
      : undefined;
  const baseBody: NodeJSON[] =
    rawBody && rawBody.length > 0
      ? cloneValue([...rawBody])
      : [{ children: [{ text: '' }], type: cfg.paragraphType }];
  const finalBody = options?.transformBody
    ? [...options.transformBody(baseBody)]
    : baseBody;
  const remainingPortals = countPortalsForRootKey(doc, rootKey, cfg) - 1;
  const targetPath = Array.isArray(location)
    ? location
    : (location as Readonly<{ path: readonly number[]; root?: string }>).path;
  const targetRoot = Array.isArray(location)
    ? undefined
    : (location as Readonly<{ path: readonly number[]; root?: string }>).root;
  const targetList =
    targetRoot !== undefined
      ? doc.roots && Object.hasOwn(doc.roots, targetRoot)
        ? (doc.roots[targetRoot] ?? [])
        : []
      : doc.children;
  const nextList = spliceAtPath(targetList, targetPath, 1, finalBody);
  const runDetach = (tx: Transaction) => {
    const portalBlock = resolveBlockAtPath(tx, targetPath, targetRoot);
    if (portalBlock) {
      replace(tx, portalBlock.at, portalBlock.end + 1, targetRoot, finalBody);
    } else {
      rootsReplace(tx, targetRoot, nextList);
    }
    if (
      remainingPortals <= 0 &&
      doc.roots &&
      Object.hasOwn(doc.roots, rootKey)
    ) {
      rootsDelete(tx, rootKey);
    }
  };
  const commit = options?.skipHistory
    ? editor.update(runDetach, { save: false })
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
