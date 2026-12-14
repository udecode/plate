import type {
  AnyEditor,
  Descendant,
  Element,
  Path,
  Point,
  Text,
} from '../../interfaces';
import { resolveLeafTextNode } from './dom-mapping';
import type {
  MountedDecorationDriver,
  MountedViewController,
  EditorDomElement,
  TextNodeDom,
} from './types';

export interface DecorationRange {
  readonly anchor: Point;
  readonly focus: Point;
  readonly name: string;
  readonly priority?: number;
}

export type DecorationVisibleRange = Readonly<{
  end: number;
  start: number;
}>;

export type DecorationSourceFn = (
  editor: AnyEditor,
  visibleRange: DecorationVisibleRange | null
) => readonly DecorationRange[];

export interface HighlightDecorationDriverOptions {
  /** Force `<span data-editor-decoration="...">` fallback even when `CSS.highlights` exists. */
  readonly forceSpanFallback?: boolean;
  /** Optional decoration producer evaluated on each commit and toroidal viewport recycle. */
  readonly getDecorations?: DecorationSourceFn;
}

export interface HighlightDecorationDriver extends MountedDecorationDriver {
  readonly getActiveCount: () => number;
  readonly isUsingHighlightsApi: () => boolean;
  readonly setDecorations: (ranges: readonly DecorationRange[]) => void;
}

interface HighlightLike {
  add: (range: AbstractRange) => unknown;
  delete: (range: AbstractRange) => boolean;
  priority?: number;
}

interface HighlightRegistryLike {
  delete: (name: string) => boolean;
  get: (name: string) => HighlightLike | undefined;
  set: (name: string, highlight: HighlightLike) => unknown;
}

interface SharedHighlightBucket {
  readonly highlight: HighlightLike;
  readonly owners: Map<symbol, readonly AbstractRange[]>;
}

const SAFE_HIGHLIGHT_NAME_RE = /^[a-zA-Z0-9_-]+$/;
const ZWS = '\uFEFF';

/**
 * Process-wide multi-editor ref-counted buckets keyed by the `CSS.highlights`
 * registry object itself so concurrent editors share highlight names cleanly
 * without clobbering sibling ranges or leaking on `destroy()`.
 */
const REGISTRY_BUCKETS = new WeakMap<
  object,
  Map<string, SharedHighlightBucket>
>();

const sanitizeHighlightName = (name: string): string =>
  SAFE_HIGHLIGHT_NAME_RE.test(name) ? name : 'highlight';

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

const comparePath = (a: Path, b: Path): number => {
  const min = Math.min(a.length, b.length);

  for (let i = 0; i < min; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }

  return a.length - b.length;
};

const comparePoint = (a: Point, b: Point): number => {
  const pc = comparePath(a.path, b.path);

  return pc !== 0 ? pc : a.offset - b.offset;
};

const detectCssHighlights = (): Readonly<{
  HighlightCtor: new () => HighlightLike;
  StaticRangeCtor: new (init: StaticRangeInit) => AbstractRange;
  registry: HighlightRegistryLike;
}> | null => {
  const g = globalThis as unknown as {
    CSS?: { highlights?: HighlightRegistryLike };
    Highlight?: new () => HighlightLike;
    StaticRange?: new (init: StaticRangeInit) => AbstractRange;
  };

  if (
    !g.CSS ||
    !('highlights' in g.CSS) ||
    !g.CSS.highlights ||
    typeof g.Highlight !== 'function' ||
    typeof g.StaticRange !== 'function'
  ) {
    return null;
  }

  return {
    HighlightCtor: g.Highlight,
    StaticRangeCtor: g.StaticRange,
    registry: g.CSS.highlights,
  };
};

const getBucketMap = (
  registry: HighlightRegistryLike
): Map<string, SharedHighlightBucket> => {
  let map = REGISTRY_BUCKETS.get(registry);

  if (!map) {
    map = new Map();
    REGISTRY_BUCKETS.set(registry, map);
  }

  return map;
};

const releaseOwnerFromBucket = (
  registry: HighlightRegistryLike,
  bucketMap: Map<string, SharedHighlightBucket>,
  name: string,
  ownerId: symbol
): void => {
  const bucket = bucketMap.get(name);

  if (!bucket) return;
  const prevRanges = bucket.owners.get(ownerId);

  if (prevRanges) {
    for (const r of prevRanges) {
      bucket.highlight.delete(r);
    }
    bucket.owners.delete(ownerId);
  }
  if (bucket.owners.size === 0) {
    bucketMap.delete(name);
    registry.delete(name);
  }
};

const updateOwnerBucket = (
  registry: HighlightRegistryLike,
  HighlightCtor: new () => HighlightLike,
  name: string,
  ownerId: symbol,
  ranges: readonly AbstractRange[],
  priority?: number
): void => {
  const bucketMap = getBucketMap(registry);

  if (ranges.length === 0) {
    releaseOwnerFromBucket(registry, bucketMap, name, ownerId);

    return;
  }

  let bucket = bucketMap.get(name);

  if (!bucket) {
    const existing = registry.get(name);
    const highlight = existing ?? new HighlightCtor();

    if (!existing) {
      registry.set(name, highlight);
    }
    bucket = { highlight, owners: new Map() };
    bucketMap.set(name, bucket);
  } else {
    const prev = bucket.owners.get(ownerId);

    if (prev) {
      for (const r of prev) {
        bucket.highlight.delete(r);
      }
    }
    // Re-register if external code cleared the registry entry while bucket lived.
    if (registry.get(name) !== bucket.highlight) {
      registry.set(name, bucket.highlight);
    }
  }

  if (priority !== undefined) {
    bucket.highlight.priority = priority;
  }

  for (const r of ranges) {
    bucket.highlight.add(r);
  }
  bucket.owners.set(ownerId, ranges);
};

const findFirstLeafInModel = (
  node: Descendant,
  prefix: Path
): readonly [Text, Path] | null => {
  if (isTx(node)) return [node, prefix];
  if (!isEl(node)) return null;
  for (let i = 0; i < node.children.length; i += 1) {
    const found = findFirstLeafInModel(node.children[i], [...prefix, i]);

    if (found) return found;
  }

  return null;
};

const findLastLeafInModel = (
  node: Descendant,
  prefix: Path
): readonly [Text, Path] | null => {
  if (isTx(node)) return [node, prefix];
  if (!isEl(node)) return null;
  for (let i = node.children.length - 1; i >= 0; i -= 1) {
    const found = findLastLeafInModel(node.children[i], [...prefix, i]);

    if (found) return found;
  }

  return null;
};

const getMountedBlockElement = (
  editable: HTMLElement,
  blockIdx: number,
  view?: MountedViewController
): EditorDomElement | null => {
  if (view) {
    return view.slotView.getBlockElement(blockIdx);
  }
  const el = editable.children[blockIdx] as EditorDomElement | undefined;

  return el ?? null;
};

const resolveMountedTextPoint = (
  editable: HTMLElement,
  children: readonly Descendant[],
  point: Point,
  view?: MountedViewController
): readonly [TextNodeDom, number] | null => {
  const { path } = point;

  if (path.length < 2) return null;
  const blockIdx = path[0];
  const block = children[blockIdx];

  if (!block || !isEl(block)) return null;
  const blockEl = getMountedBlockElement(editable, blockIdx, view);

  if (!blockEl) return null;
  const tn = resolveLeafTextNode(blockEl, block, path.slice(1));

  if (!tn || tn.data === ZWS) return null;
  const clamped = Math.max(0, Math.min(point.offset, tn.data.length));

  return [tn, clamped];
};

const resolveMountedRangeEndpoints = (
  editable: HTMLElement,
  children: readonly Descendant[],
  rawStart: Point,
  rawEnd: Point,
  view?: MountedViewController
): readonly [TextNodeDom, number, TextNodeDom, number] | null => {
  const startBlock = rawStart.path[0];
  const endBlock = rawEnd.path[0];

  if (
    typeof startBlock !== 'number' ||
    typeof endBlock !== 'number' ||
    startBlock < 0 ||
    endBlock >= children.length
  ) {
    return null;
  }

  let effStart = rawStart;
  let effEnd = rawEnd;

  // On virtualized toroidal views, clamp cross-block ranges strictly to mounted blocks
  // without ever forcing off-screen blocks to mount.
  if (view?.slotView.isVirtualized) {
    let firstMounted = -1;
    let lastMounted = -1;

    for (let bi = startBlock; bi <= endBlock; bi += 1) {
      if (view.slotView.getBlockElement(bi)) {
        if (firstMounted === -1) firstMounted = bi;
        lastMounted = bi;
      }
    }
    if (firstMounted === -1) return null;
    if (firstMounted > startBlock) {
      const firstLeaf = findFirstLeafInModel(children[firstMounted], [
        firstMounted,
      ]);

      if (!firstLeaf) return null;
      effStart = { offset: 0, path: firstLeaf[1] };
    }
    if (lastMounted < endBlock) {
      const lastLeaf = findLastLeafInModel(children[lastMounted], [
        lastMounted,
      ]);

      if (!lastLeaf) return null;
      effEnd = { offset: lastLeaf[0].text.length, path: lastLeaf[1] };
    }
  }

  const startDom = resolveMountedTextPoint(editable, children, effStart, view);
  const endDom = resolveMountedTextPoint(editable, children, effEnd, view);

  if (!startDom || !endDom) return null;
  if (startDom[0] === endDom[0] && startDom[1] >= endDom[1]) return null;

  return [startDom[0], startDom[1], endDom[0], endDom[1]];
};

interface FallbackSlice {
  readonly end: number;
  readonly name: string;
  readonly start: number;
}

const collectTextNodesInBlock = (root: Node, out: TextNodeDom[]): void => {
  if (root.nodeType === 3) {
    const tn = root as TextNodeDom;

    if (tn.data !== ZWS) out.push(tn);

    return;
  }
  for (const child of root.childNodes) {
    collectTextNodesInBlock(child, out);
  }
};

/**
 * Zero-DOM-mutation `CSS.highlights` (`StaticRange`-only) decoration driver
 * backed by a multi-editor ref-counted registry, with a minimal XSS-safe
 * `<span data-editor-decoration="...">` fallback only where `CSS.highlights`
 * is unsupported.
 */
export const createHighlightDecorationDriver = (
  options: HighlightDecorationDriverOptions = {}
): HighlightDecorationDriver => {
  const ownerId = Symbol('editor.highlightDriver');
  const ownedNames = new Set<string>();
  const activeFallbackSpans: HTMLSpanElement[] = [];

  let manualRanges: readonly DecorationRange[] = [];
  let lastEditable: HTMLElement | null = null;
  let lastEditor: AnyEditor | null = null;
  let lastView: MountedViewController | undefined;
  let lastRegistry: HighlightRegistryLike | null = null;
  let activeCount = 0;
  let destroyed = false;

  const resolveHighlights = (): ReturnType<typeof detectCssHighlights> =>
    options.forceSpanFallback ? null : detectCssHighlights();

  const clearFallbackSpans = (): void => {
    if (activeFallbackSpans.length === 0) return;
    const touchedParents = new Set<Node>();

    for (let i = activeFallbackSpans.length - 1; i >= 0; i -= 1) {
      const span = activeFallbackSpans[i];
      const parent = span.parentNode;

      if (!parent) continue;
      touchedParents.add(parent);
      while (span.firstChild) {
        span.before(span.firstChild);
      }
      span.remove();
    }
    activeFallbackSpans.length = 0;

    // Coalesce adjacent split Text nodes back into a single leaf Text node
    // so `resolveLeafTextNode` and `tryFastTextSplice` remain 1:1 with model leaves.
    for (const parent of touchedParents) {
      let cur = parent.firstChild;

      while (cur) {
        const next = cur.nextSibling;

        if (cur.nodeType === 3 && next && next.nodeType === 3) {
          (cur as globalThis.Text).appendData((next as globalThis.Text).data);
          next.remove();
          continue;
        }
        cur = next;
      }
    }
  };

  const clearHighlightsRegistry = (): void => {
    const reg = lastRegistry ?? resolveHighlights()?.registry ?? null;

    if (reg && ownedNames.size > 0) {
      const bucketMap = getBucketMap(reg);

      for (const name of ownedNames) {
        releaseOwnerFromBucket(reg, bucketMap, name, ownerId);
      }
    }
    ownedNames.clear();
  };

  const syncWithHighlights = (
    editable: HTMLElement,
    children: readonly Descendant[],
    ranges: readonly DecorationRange[],
    api: NonNullable<ReturnType<typeof detectCssHighlights>>,
    view?: MountedViewController
  ): void => {
    lastRegistry = api.registry;
    const grouped = new Map<
      string,
      { priority?: number; ranges: AbstractRange[] }
    >();
    let totalProjected = 0;

    for (const item of ranges) {
      const cmp = comparePoint(item.anchor, item.focus);

      if (cmp === 0) continue;
      const start = cmp < 0 ? item.anchor : item.focus;
      const end = cmp < 0 ? item.focus : item.anchor;
      const endpoints = resolveMountedRangeEndpoints(
        editable,
        children,
        start,
        end,
        view
      );

      if (!endpoints) continue;
      const [startNode, startOffset, endNode, endOffset] = endpoints;
      const safeName = sanitizeHighlightName(item.name);

      try {
        const sr = new api.StaticRangeCtor({
          endContainer: endNode,
          endOffset,
          startContainer: startNode,
          startOffset,
        });
        let bucket = grouped.get(safeName);

        if (!bucket) {
          bucket = { priority: item.priority, ranges: [] };
          grouped.set(safeName, bucket);
        } else if (
          item.priority !== undefined &&
          bucket.priority === undefined
        ) {
          bucket.priority = item.priority;
        }
        bucket.ranges.push(sr);
        totalProjected += 1;
      } catch {
        // Ignore invalid transient StaticRange endpoints during rapid edits.
      }
    }

    // Release highlight names no longer emitted by this editor.
    const bucketMap = getBucketMap(api.registry);

    for (const prevName of ownedNames) {
      if (!grouped.has(prevName)) {
        releaseOwnerFromBucket(api.registry, bucketMap, prevName, ownerId);
        ownedNames.delete(prevName);
      }
    }

    // Update or create ref-counted highlight buckets for every active name.
    for (const [name, entry] of grouped) {
      updateOwnerBucket(
        api.registry,
        api.HighlightCtor,
        name,
        ownerId,
        entry.ranges,
        entry.priority
      );
      ownedNames.add(name);
    }

    activeCount = totalProjected;
  };

  const syncWithSpanFallback = (
    editable: HTMLElement,
    children: readonly Descendant[],
    ranges: readonly DecorationRange[],
    view?: MountedViewController
  ): void => {
    clearFallbackSpans();
    if (ranges.length === 0) {
      activeCount = 0;

      return;
    }

    const doc = editable.ownerDocument;
    const slicesByNode = new Map<TextNodeDom, FallbackSlice[]>();
    const addSlice = (
      tn: TextNodeDom,
      start: number,
      end: number,
      name: string
    ): void => {
      if (end <= start) return;
      let list = slicesByNode.get(tn);

      if (!list) {
        list = [];
        slicesByNode.set(tn, list);
      }
      list.push({ end, name, start });
    };

    for (const item of ranges) {
      const cmp = comparePoint(item.anchor, item.focus);

      if (cmp === 0) continue;
      const start = cmp < 0 ? item.anchor : item.focus;
      const end = cmp < 0 ? item.focus : item.anchor;
      const endpoints = resolveMountedRangeEndpoints(
        editable,
        children,
        start,
        end,
        view
      );

      if (!endpoints) continue;
      const [startNode, startOffset, endNode, endOffset] = endpoints;
      const safeName = sanitizeHighlightName(item.name);

      if (startNode === endNode) {
        addSlice(startNode, startOffset, endOffset, safeName);
        continue;
      }

      // Cross-leaf or cross-block range: collect covered mounted text nodes.
      const startBlock = start.path[0];
      const endBlock = end.path[0];
      let inside = false;

      for (let bi = startBlock; bi <= endBlock; bi += 1) {
        const blockEl = getMountedBlockElement(editable, bi, view);

        if (!blockEl) continue;
        const nodes: TextNodeDom[] = [];

        collectTextNodesInBlock(blockEl, nodes);
        for (const tn of nodes) {
          if (tn === startNode) {
            inside = true;
            addSlice(tn, startOffset, tn.data.length, safeName);
          } else if (tn === endNode) {
            addSlice(tn, 0, endOffset, safeName);
            inside = false;
            break;
          } else if (inside) {
            addSlice(tn, 0, tn.data.length, safeName);
          }
        }
      }
    }

    let wrappedCount = 0;

    for (const [tn, slices] of slicesByNode) {
      if (!tn.parentNode) continue;
      // Sort descending so splitting from the end never shifts earlier offsets.
      slices.sort((a, b) => b.start - a.start || b.end - a.end);
      let ceiling = tn.data.length;

      for (const s of slices) {
        const end = Math.min(s.end, ceiling);
        const start = Math.max(0, Math.min(s.start, end));

        if (end <= start) continue;
        ceiling = start;

        let target: globalThis.Text = tn;

        if (end < target.data.length) {
          target.splitText(end);
        }
        if (start > 0) {
          target = target.splitText(start);
        }
        const span = doc.createElement('span');

        span.setAttribute('data-editor-decoration', s.name);
        target.parentNode?.insertBefore(span, target);
        span.appendChild(target);
        activeFallbackSpans.push(span);
        wrappedCount += 1;
      }
    }

    activeCount = wrappedCount;
  };

  const sync = (
    editable: HTMLElement,
    editor: AnyEditor,
    view?: MountedViewController
  ): void => {
    if (destroyed) return;
    lastEditable = editable;
    lastEditor = editor;
    lastView = view;

    const visibleRange = view?.slotView.isVirtualized
      ? (view.slotView.getMountedBlockRange?.() ?? null)
      : null;
    const ranges = options.getDecorations
      ? options.getDecorations(editor, visibleRange)
      : manualRanges;
    const { children } = editor.read.value();
    const api = resolveHighlights();

    if (api) {
      if (activeFallbackSpans.length > 0) clearFallbackSpans();
      syncWithHighlights(editable, children, ranges, api, view);
    } else {
      clearHighlightsRegistry();
      syncWithSpanFallback(editable, children, ranges, view);
    }
  };

  const setDecorations = (ranges: readonly DecorationRange[]): void => {
    manualRanges = ranges;
    if (!destroyed && lastEditable && lastEditor) {
      sync(lastEditable, lastEditor, lastView);
    }
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    clearHighlightsRegistry();
    clearFallbackSpans();
    manualRanges = [];
    lastEditable = null;
    lastEditor = null;
    lastView = undefined;
    lastRegistry = null;
    activeCount = 0;
  };

  const prepareForCommit = (): void => {
    if (activeFallbackSpans.length > 0) {
      clearFallbackSpans();
    }
  };

  return {
    destroy,
    getActiveCount: () => activeCount,
    isUsingHighlightsApi: () => resolveHighlights() !== null,
    prepareForCommit,
    setDecorations,
    sync,
  };
};
