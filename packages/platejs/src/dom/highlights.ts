import type { DecorationDriver, HighlightHitResult } from './types';

interface CSSHighlightLike {
  priority?: number;
}

interface CSSHighlightRegistryLike {
  delete: (name: string) => void;
  highlightsFromPoint?: (
    x: number,
    y: number
  ) => ReadonlyArray<{
    readonly highlight: unknown;
    readonly ranges: readonly AbstractRange[];
  }>;
  set: (name: string, highlight: unknown) => void;
}

interface HighlightOwnerEntry {
  readonly priority: number;
  readonly ranges: readonly StaticRange[];
}

// Multi-instance highlight coordination so destroying one editor never wipes another editor's ranges.
let globalHighlightOwners: Map<
  string,
  Map<symbol, HighlightOwnerEntry>
> | null = null;
const getGlobalHighlightOwners = () => {
  if (!globalHighlightOwners) {
    globalHighlightOwners = new Map<string, Map<symbol, HighlightOwnerEntry>>();
  }
  return globalHighlightOwners;
};
let registeredDocs: WeakSet<Document> | null = null;
const getRegisteredDocs = () => {
  if (!registeredDocs) registeredDocs = new WeakSet<Document>();
  return registeredDocs;
};
let highlightNameByObj: WeakMap<object, string> | null = null;
const getHighlightNameByObj = () => {
  if (!highlightNameByObj) highlightNameByObj = new WeakMap<object, string>();
  return highlightNameByObj;
};

const DEFAULT_HIGHLIGHT_CSS_PROPS = [
  '--editor-highlight-search-bg',
  '--editor-highlight-current-bg',
  '--editor-highlight-selection-bg',
  '--editor-highlight-comment-bg',
] as const;

function registerHighlightProperties(doc: Document): void {
  const docs = getRegisteredDocs();
  if (docs.has(doc)) return;
  docs.add(doc);
  const css = (
    doc.defaultView as {
      CSS?: {
        registerProperty?: (def: {
          inherits: boolean;
          initialValue: string;
          name: string;
          syntax: string;
        }) => void;
      };
    } | null
  )?.CSS;
  if (typeof css?.registerProperty !== 'function') return;
  for (const name of DEFAULT_HIGHLIGHT_CSS_PROPS) {
    try {
      css.registerProperty({
        inherits: true,
        initialValue: 'transparent',
        name,
        syntax: '<color>',
      });
    } catch {
      // Already registered in this document
    }
  }
}

function getHighlightRegistry(): CSSHighlightRegistryLike | null {
  const css = (
    globalThis as { CSS?: { highlights?: CSSHighlightRegistryLike } }
  ).CSS;
  return css?.highlights ?? null;
}

function getHighlightCtor():
  | (new (...ranges: StaticRange[]) => CSSHighlightLike)
  | null {
  return (
    (
      globalThis as {
        Highlight?: new (...ranges: StaticRange[]) => CSSHighlightLike;
      }
    ).Highlight ?? null
  );
}

function flushGlobalHighlightName(name: string): void {
  const reg = getHighlightRegistry();
  if (!reg) return;
  const globalOwners = getGlobalHighlightOwners();
  const owners = globalOwners.get(name);
  if (!owners || owners.size === 0) {
    globalOwners.delete(name);
    reg.delete(name);
    return;
  }
  const HighlightCtor = getHighlightCtor();
  if (!HighlightCtor) return;
  const merged: StaticRange[] = [];
  let maxPriority = 0;
  for (const [id, entry] of [...owners.entries()]) {
    let anyConnected = false;
    for (const r of entry.ranges) {
      const startConn = (r.startContainer as { isConnected?: boolean } | null)
        ?.isConnected;
      const endConn = (r.endContainer as { isConnected?: boolean } | null)
        ?.isConnected;
      if (startConn !== false && endConn !== false) {
        anyConnected = true;
        merged.push(r);
      }
    }
    if (!anyConnected) {
      owners.delete(id);
      continue;
    }
    if (entry.priority > maxPriority) maxPriority = entry.priority;
  }
  if (merged.length === 0) {
    globalOwners.delete(name);
    reg.delete(name);
    return;
  }
  let hl: CSSHighlightLike;
  try {
    hl = new HighlightCtor();
    const addFn = (hl as { add?: (r: StaticRange) => void }).add;
    if (typeof addFn === 'function') {
      for (const r of merged) addFn.call(hl, r);
    } else {
      hl = new HighlightCtor(...merged);
    }
  } catch {
    hl = new HighlightCtor(...merged);
  }
  if (maxPriority !== 0) {
    hl.priority = maxPriority;
  }
  if (typeof hl === 'object' && hl !== null) {
    getHighlightNameByObj().set(hl, name);
  }
  reg.set(name, hl);
}

/**
 * Lane 1: Paint-only decorations via CSS.highlights (StaticRange) with CSS.registerProperty,
 * Highlight.priority, native highlightsFromPoint hit-testing, and multi-editor isolation.
 */
export function createHighlightDecorationDriver(): DecorationDriver {
  const ownerId = Symbol('platejs.vnext.highlight-owner');
  const activeNames = new Set<string>();
  const localRangesByName = new Map<string, readonly StaticRange[]>();
  let lastEditable: HTMLElement | null = null;

  return {
    destroy: () => {
      for (const name of activeNames) {
        const owners = getGlobalHighlightOwners().get(name);
        if (owners) {
          owners.delete(ownerId);
          flushGlobalHighlightName(name);
        }
      }
      activeNames.clear();
      localRangesByName.clear();
      lastEditable = null;
    },
    highlightsAtPoint: (
      x: number,
      y: number
    ): readonly HighlightHitResult[] => {
      const reg = getHighlightRegistry();
      if (reg && typeof reg.highlightsFromPoint === 'function') {
        const hits = reg.highlightsFromPoint(x, y);
        const out: HighlightHitResult[] = [];
        for (const hit of hits) {
          const name =
            typeof hit.highlight === 'object' && hit.highlight !== null
              ? getHighlightNameByObj().get(hit.highlight)
              : undefined;
          if (!name || !activeNames.has(name)) continue;
          const ownRanges = localRangesByName.get(name);
          const ownSet = ownRanges ? new Set<AbstractRange>(ownRanges) : null;
          for (const range of hit.ranges) {
            const belongsHere =
              (ownSet !== null && ownSet.has(range)) ||
              (lastEditable !== null &&
                range.startContainer !== null &&
                lastEditable.contains(range.startContainer));
            if (belongsHere) {
              out.push({ name, range });
            }
          }
        }
        return out;
      }
      // Rect fallback for browsers without CSS.highlights.highlightsFromPoint
      const out: HighlightHitResult[] = [];
      for (const [name, ranges] of localRangesByName) {
        for (const sr of ranges) {
          const doc = sr.startContainer.ownerDocument;
          if (!doc) continue;
          const live = doc.createRange();
          try {
            live.setStart(sr.startContainer, sr.startOffset);
            live.setEnd(sr.endContainer, sr.endOffset);
            const rects = live.getClientRects?.();
            if (rects) {
              for (const rc of rects) {
                if (
                  x >= rc.left &&
                  x <= rc.right &&
                  y >= rc.top &&
                  y <= rc.bottom
                ) {
                  out.push({ name, range: sr });
                  break;
                }
              }
            }
          } catch {
            // Skip disconnected range
          }
        }
      }
      return out;
    },
    sync: (editable, ranges, toDOMPoint) => {
      lastEditable = editable;
      registerHighlightProperties(editable.ownerDocument);
      const reg = getHighlightRegistry();
      const HighlightCtor = getHighlightCtor();
      const StaticRangeCtor = (
        globalThis as {
          StaticRange?: new (init: {
            collapsed?: boolean;
            endContainer: Node;
            endOffset: number;
            startContainer: Node;
            startOffset: number;
          }) => StaticRange;
        }
      ).StaticRange;

      if (!reg || !HighlightCtor || !StaticRangeCtor) {
        if (ranges.length > 0) {
          editable.setAttribute('data-highlight-count', String(ranges.length));
        } else {
          editable.removeAttribute('data-highlight-count');
        }
        return;
      }

      const byName = new Map<
        string,
        { priority: number; ranges: StaticRange[] }
      >();
      for (const r of ranges) {
        const aDom = toDOMPoint(r.anchor);
        const bDom = toDOMPoint(r.focus);
        if (!aDom || !bDom) continue;
        let start = aDom;
        let end = bDom;
        if (start[0] === end[0]) {
          if (start[1] > end[1]) {
            start = bDom;
            end = aDom;
          }
        } else if (
          typeof start[0].compareDocumentPosition === 'function' &&
          (start[0].compareDocumentPosition(end[0]) & 2) !== 0
        ) {
          start = bDom;
          end = aDom;
        }
        const sr = new StaticRangeCtor({
          endContainer: end[0],
          endOffset: end[1],
          startContainer: start[0],
          startOffset: start[1],
        });
        let group = byName.get(r.name);
        if (!group) {
          group = { priority: r.priority ?? 0, ranges: [] };
          byName.set(r.name, group);
        } else if ((r.priority ?? 0) > group.priority) {
          group.priority = r.priority ?? 0;
        }
        group.ranges.push(sr);
      }

      const globalOwners = getGlobalHighlightOwners();
      for (const prevName of activeNames) {
        if (!byName.has(prevName)) {
          const owners = globalOwners.get(prevName);
          owners?.delete(ownerId);
          flushGlobalHighlightName(prevName);
          activeNames.delete(prevName);
          localRangesByName.delete(prevName);
        }
      }

      for (const [name, group] of byName) {
        let owners = globalOwners.get(name);
        if (!owners) {
          owners = new Map();
          globalOwners.set(name, owners);
        }
        const prevEntry = owners.get(ownerId);
        owners.set(ownerId, group);
        try {
          flushGlobalHighlightName(name);
          localRangesByName.set(name, group.ranges);
          activeNames.add(name);
        } catch (error) {
          if (prevEntry) {
            owners.set(ownerId, prevEntry);
          } else {
            owners.delete(ownerId);
            if (owners.size === 0) globalOwners.delete(name);
          }
          throw error;
        }
      }
    },
  };
}
