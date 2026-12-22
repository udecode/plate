import {
  RAW_ROOT_PATH,
  rawChild,
  type RawPath,
  type RawPoint,
  resolveScopePath,
} from './scope-coords';
import { explicitRootOf, resolveSelectionRoot } from './selection-root';
import { normalizeRoot } from './step-validate';
import {
  assertOpen,
  findEdgeTextPoint,
  isSetContentRoot,
  pushStep,
} from './tx-operations';
import type { TxDraft } from './tx-types';
import { normalizeSelectionInput, optRoot } from './tx-utils';
import type { Point, Selection } from './types';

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
  const keepPath = rawChild(RAW_ROOT_PATH, keep);
  const start = findEdgeTextPoint(draft, keepPath, false, nextRoot);
  const end = start && findEdgeTextPoint(draft, keepPath, true, nextRoot);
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
    const selPath = resolveScopePath(draft.txHandle, selection);
    const anchor = findEdgeTextPoint(draft, selPath, false);
    const focus = anchor && findEdgeTextPoint(draft, selPath, true);
    input = anchor && focus ? { anchor, focus, kind: 'text' } : null;
  }
  const normalized = normalizeSelectionInput(input);
  const settle =
    draft.params.kit.surfaces.editor?.settleSetRootSelection ??
    settleSetRootSelection;
  const next = settle(draft, normalized, prev);
  draft.curStoredMarks = null;
  pushStep(draft, { kind: 'setSelection', next, prev });
};

export const setCollapsedSelection = (
  draft: TxDraft,
  pt: RawPoint | Point,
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
  path: RawPath,
  root?: string,
  last = true
): void => {
  const pt = findEdgeTextPoint(draft, path, last, root);
  if (pt) setCollapsedSelection(draft, pt, root);
};
