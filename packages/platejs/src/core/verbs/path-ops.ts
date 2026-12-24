import type { Transaction } from '../tx-types';
import type { Descendant, Path } from '../types';

/** Inserts child nodes at a concrete `(parentPath, index)` in a transaction. */
export const pathInsertChildren = (
  tx: Transaction,
  parentPath: Path,
  index: number,
  nodes: readonly Descendant[],
  root?: string
): void => {
  tx.insertNodes(parentPath, index, nodes, root);
};
