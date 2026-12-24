import { getNodeAt } from './clone';
import type { Editor } from './editor-types';
import type { RawPath, RawPoint } from './scope-coords';
import { normalizeRoot } from './step-validate';
import type { Transaction, TxDraft } from './tx-types';
import { readRootSafe } from './tx-utils';
import type { Descendant, Path } from './types';

export const TX_DRAFT = Symbol('draft');

export const TX_SURFACE_EDITOR =
  /*#__PURE__*/
  Symbol('platejs.txSurfaceEditor');

export const NOT_INTERCEPTED = Symbol('notIntercepted');

/** Returns the internal mutable draft behind a transaction handle. Restricted to core verbs, queries, authored, history, and sync. */
export function getTxDraft(tx: Transaction): TxDraft {
  return (tx as Transaction & { [TX_DRAFT]: TxDraft })[TX_DRAFT];
}

/** Registers a composable interceptor for a core transaction verb on `tx`. Returns a disposer that removes it. */
export function interceptTxVerb<TFn extends (...args: any[]) => any>(
  tx: Transaction,
  verb: TFn,
  wrapper: (next: TFn, ...args: Parameters<TFn>) => ReturnType<TFn>
): () => void {
  const draft = getTxDraft(tx);
  draft.hasInterceptors = true;
  let map = draft.verbInterceptors;
  if (!map) {
    map = new Map();
    draft.verbInterceptors = map;
  }
  let list = map.get(verb);
  if (!list) {
    list = [];
    map.set(verb, list);
  }
  list.push(wrapper);
  return () => {
    const cur = draft.verbInterceptors?.get(verb);
    if (!cur) return;
    const idx = cur.lastIndexOf(wrapper);
    if (idx !== -1) cur.splice(idx, 1);
  };
}

/** Runs the topmost active verb interceptor for `verb`, or returns `NOT_INTERCEPTED`. */
export function runVerbInterceptor(
  draft: TxDraft,
  verb: (...args: any[]) => unknown,
  args: readonly unknown[]
): unknown {
  const list = draft.verbInterceptors?.get(verb);
  if (!list || !list.length) return NOT_INTERCEPTED;
  let depthMap = draft.verbInterceptorDepth;
  if (!depthMap) {
    depthMap = new Map();
    draft.verbInterceptorDepth = depthMap;
  }
  const prevIdx = depthMap.has(verb)
    ? (depthMap.get(verb) as number)
    : list.length;
  const nextIdx = prevIdx - 1;
  if (nextIdx < 0) return NOT_INTERCEPTED;
  depthMap.set(verb, nextIdx);
  const nextFn = (...nextArgs: unknown[]) => verb(...nextArgs);
  try {
    return list[nextIdx](nextFn, ...args);
  } finally {
    if (prevIdx === list.length) depthMap.delete(verb);
    else depthMap.set(verb, prevIdx);
  }
}

/** Returns true when a capability (such as Authored preview/suggest or Details) has intercepted the raw transaction handle. */
export function isTxIntercepted(draft: TxDraft, fn?: unknown): boolean {
  if (fn !== undefined) {
    const key = fn as (...args: any[]) => unknown;
    const list = draft.verbInterceptors?.get(key);
    if (!list?.length) return false;
    const prevIdx = draft.verbInterceptorDepth?.has(key)
      ? (draft.verbInterceptorDepth.get(key) as number)
      : list.length;
    return prevIdx > 0;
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
