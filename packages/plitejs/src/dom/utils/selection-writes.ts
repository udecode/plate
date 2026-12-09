import {
  getShadowRootOf,
  readComposedSelectionRange,
  shadowRootsAbove,
} from '../../internal/shadow-dom';
import {
  containsShadowAware,
  type DOMPoint,
  getSelection,
  isDOMHTMLElement,
  isPointBefore,
} from './dom';
import { hasDOMHostQuirk, isWebKitDOMHost } from './environment';

/** A selection's anchor and focus as DOM points, in selection direction. */
export type DOMSelectionPoints = Readonly<{
  anchor: DOMPoint;
  focus: DOMPoint;
}>;

export type DOMSelectionRecord = Readonly<{
  points: DOMSelectionPoints | null;
  source: 'judged' | 'moved' | 'write';
}>;

const RECORDS = new WeakMap<Document | ShadowRoot, DOMSelectionRecord>();

// WebKit keeps a caret written into content with no layout box, such as a
// hidden caption, but never places it, so typing there does nothing until the
// same points are written again after that content renders.
const UNPLACED_WRITES = new WeakMap<
  Document | ShadowRoot,
  DOMSelectionPoints
>();

const closestElement = (node: Node | null | undefined): Element | null =>
  !node ? null : node.nodeType === 1 ? (node as Element) : node.parentElement;

const hasLayoutBox = ([node]: DOMPoint) => {
  const element = closestElement(node);

  return !!element && element.getClientRects().length > 0;
};

const toLiveDOMRange = (
  tree: Document | ShadowRoot,
  abstractRange: AbstractRange
): Range | null => {
  if (
    abstractRange.startContainer.getRootNode() !==
    abstractRange.endContainer.getRootNode()
  ) {
    return null;
  }

  const ownerDocument =
    tree.nodeType === 9 ? (tree as Document) : tree.ownerDocument;

  if (!ownerDocument) return null;

  try {
    const range = ownerDocument.createRange();

    range.setStart(abstractRange.startContainer, abstractRange.startOffset);
    range.setEnd(abstractRange.endContainer, abstractRange.endOffset);

    return range;
  } catch {
    return null;
  }
};

export const readSelectionDirection = (
  selection: Selection | null | undefined
): 'backward' | 'forward' | undefined => {
  if (!selection) return undefined;

  const { direction } = selection as Selection & { direction?: string };

  return direction === 'backward' || direction === 'forward'
    ? direction
    : undefined;
};

const isComposedSelectionBackward = (selection: Selection): boolean => {
  const direction = readSelectionDirection(selection);

  if (direction !== undefined) return direction === 'backward';
  if (!selection.anchorNode || !selection.focusNode) return false;
  if (
    selection.anchorNode === selection.focusNode &&
    selection.anchorOffset === selection.focusOffset
  ) {
    return false;
  }

  return isPointBefore(
    [selection.focusNode, selection.focusOffset],
    [selection.anchorNode, selection.anchorOffset]
  );
};

const collectEffectiveShadowRoots = (
  scope: Document | Element | ShadowRoot,
  extraShadowRoots?: readonly ShadowRoot[]
): ShadowRoot[] => {
  const roots = new Set<ShadowRoot>(shadowRootsAbove(scope));

  if (scope.nodeType === 1) {
    const ownShadow = getShadowRootOf(scope as Element);

    if (ownShadow) roots.add(ownShadow);
  }
  if (extraShadowRoots) {
    for (const root of extraShadowRoots) {
      roots.add(root);
    }
  }

  return [...roots];
};

/**
 * Reads `selection`'s anchor and focus as DOM points without retargeting
 * Shadow DOM selections to their shadow host. Supports both shadow-hosted
 * editors and light-DOM editors hosting Shadow DOM islands when `shadowRoots`
 * are passed or registered on `scope`.
 */
export const readShadowAwareDOMSelectionPoints = (
  scope: Document | Element | ShadowRoot | null | undefined,
  selection: Selection | null,
  shadowRoots?: readonly ShadowRoot[]
): DOMSelectionPoints | null => {
  if (!selection) return null;

  if (scope) {
    const tree = scope.getRootNode() as Document | ShadowRoot;
    const effectiveShadowRoots = collectEffectiveShadowRoots(
      scope,
      shadowRoots
    );

    if (effectiveShadowRoots.length > 0) {
      const composed = readComposedSelectionRange(
        scope,
        selection,
        effectiveShadowRoots
      );

      if (composed) {
        return getDOMRangeSelectionPoints(
          composed,
          isComposedSelectionBackward(selection)
        );
      }
      if (
        tree.nodeType === tree.DOCUMENT_FRAGMENT_NODE &&
        readsSelectionAsHost(tree)
      ) {
        return null;
      }
    }
  }

  return readDOMSelectionPoints(selection);
};

/**
 * Reads a cloned live `Range` from `selection` without retargeting Shadow DOM
 * selections to their shadow host or throwing when `getRangeAt` is absent.
 * Returns `null` for cross-tree composed ranges (use `readComposedSelectionRange`
 * or `readShadowAwareDOMSelectionPoints` for cross-tree static endpoints).
 */
export const readShadowAwareDOMSelectionRange = (
  scope: Document | Element | ShadowRoot,
  selection: Selection | null,
  shadowRoots?: readonly ShadowRoot[]
): Range | null => {
  if (!selection) return null;

  const tree = scope.getRootNode() as Document | ShadowRoot;
  const effectiveShadowRoots = collectEffectiveShadowRoots(scope, shadowRoots);

  if (effectiveShadowRoots.length > 0) {
    const composed = readComposedSelectionRange(
      scope,
      selection,
      effectiveShadowRoots
    );

    if (composed) return toLiveDOMRange(tree, composed);
    if (
      tree.nodeType === tree.DOCUMENT_FRAGMENT_NODE &&
      readsSelectionAsHost(tree)
    ) {
      return null;
    }
  }

  if (selection.rangeCount === 0) return null;

  try {
    return readDOMSelectionRange(selection);
  } catch {
    return null;
  }
};

const readTableSelectionRange = (
  tree: Document | ShadowRoot,
  selection: Selection,
  expandedOnly = false
): Range | null => {
  const range = readShadowAwareDOMSelectionRange(tree, selection);

  return range && (!expandedOnly || !range.collapsed) ? range : null;
};

const collectVisibleCells = (
  range: Range,
  candidates: Iterable<Element>
): HTMLElement[] => {
  const cells: HTMLElement[] = [];

  for (const cell of candidates) {
    if (
      isDOMHTMLElement(cell) &&
      range.intersectsNode(cell) &&
      cell.getClientRects().length > 0
    ) {
      cells.push(cell);
    }
  }

  return cells;
};

const collectIntersectingTableCells = (range: Range): HTMLElement[] => {
  if (
    range.collapsed ||
    !range.startContainer ||
    !range.endContainer ||
    !range.commonAncestorContainer
  ) {
    return [];
  }

  const startCell =
    closestElement(range.startContainer)?.closest('td,th') ?? null;
  const endCell = closestElement(range.endContainer)?.closest('td,th') ?? null;

  if (startCell && startCell === endCell) return [];

  const ancestor = closestElement(range.commonAncestorContainer);

  if (
    !ancestor ||
    (!startCell && !endCell && !ancestor.querySelector('td,th'))
  ) {
    return [];
  }

  if (startCell && endCell) {
    const startTable = startCell.closest('table');

    if (
      startTable &&
      startTable === endCell.closest('table') &&
      !startTable.querySelector('table')
    ) {
      const startRow = startCell.parentElement as HTMLTableRowElement | null;
      const endRow = endCell.parentElement as HTMLTableRowElement | null;

      if (
        startRow &&
        endRow &&
        typeof startRow.rowIndex === 'number' &&
        typeof endRow.rowIndex === 'number' &&
        startRow.rowIndex >= 0 &&
        endRow.rowIndex >= 0
      ) {
        const firstRow = Math.min(startRow.rowIndex, endRow.rowIndex);
        const lastRow = Math.max(startRow.rowIndex, endRow.rowIndex);
        const cells: HTMLElement[] = [];

        for (let r = firstRow; r <= lastRow; r++) {
          const row = startTable.rows[r];

          if (row) cells.push(...collectVisibleCells(range, row.cells));
        }

        return cells;
      }
    }
  }

  return collectVisibleCells(range, ancestor.querySelectorAll('td,th'));
};

// WebKit caches selection paint on RenderTableCell boxes until the next paint
// frame; if DOM text inside those cells is cleared in the same frame that the
// selection collapses, the cells keep stale highlight blocks across later
// clicks until their RenderTableCell renderers are recreated.
const flushWebKitTableCellSelectionPaint = (cells: readonly HTMLElement[]) => {
  const saved = cells.map(
    (cell) =>
      [
        cell,
        cell.hasAttribute('style'),
        cell.style.getPropertyValue('display'),
        cell.style.getPropertyPriority('display'),
      ] as const
  );

  try {
    for (const [cell] of saved) {
      cell.style.setProperty('display', 'block', 'important');
    }

    cells[0]?.getBoundingClientRect();
  } finally {
    for (const [cell, hadStyleAttribute, value, priority] of saved) {
      if (value) {
        cell.style.setProperty('display', value, priority);
      } else {
        cell.style.removeProperty('display');
        if (!hadStyleAttribute && cell.getAttribute('style') === '') {
          cell.removeAttribute('style');
        }
      }
    }
  }
};

export const readDOMSelectionPoints = (
  selection: Selection
): DOMSelectionPoints | null => {
  const { anchorNode, focusNode } = selection;

  return selection.rangeCount > 0 && anchorNode && focusNode
    ? {
        anchor: [anchorNode, selection.anchorOffset],
        focus: [focusNode, selection.focusOffset],
      }
    : null;
};

const sameDOMPoint = (
  [node, offset]: DOMPoint,
  [otherNode, otherOffset]: DOMPoint
) => node === otherNode && offset === otherOffset;

export const sameDOMSelectionPoints = (
  points: DOMSelectionPoints | null,
  other: DOMSelectionPoints | null
) =>
  points === null || other === null
    ? points === other
    : sameDOMPoint(points.anchor, other.anchor) &&
      sameDOMPoint(points.focus, other.focus);

export const readDOMSelectionRecord = (tree: Document | ShadowRoot) =>
  RECORDS.get(tree) ?? null;

export const isDOMSelectionWriteEcho = (
  tree: Document | ShadowRoot,
  points: DOMSelectionPoints
) => {
  const record = RECORDS.get(tree);

  return (
    record?.source === 'write' && sameDOMSelectionPoints(points, record.points)
  );
};

export const recordDOMSelection = (
  tree: Document | ShadowRoot,
  points: DOMSelectionPoints,
  source: 'judged' | 'moved'
) => {
  RECORDS.set(tree, { points, source });
  UNPLACED_WRITES.delete(tree);
};

export const forgetDOMSelectionRecord = (tree: Document | ShadowRoot) => {
  RECORDS.delete(tree);
  UNPLACED_WRITES.delete(tree);
};

const touches = (container: Node, points?: DOMSelectionPoints | null) =>
  !!points &&
  (containsShadowAware(container, points.anchor[0]) ||
    containsShadowAware(container, points.focus[0]));

export const forgetDOMSelectionRecordWithin = (
  tree: Document | ShadowRoot,
  container: Node
) => {
  if (touches(container, RECORDS.get(tree)?.points)) RECORDS.delete(tree);
  if (touches(container, UNPLACED_WRITES.get(tree))) {
    UNPLACED_WRITES.delete(tree);
  }
};

export const getDOMRangeSelectionPoints = (
  range: AbstractRange,
  backward = false
): DOMSelectionPoints => {
  const start: DOMPoint = [range.startContainer, range.startOffset];
  const end: DOMPoint = [range.endContainer, range.endOffset];

  return backward
    ? { anchor: end, focus: start }
    : { anchor: start, focus: end };
};

export const readsSelectionAsHost = (tree: Document | ShadowRoot) =>
  tree.nodeType === tree.DOCUMENT_FRAGMENT_NODE && isWebKitDOMHost(tree);

/**
 * Write `points` as `tree`'s selection, keeping their direction, or clear its
 * ranges for null, and record what the tree then shows, or the points written
 * where the tree reads its selection as its host. A selection that already
 * shows them is left alone, and so is the record, unless WebKit got them from
 * a write while their anchor had no layout box, neither the user nor a write
 * of other points has come since, and the anchor has one now.
 */
export const changeDOMSelection = (
  tree: Document | ShadowRoot,
  points: DOMSelectionPoints | null,
  beforeChange?: () => void,
  canCommit?: () => boolean
): boolean => {
  const selection = getSelection(tree);

  if (!selection) return false;

  const rewritesUnplaced =
    points !== null &&
    sameDOMSelectionPoints(UNPLACED_WRITES.get(tree) ?? null, points);

  if (!rewritesUnplaced) UNPLACED_WRITES.delete(tree);
  const isShadowTree = tree.nodeType === tree.DOCUMENT_FRAGMENT_NODE;
  const preserveShadowClear = points === null && isShadowTree && !!canCommit;
  const initialComposed = isShadowTree
    ? readComposedSelectionRange(tree, selection)
    : null;
  const currentPoints = isShadowTree
    ? initialComposed
      ? getDOMRangeSelectionPoints(
          initialComposed,
          isComposedSelectionBackward(selection)
        )
      : readsSelectionAsHost(tree)
        ? null
        : readDOMSelectionPoints(selection)
    : readDOMSelectionPoints(selection);
  const canSkipSameSelection =
    !isShadowTree ||
    points === null ||
    RECORDS.get(tree)?.source === 'write' ||
    (!readsSelectionAsHost(tree) && readDOMSelectionPoints(selection) !== null);

  if (
    !preserveShadowClear &&
    canSkipSameSelection &&
    sameDOMSelectionPoints(currentPoints, points) &&
    (points !== null || selection.rangeCount === 0) &&
    !(rewritesUnplaced && hasLayoutBox(points.anchor))
  ) {
    return true;
  }
  beforeChange?.();
  if (canCommit && !canCommit()) return false;

  let previousRange: Range | null = null;

  if (hasDOMHostQuirk(tree, 'webkit-table-cell-selection-paint')) {
    if (isShadowTree) {
      const range = initialComposed
        ? toLiveDOMRange(tree, initialComposed)
        : readsSelectionAsHost(tree)
          ? null
          : selection.rangeCount > 0
            ? (() => {
                try {
                  return readDOMSelectionRange(selection);
                } catch {
                  return null;
                }
              })()
            : null;

      previousRange = range && !range.collapsed ? range : null;
    } else {
      previousRange = readTableSelectionRange(tree, selection, true);
    }
  }
  const previousTableCells = previousRange
    ? collectIntersectingTableCells(previousRange)
    : [];

  if (points) {
    selection.setBaseAndExtent(
      points.anchor[0],
      points.anchor[1],
      points.focus[0],
      points.focus[1]
    );
  } else {
    selection.removeAllRanges();
  }

  if (previousTableCells.length > 0) {
    const nextRange =
      points !== null && !sameDOMPoint(points.anchor, points.focus)
        ? readTableSelectionRange(tree, selection)
        : null;
    const cellsToFlush = nextRange
      ? previousTableCells.filter((cell) => !nextRange.intersectsNode(cell))
      : previousTableCells;

    if (cellsToFlush.length > 0) {
      flushWebKitTableCellSelectionPaint(cellsToFlush);

      if (!readsSelectionAsHost(tree)) {
        if (
          points &&
          !sameDOMSelectionPoints(readDOMSelectionPoints(selection), points)
        ) {
          selection.setBaseAndExtent(
            points.anchor[0],
            points.anchor[1],
            points.focus[0],
            points.focus[1]
          );
        } else if (!points && selection.rangeCount > 0) {
          selection.removeAllRanges();
        }
      }
    }
  }

  if (
    points &&
    hasDOMHostQuirk(tree, 'unrendered-caret-needs-rewrite') &&
    !hasLayoutBox(points.anchor)
  ) {
    UNPLACED_WRITES.set(tree, points);
  } else {
    UNPLACED_WRITES.delete(tree);
  }

  const writtenPoints =
    points !== null && isShadowTree && !readsSelectionAsHost(tree)
      ? readShadowAwareDOMSelectionPoints(tree, selection)
      : readDOMSelectionPoints(selection);

  RECORDS.set(tree, {
    points:
      readsSelectionAsHost(tree) ||
      (tree.nodeType === tree.DOCUMENT_FRAGMENT_NODE &&
        points !== null &&
        !writtenPoints)
        ? points
        : writtenPoints,
    source: 'write',
  });

  return true;
};

/** A copy of `selection`'s range at `index`, safe to keep or change. */
export const readDOMSelectionRange = (selection: Selection, index = 0) =>
  selection.getRangeAt(index).cloneRange();
