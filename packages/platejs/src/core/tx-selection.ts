import { type RawPath, type RawPoint, resolveScopePath } from './scope-coords';
import { resolveSelectionRoot } from './selection-root';
import { settleSetRootSelection } from './set-root-storage';
import { normalizeRoot } from './step-validate';
import { assertOpen, findEdgeTextPoint, pushStep } from './tx-operations';
import type { TxDraft } from './tx-types';
import { normalizeSelectionInput, optRoot } from './tx-utils';
import type { Point, Selection } from './types';

export function isNonEditableElement(draft: TxDraft, type: string) {
  const b = draft.activeSchema.getElementBehavior?.(type);
  return Boolean(b && (!b.selectable || b.readOnly || b.void));
}

export const getSelectionRoot = (
  _draft: TxDraft,
  sel: Selection | null
): string | undefined =>
  !sel || sel.kind === 'record'
    ? undefined
    : normalizeRoot(resolveSelectionRoot(sel));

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
  const next = draft.activeSchema.hasContentRoots
    ? settleSetRootSelection(draft, normalized, prev)
    : normalized;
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
