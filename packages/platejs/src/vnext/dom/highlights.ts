import type { DecorationDriver } from './types';

interface CSSHighlightRegistryLike {
  delete: (name: string) => void;
  set: (name: string, highlight: unknown) => void;
}

/**
 * Lane 1: Paint-only decorations via CSS.highlights (StaticRange) with zero
 * DOM text-node splitting and safe no-op fallback when CSS.highlights is absent.
 */
export function createHighlightDecorationDriver(): DecorationDriver {
  const activeNames = new Set<string>();

  const getRegistry = (): CSSHighlightRegistryLike | null => {
    const css = (
      globalThis as { CSS?: { highlights?: CSSHighlightRegistryLike } }
    ).CSS;
    return css?.highlights ?? null;
  };

  return {
    destroy: () => {
      const reg = getRegistry();
      if (reg) {
        for (const name of activeNames) reg.delete(name);
      }
      activeNames.clear();
    },
    sync: (editable, ranges, toDOMPoint) => {
      const reg = getRegistry();
      const HighlightCtor = (
        globalThis as { Highlight?: new (...ranges: StaticRange[]) => unknown }
      ).Highlight;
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
        // Fallback: keep highlight range count on attribute without splitting text nodes
        if (ranges.length > 0) {
          editable.setAttribute('data-highlight-count', String(ranges.length));
        } else {
          editable.removeAttribute('data-highlight-count');
        }
        return;
      }

      const byName = new Map<string, StaticRange[]>();
      for (const r of ranges) {
        const start = toDOMPoint(r.anchor);
        const end = toDOMPoint(r.focus);
        if (!start || !end) continue;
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
          reg.delete(prevName);
          activeNames.delete(prevName);
        }
      }
      for (const [name, list] of byName) {
        reg.set(name, new HighlightCtor(...list));
        activeNames.add(name);
      }
    },
  };
}
