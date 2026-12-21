import { pathCompare } from '../clone';
import { isString } from '../plugin-utils';
import { explicitRootOf, resolveSelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { isRangeExpanded, orderRangePoints } from '../tx-delete';
import {
  assertOpen,
  findEdgeTextPoint,
  getNode,
  isSetContentRoot,
  pushStep,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { normalizeSelectionInput, optRoot } from '../tx-utils';
import {
  type ElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { adjacentVoidBlock, deletion } from './delete';
import { enclosingBlock, resolveLocationPath } from './nodes';

export function isNonEditableElement(draft: TxDraft, type: string) {
  const { pluginsOrdered, schema } = draft.params.kit;
  const b = schema.getElementBehavior?.(type);
  if (b && (!b.selectable || b.readOnly || b.void)) return true;
  return pluginsOrdered.some((e) => {
    const els = (
      e.handle.spec.schema as
        | {
            elements?: Record<
              string,
              { readOnly?: boolean; selectable?: boolean }
            >;
          }
        | undefined
    )?.elements;
    const spec = els && Object.hasOwn(els, type) ? els[type] : undefined;
    return spec?.selectable === false || spec?.readOnly === true;
  });
}

export const getSelectionRoot = (
  _draft: TxDraft,
  sel: Selection | null
): string | undefined =>
  !sel || sel.kind === 'record'
    ? undefined
    : normalizeRoot(
        sel.kind === 'text' ? resolveSelectionRoot(sel) : explicitRootOf(sel)
      );

const getSelectionMember = (sel: Selection | null): number | null => {
  if (!sel || sel.kind === 'record') return null;
  if (sel.kind === 'grid') return sel.tablePath[0] ?? null;
  const slots =
    sel.kind === 'node'
      ? sel.paths.map((p) => p[0])
      : sel.kind === 'multi-range'
        ? sel.ranges.flatMap((r) => [r.anchor.path[0], r.focus.path[0]])
        : [sel.anchor.path[0], sel.focus.path[0]];
  const s = slots[0];
  return s !== undefined && slots.every((x) => x === s) ? s : null;
};

export const settleSetRootSelection = (
  draft: TxDraft,
  next: Selection | null,
  prev: Selection | null
): Selection | null => {
  if (!next || next.kind === 'record' || next.kind === 'grid') return next;
  const nextRoot = getSelectionRoot(draft, next);
  if (!nextRoot || !isSetContentRoot(draft, nextRoot)) return next;
  const prevMember =
    getSelectionRoot(draft, prev) === nextRoot
      ? getSelectionMember(prev)
      : null;

  if (next.kind === 'node') {
    if (!next.paths.length || next.paths.every((p) => p.length === 1)) {
      return next;
    }
    const slots = new Set(next.paths.map((p) => p[0]).filter((s) => s != null));
    if (slots.size <= 1) return next;
    const keep =
      prevMember !== null && slots.has(prevMember)
        ? prevMember
        : (next.anchorPath?.[0] ?? next.paths[0][0]);
    const paths = next.paths.filter((p) => p[0] === keep);
    return !paths.length
      ? prev
      : {
          ...next,
          anchorPath:
            next.anchorPath?.[0] === keep ? next.anchorPath : paths[0],
          focusPath:
            next.focusPath?.[0] === keep
              ? next.focusPath
              : (paths.at(-1) ?? paths[0]),
          mode: paths.length === 1 ? next.mode : 'block',
          paths,
        };
  }

  const primary = next.kind === 'multi-range' ? next.ranges[0] : next;
  if (!primary) return next;
  const [aSlot, fSlot] = [primary.anchor.path[0], primary.focus.path[0]];
  if (
    next.kind === 'text' &&
    (aSlot == null || fSlot == null || aSlot === fSlot)
  ) {
    return next;
  }
  const keep =
    prevMember !== null &&
    aSlot != null &&
    fSlot != null &&
    prevMember >= Math.min(aSlot, fSlot) &&
    prevMember <= Math.max(aSlot, fSlot)
      ? prevMember
      : (aSlot ?? 0);
  const start = findEdgeTextPoint(draft, [keep], false, nextRoot);
  const end = start && findEdgeTextPoint(draft, [keep], true, nextRoot);
  if (start && end) {
    const clampPt = (pt: Point): Point => {
      const at = pt.path[0] ?? keep;
      if (at === keep) return pt;
      const edge = at < keep ? start : end;
      return { offset: edge.offset, path: edge.path, ...optRoot(pt.root) };
    };
    const clampR = (r: { readonly anchor: Point; readonly focus: Point }) => ({
      anchor: clampPt(r.anchor),
      focus: clampPt(r.focus),
    });
    if (next.kind === 'multi-range') {
      const ranges = next.ranges.map(clampR);
      if (ranges.length) return { ...next, ranges };
    } else return { ...next, ...clampR(next) };
  }
  return {
    anchorPath: [keep],
    focusPath: [keep],
    kind: 'node',
    mode: 'block',
    paths: [[keep]],
    root: nextRoot,
  };
};

export const setSelection = (draft: TxDraft, selection: Selection | null) => {
  assertOpen(draft);
  const prev = draft.curSel;
  let input = selection;
  if (Array.isArray(selection)) {
    const anchor = findEdgeTextPoint(draft, selection, false);
    const focus = anchor && findEdgeTextPoint(draft, selection, true);
    input = anchor && focus ? { anchor, focus, kind: 'text' } : null;
  }
  const normalized = normalizeSelectionInput(input);
  const next =
    draft.params.kit.surfaces.editor?.settleSetRootSelection?.(
      draft,
      normalized,
      prev
    ) ?? normalized;
  draft.curStoredMarks = null;
  pushStep(draft, { kind: 'setSelection', next, prev });
};

export const setCollapsedSelection = (
  draft: TxDraft,
  pt: Point,
  root?: string
): void =>
  setSelection(draft, {
    anchor: pt,
    focus: pt,
    kind: 'text',
    ...optRoot(root),
  });

export const selectEdge = (
  draft: TxDraft,
  path: Path,
  root?: string,
  last = true
): void => {
  const pt = findEdgeTextPoint(draft, path, last, root);
  if (pt) setCollapsedSelection(draft, pt, root);
};

export const selectionCollapse = (
  tx: Transaction,
  opts?: { readonly edge?: 'anchor' | 'end' | 'focus' | 'start' }
) => {
  const draft = getTxDraft(tx);
  const sel = draft.curSel;
  if (sel?.kind !== 'text') return;
  const edge = opts?.edge;
  const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
  setCollapsedSelection(
    draft,
    edge === 'focus'
      ? sel.focus
      : edge === 'start'
        ? startPt
        : edge === 'end'
          ? endPt
          : sel.anchor,
    sel.root
  );
};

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
  const movePt = (pt: Point): Point => {
    let cur: Point = { offset: pt.offset, path: pt.path };
    for (let s = 0; s < steps; s += 1) {
      const leaf = getNode(draft, cur.path, selRoot);
      if (!isTextNode(leaf)) break;
      if (reverse ? cur.offset > 0 : cur.offset < leaf.text.length) {
        cur = { offset: cur.offset + (reverse ? -1 : 1), path: cur.path };
        continue;
      }
      crossedInlineAtom = false;
      const adj = deletion(draft).findAdjacentTextLeaf(
        cur.path,
        reverse,
        selRoot,
        isSkipped
      );
      if (!adj) break;
      const [nextLeaf, path] = adj;
      const { length } = nextLeaf.text;
      const advance =
        unit !== 'offset' &&
        !crossedInlineAtom &&
        length > 0 &&
        pathCompare(
          enclosingBlock(draft, cur.path, selRoot),
          enclosingBlock(draft, path, selRoot)
        ) === 0
          ? 1
          : 0;
      cur = { offset: reverse ? length - advance : advance, path };
    }
    return cur;
  };
  setSelection(draft, {
    anchor: opts?.edge === 'focus' ? sel.anchor : movePt(sel.anchor),
    focus: opts?.edge === 'anchor' ? sel.focus : movePt(sel.focus),
    kind: 'text',
    ...optRoot(selRoot),
  });
};

export const selectionNodeMode = (tx: Transaction) => {
  const sel = getTxDraft(tx).curSel;
  return sel?.kind === 'node' ? (sel.mode ?? 'block') : null;
};

export const selectionSet = (tx: Transaction, selection: Selection | null) =>
  tx.setSelection(selection);

export const selectionSetNodes = (
  tx: Transaction,
  targets: readonly any[],
  opts?: Readonly<Record<string, unknown>>
) => {
  const draft = getTxDraft(tx);
  let resolvedRoot = normalizeRoot(explicitRootOf(opts));
  const resolveItem = (item: unknown): Path | null => {
    const loc =
      item != null ? resolveLocationPath(draft, item, resolvedRoot) : null;
    if (!loc) return null;
    resolvedRoot ??= loc.root;
    return loc.path;
  };
  const paths = (targets ?? []).flatMap((item) => {
    const p = resolveItem(item);
    return p ? [p] : [];
  });
  tx.setSelection(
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
