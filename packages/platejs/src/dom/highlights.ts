import { collectShadowRoots } from './foreign-surface';
import type { DecorationDriver, HighlightHitResult } from './types';

type CSSHighlightType = 'grammar-error' | 'highlight' | 'spelling-error';

interface CSSHighlightLike {
  priority?: number;
  type?: CSSHighlightType;
}

interface CSSHighlightRegistryLike {
  delete: (name: string) => void;
  highlightsFromPoint?: (
    x: number,
    y: number,
    options?: { readonly shadowRoots?: readonly ShadowRoot[] }
  ) => ReadonlyArray<{
    readonly highlight: unknown;
    readonly ranges: readonly AbstractRange[];
  }>;
  set: (name: string, highlight: unknown) => void;
}

interface HighlightOwnerEntry {
  readonly priority: number;
  readonly ranges: readonly StaticRange[];
  readonly type?: CSSHighlightType;
}

interface HighlightGlobals {
  readonly byObj: WeakMap<object, string>;
  readonly docs: WeakSet<Document>;
  readonly owners: Map<string, Map<symbol, HighlightOwnerEntry>>;
}

const getHighlightGlobals = (): HighlightGlobals => {
  const key = Symbol.for('platejs.vnext.highlightGlobals');
  const g = globalThis as Record<symbol, HighlightGlobals | undefined>;
  return (g[key] ??= {
    byObj: new WeakMap(),
    docs: new WeakSet(),
    owners: new Map(),
  });
};

const getHighlightRegistry = (): CSSHighlightRegistryLike | null =>
  (globalThis as { CSS?: { highlights?: CSSHighlightRegistryLike } }).CSS
    ?.highlights ?? null;

const getHighlightCtor = ():
  | (new (...ranges: StaticRange[]) => CSSHighlightLike)
  | null =>
  (
    globalThis as {
      Highlight?: new (...ranges: StaticRange[]) => CSSHighlightLike;
    }
  ).Highlight ?? null;

function registerHighlightProperties(doc: Document): void {
  const { docs } = getHighlightGlobals();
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
  for (const name of [
    '--editor-highlight-search-bg',
    '--editor-highlight-current-bg',
    '--editor-highlight-selection-bg',
    '--editor-highlight-comment-bg',
  ]) {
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

function flushGlobalHighlightName(name: string): void {
  const reg = getHighlightRegistry();
  if (!reg) return;
  const { byObj, owners: globalOwners } = getHighlightGlobals();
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
  let resolvedType: CSSHighlightType | undefined;
  for (const [id, entry] of [...owners.entries()]) {
    let any = false;
    for (const r of entry.ranges) {
      if (
        (r.startContainer as { isConnected?: boolean } | null)?.isConnected !==
          false &&
        (r.endContainer as { isConnected?: boolean } | null)?.isConnected !==
          false
      ) {
        any = true;
        merged.push(r);
      }
    }
    if (!any) {
      owners.delete(id);
      continue;
    }
    if (entry.priority > maxPriority) maxPriority = entry.priority;
    resolvedType ??= entry.type;
  }
  if (!merged.length) {
    globalOwners.delete(name);
    reg.delete(name);
    return;
  }
  let hl: CSSHighlightLike;
  try {
    hl = new HighlightCtor();
    const addFn = (hl as { add?: (r: StaticRange) => void }).add;
    if (typeof addFn === 'function') for (const r of merged) addFn.call(hl, r);
    else hl = new HighlightCtor(...merged);
  } catch {
    hl = new HighlightCtor(...merged);
  }
  if (maxPriority) hl.priority = maxPriority;
  if (resolvedType) hl.type = resolvedType;
  if (typeof hl === 'object' && hl !== null) byObj.set(hl, name);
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
  const dropOwner = (name: string) => {
    getHighlightGlobals().owners.get(name)?.delete(ownerId);
    flushGlobalHighlightName(name);
    activeNames.delete(name);
    localRangesByName.delete(name);
  };
  return {
    destroy: () => {
      for (const name of [...activeNames]) dropOwner(name);
      lastEditable = null;
    },
    highlightsAtPoint: (
      x: number,
      y: number
    ): readonly HighlightHitResult[] => {
      const reg = getHighlightRegistry();
      const out: HighlightHitResult[] = [];
      if (typeof reg?.highlightsFromPoint === 'function') {
        const shadowRoots = lastEditable
          ? collectShadowRoots(lastEditable)
          : [];
        const { byObj } = getHighlightGlobals();
        for (const hit of reg.highlightsFromPoint(
          x,
          y,
          shadowRoots.length ? { shadowRoots } : undefined
        )) {
          const name =
            typeof hit.highlight === 'object' && hit.highlight !== null
              ? byObj.get(hit.highlight)
              : undefined;
          if (!name || !activeNames.has(name)) continue;
          const own = localRangesByName.get(name);
          const ownSet = own ? new Set<AbstractRange>(own) : null;
          for (const range of hit.ranges) {
            if (
              ownSet?.has(range) ||
              (lastEditable &&
                range.startContainer &&
                lastEditable.contains(range.startContainer))
            ) {
              out.push({ name, range });
            }
          }
        }
        return out;
      }
      for (const [name, ranges] of localRangesByName) {
        for (const sr of ranges) {
          const doc = sr.startContainer.ownerDocument;
          if (!doc) continue;
          const live = doc.createRange();
          try {
            live.setStart(sr.startContainer, sr.startOffset);
            live.setEnd(sr.endContainer, sr.endOffset);
            for (const rc of live.getClientRects?.() ?? []) {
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
        { priority: number; ranges: StaticRange[]; type?: CSSHighlightType }
      >();
      for (const r of ranges) {
        const aDom = toDOMPoint(r.anchor);
        const bDom = toDOMPoint(r.focus);
        if (!aDom || !bDom) continue;
        const swap =
          aDom[0] === bDom[0]
            ? aDom[1] > bDom[1]
            : typeof aDom[0].compareDocumentPosition === 'function' &&
              (aDom[0].compareDocumentPosition(bDom[0]) & 2) !== 0;
        const [start, end] = swap ? [bDom, aDom] : [aDom, bDom];
        const sr = new StaticRangeCtor({
          endContainer: end[0],
          endOffset: end[1],
          startContainer: start[0],
          startOffset: start[1],
        });
        let group = byName.get(r.name);
        if (!group) {
          group = { priority: r.priority ?? 0, ranges: [], type: r.type };
          byName.set(r.name, group);
        } else {
          group.priority = Math.max(group.priority, r.priority ?? 0);
          group.type ??= r.type;
        }
        group.ranges.push(sr);
      }
      const globalOwners = getHighlightGlobals().owners;
      for (const prevName of [...activeNames]) {
        if (!byName.has(prevName)) dropOwner(prevName);
      }
      for (const [name, group] of byName) {
        let owners = globalOwners.get(name);
        if (!owners) globalOwners.set(name, (owners = new Map()));
        const prevEntry = owners.get(ownerId);
        owners.set(ownerId, group);
        try {
          flushGlobalHighlightName(name);
          localRangesByName.set(name, group.ranges);
          activeNames.add(name);
        } catch (error) {
          if (prevEntry) owners.set(ownerId, prevEntry);
          else {
            owners.delete(ownerId);
            if (!owners.size) globalOwners.delete(name);
          }
          throw error;
        }
      }
    },
  };
}
