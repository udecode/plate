import { pathCompare } from '../clone';
import { isObj, isNumber, isString } from '../plugin-utils';
import { explicitRootOf, resolveSelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { isRangeExpanded, orderRangePoints } from '../tx-delete';
import {
  isSetContentRoot,
  assertOpen,
  getNode,
  findEdgeTextPoint,
  pushStep,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { normalizeSelectionInput, optRoot } from '../tx-utils';
import {
  type ElementNode,
  type Path,
  type Point,
  type Selection,
  isElementNode,
  isTextNode,
} from '../types';
import { adjacentVoidBlock, deletion } from './delete';
import { findNodeAcrossRoots, enclosingBlock } from './nodes';

export function isNonEditableElement(draft: TxDraft, type: string) {
  const activeKit = draft.params.kit;
  const behavior = activeKit.schema.getElementBehavior?.(type);
  if (
    behavior &&
    (!behavior.selectable || behavior.readOnly || behavior.void)
  ) {
    return true;
  }
  for (const entry of activeKit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema as
      | {
          readonly elements?: Record<
            string,
            { readonly readOnly?: boolean; readonly selectable?: boolean }
          >;
        }
      | undefined;
    const elSpec =
      rawSchema?.elements && Object.hasOwn(rawSchema.elements, type)
        ? rawSchema.elements[type]
        : undefined;
    if (elSpec?.selectable === false || elSpec?.readOnly === true) {
      return true;
    }
  }
  return false;
}

export const getSelectionRoot = (
  draft: TxDraft,
  sel: Selection | null
): string | undefined => {
  if (!sel || sel.kind === 'record') return undefined;
  const explicit = explicitRootOf(sel);
  if (explicit !== undefined) return normalizeRoot(explicit);
  if (sel.kind === 'text') {
    return normalizeRoot(resolveSelectionRoot(sel));
  }
  return undefined;
};

const getSelectionMember = (
  draft: TxDraft,
  sel: Selection | null
): number | null => {
  if (!sel) return null;
  if (sel.kind === 'node') {
    const slot = sel.paths[0]?.[0];
    return slot !== undefined && sel.paths.every((p) => p[0] === slot)
      ? slot
      : null;
  }
  if (sel.kind === 'grid') {
    return sel.tablePath[0] ?? null;
  }
  if (sel.kind === 'multi-range') {
    const slot = sel.ranges[0]?.anchor.path[0];
    return slot !== undefined &&
      sel.ranges.every(
        (r) => r.anchor.path[0] === slot && r.focus.path[0] === slot
      )
      ? slot
      : null;
  }
  if (sel.kind === 'record') return null;
  const anchorSlot = sel.anchor.path[0];
  const focusSlot = sel.focus.path[0];
  return anchorSlot !== undefined && anchorSlot === focusSlot
    ? anchorSlot
    : null;
};

const clampRangeToSetMember = (
  draft: TxDraft,
  rootName: string,
  anchor: Point,
  focus: Point,
  slot: number
): { readonly anchor: Point; readonly focus: Point } | null => {
  const start = findEdgeTextPoint(draft, [slot], false, rootName);
  const end = findEdgeTextPoint(draft, [slot], true, rootName);
  if (!start || !end) return null;
  const clampPoint = (pt: Point): Point => {
    const at = pt.path[0] ?? slot;
    if (at === slot) return pt;
    const edge = at < slot ? start : end;
    return {
      offset: edge.offset,
      path: edge.path,
      ...optRoot(pt.root),
    };
  };
  return {
    anchor: clampPoint(anchor),
    focus: clampPoint(focus),
  };
};

const settleSetRootSelection = (
  draft: TxDraft,
  next: Selection | null,
  prev: Selection | null
): Selection | null => {
  if (!next || next.kind === 'record') return next;
  const nextRoot = getSelectionRoot(draft, next);
  if (!nextRoot || !isSetContentRoot(draft, nextRoot)) return next;
  const prevMember =
    getSelectionRoot(draft, prev) === nextRoot
      ? getSelectionMember(draft, prev)
      : null;

  if (next.kind === 'node') {
    if (next.paths.length === 0 || next.paths.every((p) => p.length === 1)) {
      return next;
    }
    const slots = new Set(
      next.paths
        .map((p) => p[0])
        .filter((slot): slot is number => slot !== undefined)
    );
    if (slots.size <= 1) return next;
    const keep =
      prevMember !== null && slots.has(prevMember)
        ? prevMember
        : (next.anchorPath?.[0] ?? next.paths[0][0]);
    const paths = next.paths.filter((p) => p[0] === keep);
    if (paths.length === 0) return prev;
    return {
      ...next,
      anchorPath:
        next.anchorPath && next.anchorPath[0] === keep
          ? next.anchorPath
          : paths[0],
      focusPath:
        next.focusPath && next.focusPath[0] === keep
          ? next.focusPath
          : (paths.at(-1) ?? paths[0]),
      mode: paths.length === 1 ? next.mode : 'block',
      paths,
    };
  }

  if (next.kind === 'grid') return next;
  const primary = next.kind === 'multi-range' ? next.ranges[0] : next;
  if (!primary) return next;
  const anchorSlot = primary.anchor.path[0];
  const focusSlot = primary.focus.path[0];
  if (
    next.kind === 'text' &&
    (anchorSlot === undefined ||
      focusSlot === undefined ||
      anchorSlot === focusSlot)
  ) {
    return next;
  }
  const keep =
    prevMember !== null &&
    anchorSlot !== undefined &&
    focusSlot !== undefined &&
    prevMember >= Math.min(anchorSlot, focusSlot) &&
    prevMember <= Math.max(anchorSlot, focusSlot)
      ? prevMember
      : (anchorSlot ?? 0);
  if (next.kind === 'multi-range') {
    const ranges = [];
    for (const range of next.ranges) {
      const clamped = clampRangeToSetMember(
        draft,
        nextRoot,
        range.anchor,
        range.focus,
        keep
      );
      if (clamped) ranges.push(clamped);
    }
    if (ranges.length) return { ...next, ranges };
  } else {
    const clamped = clampRangeToSetMember(
      draft,
      nextRoot,
      next.anchor,
      next.focus,
      keep
    );
    if (clamped) return { ...next, ...clamped };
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

const resolvePathSelection = (draft: TxDraft, path: Path): Selection | null => {
  const anchor = findEdgeTextPoint(draft, path, false);
  const focus = anchor && findEdgeTextPoint(draft, path, true);
  return anchor && focus ? { anchor, focus, kind: 'text' } : null;
};

export const setSelection = (draft: TxDraft, selection: Selection | null) => {
  assertOpen(draft);
  const prev = draft.curSel;
  const resolvedInput = Array.isArray(selection)
    ? resolvePathSelection(draft, selection)
    : selection;
  const next = settleSetRootSelection(
    draft,
    normalizeSelectionInput(resolvedInput),
    prev
  );
  draft.curStoredMarks = null;
  pushStep(draft, { kind: 'setSelection', next, prev });
};

export const setCollapsedSelection = (
  draft: TxDraft,
  pt: Point,
  root?: string
): void => {
  setSelection(draft, {
    anchor: pt,
    focus: pt,
    kind: 'text',
    ...optRoot(root),
  });
};

export const selectEdge = (
  draft: TxDraft,
  path: Path,
  root?: string,
  last = true
): void => {
  const point = findEdgeTextPoint(draft, path, last, root);
  if (point) setCollapsedSelection(draft, point, root);
};

export const selectionCollapse = (
  tx: Transaction,
  opts?: {
    readonly edge?: 'anchor' | 'end' | 'focus' | 'start';
  }
) => {
  const draft = getTxDraft(tx);
  if (!draft.curSel || draft.curSel.kind !== 'text') return;
  const edge = opts?.edge;
  const [startPt, endPt] = orderRangePoints(
    draft.curSel.anchor,
    draft.curSel.focus
  );
  setCollapsedSelection(
    draft,
    edge === 'focus'
      ? draft.curSel.focus
      : edge === 'start'
        ? startPt
        : edge === 'end'
          ? endPt
          : draft.curSel.anchor,
    draft.curSel.root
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
  if (!draft.curSel || draft.curSel.kind !== 'text') return;
  const selRoot = draft.curSel.root;
  const reverse = Boolean(opts?.reverse);
  const steps = Math.max(0, opts?.distance ?? 1);
  const unit = opts?.unit ?? 'character';
  if (
    unit === 'line' &&
    reverse &&
    steps === 1 &&
    !opts?.edge &&
    !isRangeExpanded(draft.curSel.anchor, draft.curSel.focus)
  ) {
    const previous = adjacentVoidBlock(draft, draft.curSel.focus, selRoot);
    if (previous) {
      setCollapsedSelection(draft, previous, selRoot);
      return;
    }
  }
  let crossedInlineAtom = false;
  const isSkippedElement = (el: ElementNode): boolean => {
    const behavior = draft.activeSchema.getElementBehavior(el.type);
    if (behavior.inline && behavior.void && !behavior.selectable) {
      crossedInlineAtom = true;
    }
    if (behavior.markableVoid) {
      return !behavior.selectable || behavior.readOnly;
    }
    if (isNonEditableElement(draft, el.type)) return true;
    return !behavior.selectable || behavior.readOnly || behavior.void;
  };
  const movePt = (pt: Point): Point => {
    let cur: Point = { offset: pt.offset, path: pt.path };
    for (let s = 0; s < steps; s += 1) {
      const leaf = getNode(draft, cur.path, selRoot);
      if (!isTextNode(leaf)) break;
      if (reverse ? cur.offset > 0 : cur.offset < leaf.text.length) {
        cur = {
          offset: cur.offset + (reverse ? -1 : 1),
          path: cur.path,
        };
        continue;
      }
      crossedInlineAtom = false;
      const adjacent = deletion(draft).findAdjacentTextLeaf(
        cur.path,
        reverse,
        selRoot,
        isSkippedElement
      );
      if (!adjacent) break;
      const [nextLeaf, path] = adjacent;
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
    anchor:
      opts?.edge === 'focus'
        ? draft.curSel.anchor
        : movePt(draft.curSel.anchor),
    focus:
      opts?.edge === 'anchor' ? draft.curSel.focus : movePt(draft.curSel.focus),
    kind: 'text',
    ...optRoot(draft.curSel.root),
  });
};

export const selectionNodeMode = (tx: Transaction) => {
  const draft = getTxDraft(tx);
  return draft.curSel?.kind === 'node' ? (draft.curSel.mode ?? 'block') : null;
};

export const selectionSelect = (tx: Transaction, selection: Selection | null) =>
  tx.setSelection(selection);

export const selectionSet = (tx: Transaction, selection: Selection | null) =>
  tx.setSelection(selection);

export const selectionSetNodes = (
  tx: Transaction,
  targets: readonly any[],
  opts?: Readonly<Record<string, unknown>>
) => {
  const draft = getTxDraft(tx);
  let resolvedRoot = normalizeRoot(explicitRootOf(opts));
  const resolveSelectedPath = (item: unknown): Path | null => {
    if (Array.isArray(item)) return item;
    let hit;
    if (isString(item) || isNumber(item)) {
      const key = String(item);
      const { getNodeKey } = draft.params;
      hit =
        (getNodeKey !== undefined
          ? findNodeAcrossRoots(
              draft,
              (n) => String(getNodeKey(n)) === key,
              resolvedRoot
            )
          : null) ??
        findNodeAcrossRoots(
          draft,
          (n) => isElementNode(n) && n.id === key,
          resolvedRoot
        );
    } else if (isObj(item)) {
      hit = findNodeAcrossRoots(draft, (n) => n === item, resolvedRoot);
    }
    resolvedRoot ??= hit?.root;
    return hit?.path ?? null;
  };
  const paths: Path[] = [];
  for (const item of targets ?? []) {
    const p = resolveSelectedPath(item);
    if (p) paths.push(p);
  }
  if (paths.length === 0) {
    tx.setSelection(null);
    return;
  }
  const mode = isString(opts?.mode) ? opts.mode : 'block';
  const anchorPath = resolveSelectedPath(opts?.anchor) ?? paths[0];
  const focusPath = resolveSelectedPath(opts?.focus) ?? paths.at(-1);
  tx.setSelection({
    anchorPath,
    focusPath,
    kind: 'node',
    mode,
    paths,
    ...optRoot(resolvedRoot),
  });
};
