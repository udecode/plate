import { getOrInit } from '../core/plugin-utils';
import { collectShadowRoots } from './foreign-surface';
import type { DecorationDriver, HighlightHitResult } from './types';

type CSSHighlightType = 'grammar-error' | 'highlight' | 'spelling-error';
type CSSHighlightLike = { priority?: number; type?: CSSHighlightType };
type CSSHighlightRegistryLike = {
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
};
type HighlightOwnerEntry = {
  readonly priority: number;
  readonly ranges: readonly StaticRange[];
  readonly type?: CSSHighlightType;
};
type HighlightGlobals = {
  readonly byObj: WeakMap<object, string>;
  readonly docs: WeakSet<Document>;
  readonly owners: Map<string, Map<symbol, HighlightOwnerEntry>>;
};

const GLOBALS_KEY =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.highlightGlobals');
const getGlobals = (): HighlightGlobals =>
  ((globalThis as Record<symbol, HighlightGlobals | undefined>)[GLOBALS_KEY] ??=
    {
      byObj: new WeakMap(),
      docs: new WeakSet(),
      owners: new Map(),
    });
const getReg = () =>
  (globalThis as { CSS?: { highlights?: CSSHighlightRegistryLike } }).CSS
    ?.highlights ?? null;
const getCtor = () =>
  (
    globalThis as {
      Highlight?: new (...ranges: StaticRange[]) => CSSHighlightLike;
    }
  ).Highlight ?? null;

function registerHighlightProperties(doc: Document): void {
  const { docs } = getGlobals();
  if (docs.has(doc)) return;
  docs.add(doc);
  const regProp = (
    doc.defaultView as { CSS?: { registerProperty?: (d: any) => void } } | null
  )?.CSS?.registerProperty;
  if (typeof regProp !== 'function') return;
  for (const k of ['search', 'current', 'selection', 'comment']) {
    try {
      regProp.call((doc.defaultView as any).CSS, {
        inherits: true,
        initialValue: 'transparent',
        name: `--editor-highlight-${k}-bg`,
        syntax: '<color>',
      });
    } catch {
      // Already registered in this document
    }
  }
}

function flushGlobalHighlightName(name: string): void {
  const reg = getReg();
  const HighlightCtor = getCtor();
  if (!reg) return;
  const { byObj, owners: globalOwners } = getGlobals();
  const owners = globalOwners.get(name);
  const clear = () => {
    globalOwners.delete(name);
    reg.delete(name);
  };
  if (!owners?.size) {
    clear();
    return;
  }
  if (!HighlightCtor) return;
  const merged: StaticRange[] = [];
  let maxPriority = 0;
  let resolvedType: CSSHighlightType | undefined;
  for (const [id, entry] of [...owners]) {
    const live = entry.ranges.filter(
      (r) =>
        (r.startContainer as { isConnected?: boolean } | null)?.isConnected !==
          false &&
        (r.endContainer as { isConnected?: boolean } | null)?.isConnected !==
          false
    );
    if (!live.length) {
      owners.delete(id);
      continue;
    }
    merged.push(...live);
    if (entry.priority > maxPriority) maxPriority = entry.priority;
    resolvedType ??= entry.type;
  }
  if (!merged.length) {
    clear();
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

/** Returns true when the browser supports CSS Custom Highlight API (`CSS.highlights`, `Highlight`, `StaticRange`). */
export function hasNativeCSSHighlights(): boolean {
  const g = globalThis as {
    CSS?: { highlights?: unknown };
    Highlight?: unknown;
    StaticRange?: unknown;
  };
  return Boolean(
    g.CSS?.highlights &&
    typeof g.Highlight === 'function' &&
    typeof g.StaticRange === 'function'
  );
}

/** Paint-only decorations via CSS.highlights (StaticRange) with multi-editor isolation. */
export function createHighlightDecorationDriver(): DecorationDriver {
  const ownerId = Symbol('platejs.vnext.highlight-owner');
  const activeNames = new Set<string>();
  const localRangesByName = new Map<string, readonly StaticRange[]>();
  let lastEditable: HTMLElement | null = null;
  const dropOwner = (name: string) => {
    getGlobals().owners.get(name)?.delete(ownerId);
    flushGlobalHighlightName(name);
    activeNames.delete(name);
    localRangesByName.delete(name);
  };
  return {
    destroy: () => {
      for (const name of [...activeNames]) dropOwner(name);
      lastEditable = null;
    },
    highlightsAtPoint: (x, y): readonly HighlightHitResult[] => {
      const reg = getReg();
      const out: HighlightHitResult[] = [];
      if (typeof reg?.highlightsFromPoint === 'function') {
        const shadowRoots = lastEditable
          ? collectShadowRoots(lastEditable)
          : [];
        const { byObj } = getGlobals();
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
          try {
            const live = doc.createRange();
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
      const reg = getReg();
      const HighlightCtor = getCtor();
      const StaticRangeCtor = (
        globalThis as {
          StaticRange?: new (init: {
            endContainer: Node;
            endOffset: number;
            startContainer: Node;
            startOffset: number;
          }) => StaticRange;
        }
      ).StaticRange;
      if (!reg || !HighlightCtor || !StaticRangeCtor) {
        if (ranges.length) {
          editable.setAttribute('data-highlight-count', String(ranges.length));
        } else editable.removeAttribute('data-highlight-count');
        return;
      }
      const byName = new Map<
        string,
        { priority: number; ranges: StaticRange[]; type?: CSSHighlightType }
      >();
      for (const r of ranges) {
        const a = toDOMPoint(r.anchor);
        const b = toDOMPoint(r.focus);
        if (!a || !b) continue;
        const swap =
          a[0] === b[0]
            ? a[1] > b[1]
            : typeof a[0].compareDocumentPosition === 'function' &&
              Boolean(a[0].compareDocumentPosition(b[0]) & 2);
        const [start, end] = swap ? [b, a] : [a, b];
        const group = getOrInit(byName, r.name, () => ({
          priority: r.priority ?? 0,
          ranges: [],
          type: r.type,
        }));
        group.priority = Math.max(group.priority, r.priority ?? 0);
        group.type ??= r.type;
        group.ranges.push(
          new StaticRangeCtor({
            endContainer: end[0],
            endOffset: end[1],
            startContainer: start[0],
            startOffset: start[1],
          })
        );
      }
      const globalOwners = getGlobals().owners;
      for (const prevName of [...activeNames]) {
        if (!byName.has(prevName)) dropOwner(prevName);
      }
      for (const [name, group] of byName) {
        const owners = getOrInit(globalOwners, name, () => new Map());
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
