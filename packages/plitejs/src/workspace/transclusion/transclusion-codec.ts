import { getValueRecords, withValueRecords } from '../../core/record-store';
import type {
  ContentSlice,
  EditorDocumentValue,
  PersistedDocument,
} from '../../interfaces/editor';
import type { Descendant } from '../../interfaces/node';
import type { DocId } from '../types';
import { formatDocUrl, parseDocId, parseDocUrl } from '../url';
import {
  cloneValue,
  emptyParagraph,
  isPlainObject,
  isValidTransclusionRole,
  isValidTransclusionScope,
  type MergeTransclusionHostsOptions,
  type NormalizeTransclusionPasteSliceOptions,
  parseTransclusionRootKey,
  readRoot,
  readTransclusionIdFromNode,
  type ResolvedNodeConfig,
  resolveNodeConfig,
  toTransclusionRootKey,
  type TransclusionDocumentInput,
  type TransclusionDocumentLike,
  type TransclusionNodeConfig,
  type TransclusionPortalInfo,
  type TransclusionRole,
  type TransclusionSliceOrigin,
  type UnwrapTransclusionsSliceOptions,
  type WorkspaceTransclusionHost,
} from './transclusion-types';

const pushReverse = (stack: unknown[], items: readonly unknown[]): void => {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    stack.push(items[i]);
  }
};

const collectIdsFromNodes = (
  nodes: readonly unknown[],
  ids: Set<string>,
  cfg: ResolvedNodeConfig
): void => {
  const stack: unknown[] = [];

  pushReverse(stack, nodes);

  while (stack.length > 0) {
    const current = stack.pop();

    if (!isPlainObject(current)) continue;

    const id = readTransclusionIdFromNode(current, cfg);

    if (id !== null) ids.add(id);

    if (Array.isArray(current.children)) {
      pushReverse(stack, current.children);
    }
  }
};

const unwrapDocumentTarget = (
  stored: unknown
): {
  children?: readonly unknown[];
  roots?: Readonly<Record<string, readonly unknown[]>>;
} | null => {
  if (Array.isArray(stored)) {
    return { children: stored };
  }
  if (!isPlainObject(stored)) return null;
  if (isPlainObject(stored.document)) {
    return {
      children: Array.isArray(stored.document.children)
        ? stored.document.children
        : undefined,
      roots: isPlainObject(stored.document.roots)
        ? (stored.document.roots as Readonly<
            Record<string, readonly unknown[]>
          >)
        : undefined,
    };
  }

  return {
    children: Array.isArray(stored.children) ? stored.children : undefined,
    roots: isPlainObject(stored.roots)
      ? (stored.roots as Readonly<Record<string, readonly unknown[]>>)
      : undefined,
  };
};

/** Extracts all unique transclusion IDs referenced anywhere in a document, persisted envelope, or node array. */
export function extractTransclusionIds(
  stored: TransclusionDocumentInput,
  config?: TransclusionNodeConfig
): string[] {
  const doc = unwrapDocumentTarget(stored);

  if (!doc) return [];

  const cfg = resolveNodeConfig(config);
  const ids = new Set<string>();

  if (doc.children) {
    collectIdsFromNodes(doc.children, ids, cfg);
  }
  if (doc.roots) {
    for (const rootNodes of Object.values(doc.roots)) {
      if (Array.isArray(rootNodes)) {
        collectIdsFromNodes(rootNodes, ids, cfg);
      }
    }
  }

  return [...ids];
}

/** Returns true when a document or persisted envelope contains at least one transclusion root key. */
export function hasTransclusionRoots(
  persisted:
    | EditorDocumentValue
    | PersistedDocument
    | TransclusionDocumentLike
    | null
    | undefined,
  config?: TransclusionNodeConfig
): boolean {
  const doc = unwrapDocumentTarget(persisted);

  if (!doc?.roots) return false;
  const { rootPrefix } = resolveNodeConfig(config);

  return Object.keys(doc.roots).some((key) => key.startsWith(rootPrefix));
}

/** Removes all transclusion roots from a document or persisted envelope while keeping other named roots intact. */
export function stripTransclusionRoots<
  T extends EditorDocumentValue | PersistedDocument | TransclusionDocumentLike,
>(persisted: T, config?: TransclusionNodeConfig): T {
  if (!isPlainObject(persisted)) return persisted;

  const persistedRecord = persisted as Record<string, unknown>;
  const isEnvelope = isPlainObject(persistedRecord.document);
  const targetDoc = isEnvelope
    ? (persistedRecord.document as Record<string, unknown>)
    : persistedRecord;
  const rawRoots = targetDoc.roots;

  if (!isPlainObject(rawRoots)) return persisted;

  const { rootPrefix } = resolveNodeConfig(config);
  const kept: Record<string, unknown> = {};
  let removed = false;
  let keptCount = 0;

  for (const [key, value] of Object.entries(rawRoots)) {
    if (key.startsWith(rootPrefix)) {
      removed = true;
    } else {
      kept[key] = value;
      keptCount += 1;
    }
  }

  if (!removed) return persisted;

  const { roots: _omitted, ...restDoc } = targetDoc;
  const rawNextDoc = keptCount > 0 ? { ...restDoc, roots: kept } : restDoc;
  const nextDoc = withValueRecords(
    rawNextDoc,
    getValueRecords(targetDoc)
  ) as Record<string, unknown>;

  if (isEnvelope) {
    return withValueRecords(
      { ...persisted, document: nextDoc },
      getValueRecords(persistedRecord)
    );
  }

  return nextDoc as T;
}

/** Injects external transclusion root payloads for every referenced transclusion ID in a document or envelope. */
export function injectTransclusionRoots<
  T extends EditorDocumentValue | PersistedDocument | TransclusionDocumentLike,
>(
  persisted: T,
  rows: ReadonlyMap<string, readonly unknown[]>,
  config?: TransclusionNodeConfig
): T {
  if (!isPlainObject(persisted) || rows.size === 0) return persisted;

  const cfg = resolveNodeConfig(config);
  const ids = extractTransclusionIds(persisted, cfg);

  if (ids.length === 0) return persisted;

  const persistedRecord = persisted as Record<string, unknown>;
  const isEnvelope = isPlainObject(persistedRecord.document);
  const targetDoc = isEnvelope
    ? (persistedRecord.document as Record<string, unknown>)
    : persistedRecord;
  const existingRoots = isPlainObject(targetDoc.roots) ? targetDoc.roots : {};

  let injected: Record<string, unknown> | undefined;

  for (const id of ids) {
    const content = rows.get(id);

    if (content === undefined) continue;
    injected ??= { ...existingRoots };
    injected[toTransclusionRootKey(id, cfg)] = content;
  }

  if (!injected) return persisted;

  const nextDoc = withValueRecords(
    { ...targetDoc, roots: injected },
    getValueRecords(targetDoc)
  ) as Record<string, unknown>;

  if (isEnvelope) {
    return withValueRecords(
      { ...persisted, document: nextDoc },
      getValueRecords(persistedRecord)
    );
  }

  return nextDoc as T;
}

/** Extracts all unique transclusion IDs referenced in a `ContentSlice` (excluding bodies of transclusion roots). */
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

/** Replaces referenced transclusion roots inside a `ContentSlice` with freshly resolved payloads. */
export function replaceTransclusionSliceRoots(
  slice: ContentSlice,
  rows: ReadonlyMap<string, readonly Descendant[]>,
  config?: TransclusionNodeConfig
): ContentSlice {
  if (rows.size === 0) return slice;

  const cfg = resolveNodeConfig(config);
  const ids = extractTransclusionIdsFromSlice(slice, cfg);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;

  for (const id of ids) {
    const content = rows.get(id);

    if (content === undefined) continue;
    nextRoots ??= { ...slice.roots };
    nextRoots[toTransclusionRootKey(id, cfg)] = content;
  }

  if (!nextRoots) return slice;

  return { ...slice, roots: nextRoots };
}

/** Unwraps specified transclusion portal nodes inside a `ContentSlice` into local copies of their body blocks. */
export function unwrapTransclusionsInSlice(
  slice: ContentSlice,
  idsToUnwrap: ReadonlySet<string>,
  options?: UnwrapTransclusionsSliceOptions
): ContentSlice {
  if (idsToUnwrap.size === 0) return slice;

  const cfg = resolveNodeConfig(options?.config);
  const paragraphType = options?.paragraphType ?? cfg.paragraphType;
  const fallbackRoot = options?.fallbackRoot;

  const getReplacement = (id: string): Descendant[] => {
    const bodyKey = toTransclusionRootKey(id, cfg);
    const source = readRoot(slice.roots, bodyKey) ?? fallbackRoot?.(bodyKey);

    if (!source || source.length === 0) return emptyParagraph(paragraphType);

    return cloneValue([...source]);
  };

  const unwrapNodes = (
    nodes: readonly Descendant[]
  ): { changed: boolean; nodes: Descendant[] } => {
    let changed = false;
    const out: Descendant[] = [];

    for (const node of nodes) {
      const id = isPlainObject(node)
        ? readTransclusionIdFromNode(node, cfg)
        : null;

      if (id !== null && idsToUnwrap.has(id)) {
        out.push(...getReplacement(id));
        changed = true;
        continue;
      }
      if (isPlainObject(node) && Array.isArray(node.children)) {
        const inner = unwrapNodes(node.children as readonly Descendant[]);

        if (inner.changed) {
          out.push({ ...node, children: inner.nodes });
          changed = true;
          continue;
        }
      }
      out.push(node);
    }

    return { changed, nodes: out };
  };

  const contentResult = unwrapNodes(slice.content);
  let rootsChanged = false;
  const nextRoots: Record<string, readonly Descendant[]> = {};

  if (slice.roots) {
    for (const [key, rootNodes] of Object.entries(slice.roots)) {
      const id = parseTransclusionRootKey(key, cfg);

      if (id !== null && idsToUnwrap.has(id)) {
        rootsChanged = true;
        continue;
      }
      if (id === null) {
        const inner = unwrapNodes(rootNodes);

        if (inner.changed) {
          rootsChanged = true;
          nextRoots[key] = inner.nodes;
          continue;
        }
      }
      nextRoots[key] = rootNodes;
    }
  }

  if (!contentResult.changed && !rootsChanged) return slice;

  const firstId = isPlainObject(slice.content[0])
    ? readTransclusionIdFromNode(slice.content[0], cfg)
    : null;
  const lastNode = slice.content.at(-1);
  const lastId = isPlainObject(lastNode)
    ? readTransclusionIdFromNode(lastNode, cfg)
    : null;
  const openStart =
    firstId !== null && idsToUnwrap.has(firstId) ? 0 : slice.openStart;
  const openEnd =
    lastId !== null && idsToUnwrap.has(lastId) ? 0 : slice.openEnd;

  const keptRootKeys = Object.keys(nextRoots);

  return keptRootKeys.length > 0
    ? {
        content: contentResult.nodes,
        openEnd,
        openStart,
        roots: nextRoots,
      }
    : {
        content: contentResult.nodes,
        openEnd,
        openStart,
      };
}

/**
 * Reads a transclusion portal node's identity, validated origin `docUrl`,
 * scope, and effective role relative to `activeDocId`.
 *
 * A portal carrying an external `docUrl` (`originDocId !== activeDocId`) always
 * resolves to `role: 'embed'`, overriding any stale stored `transclusionRole: 'source'`.
 */
export function readTransclusionPortal(
  node: unknown,
  activeDocId?: string,
  config?: TransclusionNodeConfig
): TransclusionPortalInfo | null {
  if (!isPlainObject(node)) return null;

  const cfg = resolveNodeConfig(config);
  const id = readTransclusionIdFromNode(node, cfg);

  if (id === null) return null;

  const parsed =
    typeof node.docUrl === 'string' ? parseDocUrl(node.docUrl) : null;
  const originDocId = parsed?.id;
  const docUrl = parsed ? formatDocUrl(parsed) : undefined;
  const storedRole = isValidTransclusionRole(node.transclusionRole)
    ? node.transclusionRole
    : undefined;
  const scope = isValidTransclusionScope(node.transclusionScope)
    ? node.transclusionScope
    : undefined;
  const rawTitle =
    typeof node.sourceTitle === 'string' ? node.sourceTitle.trim() : '';
  const sourceTitle = rawTitle.length > 0 ? rawTitle : undefined;

  let role: TransclusionRole | undefined;

  if (originDocId !== undefined) {
    role =
      activeDocId !== undefined && originDocId === activeDocId
        ? (storedRole ?? 'source')
        : 'embed';
  } else {
    role = storedRole;
  }

  return {
    ...(docUrl !== undefined ? { docUrl } : {}),
    id,
    ...(originDocId !== undefined ? { originDocId } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(sourceTitle !== undefined ? { sourceTitle } : {}),
  };
}

const pickPreferredHostTitle = <TDocId extends string>(
  documentId: TDocId,
  ...candidates: ReadonlyArray<string | undefined>
): string => {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();

    if (trimmed && trimmed !== documentId) return trimmed;
  }
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();

    if (trimmed) return trimmed;
  }

  return documentId;
};

/**
 * Deduplicates transclusion hosts by `documentId`, merges optional `active` and
 * `origin` host entries, and enforces the single-`isOriginal` invariant.
 */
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
      existing.title = pickPreferredHostTitle(
        host.documentId,
        existing.title,
        host.title
      );
      if (host.isOriginal) existing.isOriginal = true;
    } else {
      byId.set(host.documentId, {
        documentId: host.documentId,
        isOriginal: Boolean(host.isOriginal),
        title: pickPreferredHostTitle(host.documentId, host.title),
      });
    }
  }

  const active = options?.active;

  if (active) {
    const existing = byId.get(active.documentId);

    if (existing) {
      existing.title = pickPreferredHostTitle(
        active.documentId,
        existing.title,
        active.title
      );
      if (active.isOriginal) existing.isOriginal = true;
    } else {
      byId.set(active.documentId, {
        documentId: active.documentId,
        isOriginal: Boolean(active.isOriginal),
        title: pickPreferredHostTitle(active.documentId, active.title),
      });
    }
  }

  const origin = options?.origin;

  if (origin) {
    const existingOrigin = byId.get(origin.documentId);

    byId.delete(origin.documentId);

    const originTitle = pickPreferredHostTitle(
      origin.documentId,
      existingOrigin?.title,
      origin.title
    );

    const rest = [...byId.values()].map((host) =>
      Object.freeze({
        documentId: host.documentId,
        title: host.title,
      })
    );

    return Object.freeze([
      Object.freeze({
        documentId: origin.documentId,
        isOriginal: true,
        title: originTitle,
      }),
      ...rest,
    ]);
  }

  let hasOriginal = false;

  return Object.freeze(
    [...byId.values()].map((host) => {
      const isOriginal = host.isOriginal && !hasOriginal;

      if (isOriginal) hasOriginal = true;

      return Object.freeze({
        documentId: host.documentId,
        ...(isOriginal ? { isOriginal: true } : {}),
        title: host.title,
      });
    })
  );
}

const mapTransclusionNodesInSlice = (
  slice: ContentSlice,
  cfg: ResolvedNodeConfig,
  transform: (
    node: Record<string, unknown>,
    id: string
  ) => Record<string, unknown>
): ContentSlice => {
  const mapNodes = (
    nodes: readonly Descendant[]
  ): { changed: boolean; nodes: readonly Descendant[] } => {
    let changed = false;
    const out: Descendant[] = [];

    for (const node of nodes) {
      if (isPlainObject(node)) {
        const id = readTransclusionIdFromNode(node, cfg);

        if (id !== null) {
          const next = transform(node, id);

          if (next !== node) changed = true;
          out.push(next as Descendant);
          continue;
        }
        if (Array.isArray(node.children)) {
          const inner = mapNodes(node.children as readonly Descendant[]);

          if (inner.changed) {
            changed = true;
            out.push({ ...node, children: [...inner.nodes] });
            continue;
          }
        }
      }
      out.push(node);
    }

    return changed ? { changed: true, nodes: out } : { changed: false, nodes };
  };

  const contentRes = mapNodes(slice.content);
  let rootsChanged = false;
  let nextRoots: Record<string, readonly Descendant[]> | undefined;

  if (slice.roots) {
    for (const [key, rootNodes] of Object.entries(slice.roots)) {
      if (parseTransclusionRootKey(key, cfg) !== null) continue;
      const inner = mapNodes(rootNodes);

      if (inner.changed) {
        rootsChanged = true;
        nextRoots ??= { ...slice.roots };
        nextRoots[key] = inner.nodes;
      }
    }
  }

  if (!contentRes.changed && !rootsChanged) return slice;

  return {
    ...slice,
    content: [...contentRes.nodes],
    ...(nextRoots ? { roots: nextRoots } : {}),
  };
};

/**
 * Stamps origin `docUrl` and `sourceTitle` onto transclusion portals in a
 * copied `ContentSlice` without mutating source document nodes.
 *
 * Preserves existing valid `docUrl`s and skips explicit `'embed'` portals that
 * have no `docUrl` so unknown-origin embeds never claim the copying page.
 */
export function stampTransclusionSliceOrigin(
  slice: ContentSlice,
  origin: TransclusionSliceOrigin,
  config?: TransclusionNodeConfig
): ContentSlice {
  const docId = origin.documentId ? parseDocId(origin.documentId) : null;

  if (!docId) return slice;

  const cfg = resolveNodeConfig(config);
  const fallbackTitle = origin.title?.trim() || undefined;

  return mapTransclusionNodesInSlice(slice, cfg, (node, id) => {
    if (typeof node.docUrl === 'string' && parseDocUrl(node.docUrl) !== null) {
      return node;
    }
    if (node.transclusionRole === 'embed') {
      return node;
    }

    const existingTitle =
      typeof node.sourceTitle === 'string' && node.sourceTitle.trim().length > 0
        ? node.sourceTitle.trim()
        : undefined;
    const sourceTitle = existingTitle ?? fallbackTitle;

    return {
      ...node,
      docUrl: formatDocUrl({ blockId: id, id: docId }),
      ...(sourceTitle ? { sourceTitle } : {}),
    };
  });
}

/**
 * Normalizes transclusion portals in a pasted or duplicated `ContentSlice` for
 * `activeDocId`: strips self `docUrl` and `sourceTitle` (restoring `'source'`
 * only when the node was `'embed'`), and rewrites cross-page `'source'` portals
 * to `'embed'`.
 */
export function normalizeTransclusionPasteSlice(
  slice: ContentSlice,
  options?: NormalizeTransclusionPasteSliceOptions
): ContentSlice {
  const cfg = resolveNodeConfig(options?.config);
  const activeDocId = options?.activeDocId;
  const missingIds = options?.missingIds;

  return mapTransclusionNodesInSlice(slice, cfg, (node, id) => {
    const parsed =
      typeof node.docUrl === 'string' ? parseDocUrl(node.docUrl) : null;

    if (parsed && activeDocId !== undefined && parsed.id === activeDocId) {
      const {
        docUrl: _selfDocUrl,
        sourceTitle: _selfSourceTitle,
        ...rest
      } = node;

      return node.transclusionRole === 'embed'
        ? { ...rest, transclusionRole: 'source' }
        : rest;
    }

    if (
      (parsed !== null || Boolean(missingIds?.has(id))) &&
      node.transclusionRole === 'source'
    ) {
      return { ...node, transclusionRole: 'embed' };
    }

    return node;
  });
}
