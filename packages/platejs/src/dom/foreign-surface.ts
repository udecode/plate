import type { ForeignSurfaceEntry, ForeignSurfaceRegistry } from './types';

export function createForeignSurfaceRegistry(): ForeignSurfaceRegistry {
  const registered = new Set<ForeignSurfaceEntry>();
  return {
    contains(target) {
      if (!target || typeof target !== 'object') return null;
      for (const entry of registered) {
        if (entry.element.contains(target as Node)) return entry;
      }
      return null;
    },
    entries: () => [...registered],
    register(entry) {
      entry.element.setAttribute('data-foreign-surface', entry.kind);
      registered.add(entry);
      return () => registered.delete(entry);
    },
  };
}

export interface ShadowAwareSelectionPoints {
  readonly anchor: readonly [Node, number];
  readonly focus: readonly [Node, number];
}

export function collectShadowRoots(node: Node | null): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  for (let cur = node; cur;) {
    const rn = cur.getRootNode?.();
    if (!rn || rn.nodeType !== 11 || !('host' in rn)) break;
    roots.push(rn as ShadowRoot);
    cur = (rn as ShadowRoot).host;
  }
  return roots;
}

export function readShadowAwareSelectionPoints(
  root: Node,
  selection: globalThis.Selection | null,
  extraShadowRoots?: readonly ShadowRoot[],
  prevAnchor?: readonly [Node, number] | null
): ShadowAwareSelectionPoints | null {
  if (!selection) return null;
  const shadowRoots = extraShadowRoots?.length
    ? extraShadowRoots
    : collectShadowRoots(root);
  const sel = selection as globalThis.Selection & {
    readonly direction?: string;
    readonly getComposedRanges?: (
      options?: { readonly shadowRoots?: readonly ShadowRoot[] } | ShadowRoot
    ) => ReadonlyArray<{
      readonly endContainer: Node;
      readonly endOffset: number;
      readonly startContainer: Node;
      readonly startOffset: number;
    }>;
  };
  if (shadowRoots.length && typeof sel.getComposedRanges === 'function') {
    try {
      const r = sel.getComposedRanges({ shadowRoots })[0];
      if (r) {
        const s = [r.startContainer, r.startOffset] as const;
        const e = [r.endContainer, r.endOffset] as const;
        const back =
          (s[0] !== e[0] || s[1] !== e[1]) &&
          (sel.direction === 'backward' ||
            (sel.direction !== 'forward' &&
              prevAnchor?.[0] === e[0] &&
              prevAnchor[1] === e[1]));
        return back ? { anchor: e, focus: s } : { anchor: s, focus: e };
      }
    } catch {
      // Fallback to standard selection endpoints below.
    }
  }
  const {
    anchorNode: aN,
    anchorOffset: aO,
    focusNode: fN,
    focusOffset: fO,
  } = selection;
  return selection.rangeCount &&
    aN &&
    fN &&
    [root, ...shadowRoots].some((r) => r.contains(aN) || r.contains(fN))
    ? { anchor: [aN, aO], focus: [fN, fO] }
    : null;
}
