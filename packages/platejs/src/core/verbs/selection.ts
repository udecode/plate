import { stepTextPoint } from '../node-query';
import { isString } from '../plugin-utils';
import {
  getTxScope,
  mintRawPath,
  resolveScopeSelection,
} from '../scope-coords';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getNodeAtDoc } from '../steps';
import {
  findAdjacentTextLeaf,
  isRangeExpanded,
  orderRangePoints,
} from '../tx-delete';
import { getTxDraft, isTxIntercepted } from '../tx-internal';
import {
  isNonEditableElement,
  setCollapsedSelection,
  setSelection,
} from '../tx-selection';
import type { Transaction } from '../tx-types';
import { optRoot } from '../tx-utils';
import type { ElementNode, Path, Point, Selection } from '../types';
import { adjacentVoidBlock } from './delete';
import { enclosingBlock, resolveLocationPath } from './resolve';

export { getSelectionRoot, settleSetRootSelection } from '../tx-selection';

const commitSel = (
  draft: import('../tx-types').TxDraft,
  next: Selection | null
) => {
  if (isTxIntercepted(draft)) draft.txHandle.setSelection(next);
  else setSelection(draft, next);
};

/** Collapses the current text selection to its start or end edge in a transaction. */
export const selectionCollapse = (
  tx: Transaction,
  opts?: { readonly edge?: 'anchor' | 'end' | 'focus' | 'start' }
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (scope?.isProjected && !scope.getViewSelection()) return;
  const sel = draft.curSel;
  if (sel?.kind !== 'text') return;
  const edge = opts?.edge;
  const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
  const pt =
    edge === 'focus'
      ? sel.focus
      : edge === 'start'
        ? startPt
        : edge === 'end'
          ? endPt
          : sel.anchor;
  commitSel(draft, {
    anchor: pt,
    focus: pt,
    kind: 'text',
    ...optRoot(sel.root),
  });
};

/** Moves the current selection by character, word, line, or offset in a transaction. */
export const selectionMove = (
  tx: Transaction,
  opts?: {
    readonly distance?: number;
    readonly edge?: 'anchor' | 'focus';
    readonly reverse?: boolean;
    readonly unit?: 'character' | 'line' | 'offset' | 'word';
  }
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (scope?.isProjected && !scope.getViewSelection()) return;
  const sel = draft.curSel;
  if (sel?.kind !== 'text') return;
  const selRoot = sel.root;
  const reverse = Boolean(opts?.reverse);
  const steps = Math.max(0, opts?.distance ?? 1);
  const unit = opts?.unit ?? 'character';
  if (
    unit === 'line' &&
    reverse &&
    steps === 1 &&
    !opts?.edge &&
    !isRangeExpanded(sel.anchor, sel.focus)
  ) {
    const previous = adjacentVoidBlock(draft, sel.focus, selRoot);
    if (previous) {
      setCollapsedSelection(draft, previous, selRoot);
      return;
    }
  }
  let crossedInlineAtom = false;
  const isSkipped = (el: ElementNode): boolean => {
    const b = draft.activeSchema.getElementBehavior(el.type);
    if (b.inline && b.void && !b.selectable) crossedInlineAtom = true;
    return b.markableVoid
      ? !b.selectable || b.readOnly
      : isNonEditableElement(draft, el.type) ||
          !b.selectable ||
          b.readOnly ||
          b.void;
  };
  const movePt = (pt: Point): Point =>
    stepTextPoint(pt, steps, reverse, {
      advanceAcrossLeaves: unit !== 'offset',
      clampAtBoundary: true,
      enclosingBlock: (p) => enclosingBlock(draft, mintRawPath(p), selRoot),
      findNextLeaf: (p) => {
        crossedInlineAtom = false;
        const adj = findAdjacentTextLeaf(draft, p, reverse, selRoot, isSkipped);
        return adj ? [adj[0], adj[1], crossedInlineAtom] : null;
      },
      getNode: (p) => getNodeAtDoc(draft.curValue, p, normalizeRoot(selRoot)),
      stepOffset: (_text, off) => off + (reverse ? -1 : 1),
    }) ?? pt;
  commitSel(draft, {
    anchor: opts?.edge === 'focus' ? sel.anchor : movePt(sel.anchor),
    focus: opts?.edge === 'anchor' ? sel.focus : movePt(sel.focus),
    kind: 'text',
    ...optRoot(selRoot),
  });
};

/** Sets the active selection in a transaction. */
export const selectionSet = (
  tx: Transaction,
  selection?:
    | Selection
    | Point
    | Path
    | { readonly anchor: Point; readonly focus: Point; readonly root?: string }
    | null
) =>
  commitSel(
    getTxDraft(tx),
    resolveScopeSelection(tx, (selection ?? null) as Selection | null)
  );

/** Sets a node selection targeting one or more paths in a transaction. */
export const selectionSetNodes = (
  tx: Transaction,
  targets: readonly any[],
  opts?: Readonly<Record<string, unknown>>
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  let resolvedRoot = scope
    ? scope.resolveRoot(explicitRootOf(opts))
    : normalizeRoot(explicitRootOf(opts));
  const resolveItem = (item: unknown): Path | null => {
    if (item === undefined || item === null) return null;
    const mapped = scope?.isProjected
      ? scope.toRawAt(item, resolvedRoot)
      : item;
    const loc =
      mapped != null ? resolveLocationPath(draft, mapped, resolvedRoot) : null;
    if (!loc) return null;
    resolvedRoot ??= loc.root;
    return loc.path;
  };
  const paths = (targets ?? []).flatMap((item) => {
    const p = resolveItem(item);
    return p ? [p] : [];
  });
  commitSel(
    draft,
    paths.length
      ? {
          anchorPath: resolveItem(opts?.anchor) ?? paths[0],
          focusPath: resolveItem(opts?.focus) ?? paths.at(-1),
          kind: 'node',
          mode: isString(opts?.mode) ? opts.mode : 'block',
          paths,
          ...optRoot(resolvedRoot),
        }
      : null
  );
};
