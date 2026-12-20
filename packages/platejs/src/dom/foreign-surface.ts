import type { ForeignSurfaceEntry, ForeignSurfaceRegistry } from './types';

/**
 * Lane 3: ForeignSurfaceRegistry preserving distinct external-text (CodeMirror),
 * nested-editor, and foreign-widget (Math, Board, Ink) isolation protocols.
 */
export function createForeignSurfaceRegistry(): ForeignSurfaceRegistry {
  const registered = new Set<ForeignSurfaceEntry>();

  return {
    contains: (target) => {
      if (!target || typeof target !== 'object') return null;
      const node = target as Node;
      for (const entry of registered) {
        if (entry.element === node || entry.element.contains(node)) {
          return entry;
        }
      }
      return null;
    },
    entries: () => [...registered],
    register: (entry) => {
      entry.element.setAttribute('data-foreign-surface', entry.kind);
      registered.add(entry);
      return () => {
        registered.delete(entry);
      };
    },
  };
}

/** Shadow-aware selection endpoints resolved across open and registered closed shadow roots. */
export interface ShadowAwareSelectionPoints {
  readonly anchor: readonly [Node, number];
  readonly focus: readonly [Node, number];
}

/**
 * Reads DOM selection anchor/focus endpoints, resolving through shadow roots via
 * `Selection.getComposedRanges()` when supported and falling back to direct selection points.
 */
export function readShadowAwareSelectionPoints(
  root: Node,
  selection: globalThis.Selection | null,
  extraShadowRoots?: readonly ShadowRoot[]
): ShadowAwareSelectionPoints | null {
  if (!selection) return null;
  const selWithComposed = selection as globalThis.Selection & {
    readonly getComposedRanges?: (options?: {
      readonly shadowRoots?: readonly ShadowRoot[];
    }) => ReadonlyArray<{
      readonly endContainer: Node;
      readonly endOffset: number;
      readonly startContainer: Node;
      readonly startOffset: number;
    }>;
  };
  if (typeof selWithComposed.getComposedRanges === 'function') {
    try {
      const composed = selWithComposed.getComposedRanges(
        extraShadowRoots?.length ? { shadowRoots: extraShadowRoots } : undefined
      );
      const first = composed[0];
      if (first) {
        return {
          anchor: [first.startContainer, first.startOffset] as const,
          focus: [first.endContainer, first.endOffset] as const,
        };
      }
    } catch {
      // Fall through to standard selection points when composed ranges are unavailable.
    }
  }
  if (selection.rangeCount === 0) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode) return null;
  if (
    root.contains(anchorNode) ||
    root.contains(focusNode) ||
    extraShadowRoots?.some(
      (sr) => sr.contains(anchorNode) || sr.contains(focusNode)
    )
  ) {
    return {
      anchor: [anchorNode, anchorOffset] as const,
      focus: [focusNode, focusOffset] as const,
    };
  }
  return null;
}
