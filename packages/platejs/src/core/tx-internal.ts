import { getNodeAt } from './clone';
import type { RawPath, RawPoint } from './scope-coords';
import { normalizeRoot } from './step-validate';
import type { Transaction, TxDraft } from './tx-types';
import { readRootSafe } from './tx-utils';
import type { Descendant, Path } from './types';

export const TX_DRAFT = Symbol('draft');

export const TX_SURFACE_EDITOR =
  /*#__PURE__*/
  Symbol('platejs.txSurfaceEditor');

/** Returns the internal mutable draft behind a transaction handle. Restricted to core verbs, queries, authored, history, and sync. */
export function getTxDraft(tx: Transaction): TxDraft {
  return (tx as Transaction & { [TX_DRAFT]: TxDraft })[TX_DRAFT];
}

/** Returns true when a capability (such as Authored preview/suggest or Details) has intercepted the raw transaction handle. */
export function isTxIntercepted(draft: TxDraft, fn?: unknown): boolean {
  return Boolean(
    (draft.hasInterceptors ||
      (draft.basePushStep !== undefined &&
        draft.txHandle.pushStep !== draft.basePushStep)) &&
    (!fn || !draft.activeBagFns?.has(fn))
  );
}

/** Reads raw root children directly from the draft without importing step machinery. */
export function getRawChildren(
  draft: TxDraft,
  root?: string
): readonly Descendant[] {
  const norm = normalizeRoot(root);
  return norm === undefined
    ? draft.curValue.children
    : (readRootSafe(draft.curValue.roots, norm) ?? []);
}

/** Reads a raw node from the draft at an unbranded `Path` (used internally by core verbs). */
export const draftNode = (
  draft: TxDraft,
  path: Path,
  root?: string
): Descendant | null => getNodeAt(getRawChildren(draft, root), path);

/** Compiler-enforced raw text splice: accepts ONLY branded `RawPoint` minted by `core/scope*.ts`. */
export function spliceRawText(
  draft: TxDraft,
  point: RawPoint,
  insert: string,
  root?: string
): void {
  if (!insert) return;
  draft.txHandle.insertText(
    point.path,
    point.offset,
    insert,
    normalizeRoot(root ?? point.root)
  );
}

/** Compiler-enforced raw text delete: accepts ONLY branded `RawPoint` minted by `core/scope*.ts`. */
export function deleteRawText(
  draft: TxDraft,
  point: RawPoint,
  length: number,
  root?: string
): void {
  if (length <= 0) return;
  draft.txHandle.deleteText(
    point.path,
    point.offset,
    length,
    normalizeRoot(root ?? point.root)
  );
}

/** Compiler-enforced raw leaf marks update: accepts ONLY branded `RawPath`. */
export function setRawLeafMarks(
  draft: TxDraft,
  path: RawPath,
  marks: Readonly<Record<string, unknown>>,
  root?: string
): void {
  draft.txHandle.setLeafMarks(path, marks, root);
}
