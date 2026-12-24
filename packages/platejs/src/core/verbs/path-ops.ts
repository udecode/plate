import type { Transaction } from '../tx-types';
import type { Descendant, Path } from '../types';

/** Sets properties directly on the node at a concrete `Path` in a transaction. */
export const pathSetProps = (
  tx: Transaction,
  path: Path,
  props: Readonly<Record<string, unknown>>,
  root?: string
): void => {
  tx.setNodeProps(path, props, root);
};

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

/** Removes `count` child nodes at a concrete `(parentPath, index)` in a transaction. */
export const pathRemoveChildren = (
  tx: Transaction,
  parentPath: Path,
  index: number,
  count: number,
  root?: string
): void => {
  tx.removeNodes(parentPath, index, count, root);
};

/** Moves the node at concrete path `from` to concrete path `to` in a transaction. */
export const pathMoveNode = (
  tx: Transaction,
  from: Path,
  to: Path,
  root?: string
): void => {
  tx.moveNode(from, to, root);
};

/** Splits the node at concrete `path` and `position` in a transaction. */
export const pathSplitNode = (
  tx: Transaction,
  path: Path,
  position: number,
  root?: string
): void => {
  tx.splitNode(path, position, undefined, root);
};
