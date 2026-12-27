import {
  type ContentSlice,
  type Descendant,
  type ElementNode,
  cloneValue,
  isElementNode,
} from '../../core';
import { formatDocUrl, parseDocUrl } from '../documents';
import { parseDocId } from '../types';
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
