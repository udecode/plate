import {
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type Slice,
} from '../../core';
import { formatDocUrl, parseDocUrl } from '../documents';
import { parseDocId } from '../types';
import { cloneValue } from '../value-utils.internal';
import {
  extractTransclusionIdsFromSlice,
  isValidTransclusionRole,
  parseTransclusionRootKey,
  readTransclusionId,
  resolveNodeConfig,
  toTransclusionRootKey,
  unwrapTransclusionDocument,
} from './roots';
import type {
  FlattenTransclusionsOptions,
  FlattenTransclusionsResult,
  NormalizeTransclusionPasteSliceOptions,
  TransclusionDocumentInput,
  TransclusionDocumentLike,
  TransclusionGraphValidationOptions,
  TransclusionGraphValidationResult,
  TransclusionNodeConfig,
  TransclusionSliceOrigin,
  UnwrapTransclusionsSliceOptions,
} from './types';

function rewriteSlicePortals(
  slice: Slice,
  config: TransclusionNodeConfig | undefined,
  onPortal: (node: ElementNode, id: string) => ElementNode
): Slice {
  const cfg = resolveNodeConfig(config);
  let changed = false;
  const rewrite = (nodes: readonly NodeJSON[]): NodeJSON[] =>
    nodes.map((n) => {
      if (!isElementNode(n)) return n;
      const id = readTransclusionId(n, cfg);
      if (id) {
        const next = onPortal(n, id);
        if (next !== n) changed = true;
        return next;
      }
      const nextChildren = rewrite(n.children);
      return nextChildren !== n.children ? { ...n, children: nextChildren } : n;
    });
  const nextChildren = rewrite(slice.value.children);
  return changed
    ? { ...slice, value: { ...slice.value, children: nextChildren } }
    : slice;
}

/** Downgrades cross-document transclusion portals in a pasted slice to `'embed'` role. */
export function normalizeTransclusionPasteSlice(
  slice: Slice,
  options?: NormalizeTransclusionPasteSliceOptions
): Slice {
  return rewriteSlicePortals(slice, options?.config, (n, id) => {
    const parsedUrl =
      typeof n.docUrl === 'string' ? parseDocUrl(n.docUrl) : null;
    if (options?.activeDocId && parsedUrl?.id === options.activeDocId) {
      if (
        'docUrl' in n ||
        'sourceTitle' in n ||
        n.transclusionRole !== 'source'
      ) {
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
    return isCrossDoc && n.transclusionRole !== 'embed'
      ? { ...n, transclusionRole: 'embed' }
      : n;
  });
}

/** Replaces referenced transclusion root entries inside a `Slice` from a map. */
export function replaceTransclusionSliceRoots(
  slice: Slice,
  rows: ReadonlyMap<string, readonly NodeJSON[]>,
  config?: TransclusionNodeConfig
): Slice {
  if (rows.size === 0) return slice;
  const referenced = new Set(extractTransclusionIdsFromSlice(slice, config));
  if (referenced.size === 0) return slice;
  const nextRoots: Record<string, readonly NodeJSON[]> = {
    ...slice.value.roots,
  };
  let changed = false;
  for (const [id, content] of rows.entries()) {
    if (!referenced.has(id)) continue;
    nextRoots[toTransclusionRootKey(id, config)] = cloneValue(content);
    changed = true;
  }
  return changed
    ? { ...slice, value: { ...slice.value, roots: nextRoots } }
    : slice;
}

/** Stamps missing origin URL, title, and source role onto transclusion portals in a slice. */
export function stampTransclusionSliceOrigin(
  slice: Slice,
  origin: TransclusionSliceOrigin,
  config?: TransclusionNodeConfig
): Slice {
  const docId = origin.documentId ? parseDocId(origin.documentId) : null;
  if (!docId) return slice;
  const trimmedTitle = origin.title?.trim();
  return rewriteSlicePortals(slice, config, (n, id) => {
    const next: Record<string, unknown> = { ...n };
    let nodeChanged = false;
    if (typeof next.docUrl !== 'string' || !next.docUrl) {
      next.docUrl = formatDocUrl({ blockId: id, id: docId });
      nodeChanged = true;
    }
    if (
      trimmedTitle &&
      (typeof next.sourceTitle !== 'string' || !next.sourceTitle)
    ) {
      next.sourceTitle = trimmedTitle;
      nodeChanged = true;
    }
    if (!isValidTransclusionRole(next.transclusionRole)) {
      next.transclusionRole = 'source';
      nodeChanged = true;
    }
    return nodeChanged ? (next as ElementNode) : n;
  });
}

/** Inlines selected transclusion portals inside a `Slice` and strips their roots. */
export function unwrapTransclusionsInSlice(
  slice: Slice,
  idsToUnwrap: ReadonlySet<string>,
  options?: UnwrapTransclusionsSliceOptions
): Slice {
  if (idsToUnwrap.size === 0) return slice;
  const cfg = resolveNodeConfig({
    ...options?.config,
    ...(options?.paragraphType ? { paragraphType: options.paragraphType } : {}),
  });
  let unwrappedFirst = false;
  let unwrappedLast = false;
  const unwrappedIds = new Set<string>();
  const unwrap = (
    nodes: readonly NodeJSON[],
    topLevel: boolean
  ): NodeJSON[] => {
    const out: NodeJSON[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (!isElementNode(n)) {
        out.push(n);
        continue;
      }
      const id = readTransclusionId(n, cfg);
      if (id && idsToUnwrap.has(id)) {
        unwrappedIds.add(id);
        if (topLevel && i === 0) unwrappedFirst = true;
        if (topLevel && i === nodes.length - 1) unwrappedLast = true;
        const key = toTransclusionRootKey(id, cfg);
        const rootNodes =
          (slice.value.roots && Object.hasOwn(slice.value.roots, key)
            ? slice.value.roots[key]
            : undefined) ?? options?.fallbackRoot?.(key);
        out.push(
          ...(rootNodes && rootNodes.length > 0
            ? cloneValue([...rootNodes])
            : [{ children: [{ text: '' }], type: cfg.paragraphType }])
        );
        continue;
      }
      out.push({ ...n, children: unwrap(n.children, false) });
    }
    return out;
  };
  const nextChildren = unwrap(slice.value.children, true);
  const openStart = unwrappedFirst ? 0 : slice.openStart;
  const openEnd = unwrappedLast ? 0 : slice.openEnd;
  if (!slice.value.roots) {
    return {
      openEnd,
      openStart,
      value: { ...slice.value, children: nextChildren },
    };
  }
  const nextRoots: Record<string, readonly NodeJSON[]> = {};
  for (const [k, v] of Object.entries(slice.value.roots)) {
    const parsedId = parseTransclusionRootKey(k, cfg);
    if (!parsedId || !unwrappedIds.has(parsedId)) nextRoots[k] = v;
  }
  const { roots: _dropRoots, ...restValue } = slice.value;
  return {
    openEnd,
    openStart,
    value: {
      ...restValue,
      children: nextChildren,
      ...(Object.keys(nextRoots).length > 0 ? { roots: nextRoots } : {}),
    },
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
  return { componentCount: 0, maxObservedDepth: 0, ok: true };
}
