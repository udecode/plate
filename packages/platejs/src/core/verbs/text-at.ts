import { resolveScopeRoot, resolveScopeTextPoint } from '../scope-coords';
import { deleteRawText, getTxDraft, spliceRawText } from '../tx-internal';
import type { Transaction, TxDraft } from '../tx-types';
import type { Point } from '../types';

const runAt = (
  tx: Transaction,
  point: Point & { readonly root?: string },
  root: string | undefined,
  len: number,
  fn: (
    draft: TxDraft,
    rawPt: ReturnType<typeof resolveScopeTextPoint>,
    normRoot?: string
  ) => void
) => {
  const r = root ?? point.root;
  fn(
    getTxDraft(tx),
    resolveScopeTextPoint(tx, point.path, point.offset, r, len),
    resolveScopeRoot(tx, r)
  );
};

/** Scope-aware point-based text insertion that maps `{ path, offset }` as one unit. */
export const textInsertAt = (
  tx: Transaction,
  point: Point & { readonly root?: string },
  text: string,
  root?: string
): void => {
  if (text.length) {
    runAt(tx, point, root, 0, (d, p, r) => spliceRawText(d, p, text, r));
  }
};

/** Scope-aware point-based text deletion that maps `{ path, offset }` as one unit. */
export const textDeleteAt = (
  tx: Transaction,
  point: Point & { readonly root?: string },
  length: number,
  root?: string
): void => {
  if (length > 0) {
    runAt(tx, point, root, length, (d, p, r) => deleteRawText(d, p, length, r));
  }
};
