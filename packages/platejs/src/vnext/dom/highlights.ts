import type { DecorationDriver } from './types';

interface CSSHighlightRegistryLike {
  delete: (name: string) => void;
  set: (name: string, highlight: unknown) => void;
}

// Multi-instance highlight coordination so destroying one editor never wipes another editor's ranges.
const GLOBAL_HIGHLIGHT_OWNERS = new Map<
  string,
  Map<symbol, readonly StaticRange[]>
>();

function getHighlightRegistry(): CSSHighlightRegistryLike | null {
  const css = (
    globalThis as { CSS?: { highlights?: CSSHighlightRegistryLike } }
  ).CSS;
  return css?.highlights ?? null;
}

function getHighlightCtor():
  | (new (...ranges: StaticRange[]) => unknown)
  | null {
  return (
    (globalThis as { Highlight?: new (...ranges: StaticRange[]) => unknown })
      .Highlight ?? null
  );
}

function flushGlobalHighlightName(name: string): void {
  const reg = getHighlightRegistry();
  if (!reg) return;
  const owners = GLOBAL_HIGHLIGHT_OWNERS.get(name);
  if (!owners || owners.size === 0) {
    GLOBAL_HIGHLIGHT_OWNERS.delete(name);
    reg.delete(name);
    return;
  }
  const HighlightCtor = getHighlightCtor();
  if (!HighlightCtor) return;
  const merged: StaticRange[] = [];
  for (const ranges of owners.values()) {
    for (const r of ranges) merged.push(r);
  }
  if (merged.length === 0) {
    GLOBAL_HIGHLIGHT_OWNERS.delete(name);
    reg.delete(name);
    return;
  }
  reg.set(name, new HighlightCtor(...merged));
}

/**
 * Lane 1: Paint-only decorations via CSS.highlights (StaticRange) with multi-editor
 * ownership coordination, zero DOM text-node splitting, and safe no-op fallback.
 */
export function createHighlightDecorationDriver(): DecorationDriver {
  const ownerId = Symbol('platejs.vnext.highlight-owner');
  const activeNames = new Set<string>();

  return {
    destroy: () => {
      for (const name of activeNames) {
        const owners = GLOBAL_HIGHLIGHT_OWNERS.get(name);
        if (owners) {
          owners.delete(ownerId);
          flushGlobalHighlightName(name);
        }
      }
      activeNames.clear();
    },
    sync: (editable, ranges, toDOMPoint) => {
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

      const byName = new Map<string, StaticRange[]>();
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
        const list = byName.get(r.name) ?? [];
        list.push(sr);
        byName.set(r.name, list);
      }

      for (const prevName of activeNames) {
        if (!byName.has(prevName)) {
          const owners = GLOBAL_HIGHLIGHT_OWNERS.get(prevName);
          owners?.delete(ownerId);
          flushGlobalHighlightName(prevName);
          activeNames.delete(prevName);
        }
      }

      for (const [name, list] of byName) {
        let owners = GLOBAL_HIGHLIGHT_OWNERS.get(name);
        if (!owners) {
          owners = new Map();
          GLOBAL_HIGHLIGHT_OWNERS.set(name, owners);
        }
        owners.set(ownerId, list);
        flushGlobalHighlightName(name);
        activeNames.add(name);
      }
    },
  };
}
