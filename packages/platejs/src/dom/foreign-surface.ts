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

/** Collects all enclosing `ShadowRoot` ancestors for a DOM node (innermost first). */
export function collectShadowRoots(node: Node | null): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  let cur: Node | null = node;
  while (cur) {
    const rn = cur.getRootNode?.();
    if (!rn || rn.nodeType !== 11 || !('host' in rn)) break;
    const sr = rn as ShadowRoot;
    roots.push(sr);
    cur = sr.host;
  }
  return roots;
}

/**
 * Reads DOM selection anchor/focus endpoints, resolving through shadow roots via
 * `Selection.getComposedRanges({ shadowRoots })` when supported and recovering
 * backward direction via `selection.direction === 'backward'` first, falling back
 * to Wordgard's previous-anchor comparison when `direction` is absent.
 */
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
  if (shadowRoots.length > 0 && typeof sel.getComposedRanges === 'function') {
    try {
      const first = sel.getComposedRanges({ shadowRoots })[0];
      if (first) {
        const { endContainer, endOffset, startContainer, startOffset } = first;
        const collapsed =
          startContainer === endContainer && startOffset === endOffset;
        const backward =
          !collapsed &&
          (sel.direction === 'backward' ||
            (sel.direction !== 'forward' &&
              !!prevAnchor &&
              prevAnchor[0] === endContainer &&
              prevAnchor[1] === endOffset &&
              (prevAnchor[0] !== startContainer ||
                prevAnchor[1] !== startOffset)));
        return backward
          ? {
              anchor: [endContainer, endOffset],
              focus: [startContainer, startOffset],
            }
          : {
              anchor: [startContainer, startOffset],
              focus: [endContainer, endOffset],
            };
      }
    } catch {
      // fall through to standard Selection properties
    }
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset, rangeCount } =
    selection;
  if (
    !rangeCount ||
    !anchorNode ||
    !focusNode ||
    (!root.contains(anchorNode) &&
      !root.contains(focusNode) &&
      !shadowRoots.some(
        (sr) => sr.contains(anchorNode) || sr.contains(focusNode)
      ))
  ) {
    return null;
  }
  return {
    anchor: [anchorNode, anchorOffset],
    focus: [focusNode, focusOffset],
  };
}
