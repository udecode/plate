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

export const SHADOW_SEL_HOOK: {
  read?: (
    root: Node,
    selection: globalThis.Selection | null,
    extraShadowRoots?: readonly ShadowRoot[],
    prevAnchor?: readonly [Node, number] | null
  ) => ShadowAwareSelectionPoints | null;
} = {};

export function readShadowAwareSelectionPoints(
  root: Node,
  selection: globalThis.Selection | null,
  extraShadowRoots?: readonly ShadowRoot[],
  prevAnchor?: readonly [Node, number] | null
): ShadowAwareSelectionPoints | null {
  if (!selection) return null;
  if (SHADOW_SEL_HOOK.read) {
    return SHADOW_SEL_HOOK.read(root, selection, extraShadowRoots, prevAnchor);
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
    (root.contains(aN) || root.contains(fN))
    ? { anchor: [aN, aO], focus: [fN, fO] }
    : null;
}
