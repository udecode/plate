import { getNodeAt } from './clone';
import type { Editor } from './editor';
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
  if (fn !== undefined) {
    return Boolean(
      draft.hasInterceptors &&
      draft.txHandle.nodes !== undefined &&
      !draft.activeBagFns?.has(fn)
    );
  }
  return Boolean(
    draft.hasInterceptors ||
    (draft.basePushStep !== undefined &&
      draft.txHandle.pushStep !== draft.basePushStep)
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

/** Returns true when `target` is a transaction handle rather than an editor. */
export const isTransactionTarget = (
  target: Editor | Transaction
): target is Transaction =>
  typeof (target as Transaction).setNodeProps === 'function';

/** Resolves the owning editor from either an editor or a transaction handle. */
export const resolveEditorFromTarget = (
  target: Editor | Transaction
): Editor =>
  isTransactionTarget(target)
    ? ((target as unknown as Record<symbol, Editor | undefined>)[
        TX_SURFACE_EDITOR
      ] ?? (getTxDraft(target).params.editor as Editor))
    : target;

/** Runs a block update inside an existing transaction or a new editor transaction. */
export function runBlockUpdate(
  target: Editor | Transaction,
  fn: (tx: Transaction, editor: Editor) => boolean
): boolean {
  if (isTransactionTarget(target)) {
    return fn(target, getTxDraft(target).params.editor as Editor);
  }
  if (target.state.readOnly) return false;
  let res = false;
  let wrote = false;
  let activeDraft: TxDraft | undefined;
  const commit = target.tx((tx) => {
    activeDraft = getTxDraft(tx);
    res = fn(tx, target);
    wrote = tx.steps.length > 0;
  });
  return commit !== null || !wrote || activeDraft?.sealed === false
    ? res
    : false;
}
