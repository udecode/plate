import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { getNode, findEdgeTextPoint } from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { optRoot, parentAndIndex } from '../tx-utils';
import {
  type Descendant,
  type NodeKey,
  type Path,
  type Point,
  isTextNode,
} from '../types';
import { resolveLocationPath } from './nodes';

const siblingPoint = (
  draft: TxDraft,
  before: boolean,
  target: Path | Descendant | NodeKey | string,
  root?: string
): Point | null => {
  const loc = resolveLocationPath(draft, target, root);
  if (!loc?.path.length) return null;
  const normRoot = normalizeRoot(loc.root ?? root);
  const [parent, index] = parentAndIndex(loc.path);
  if (before && index === 0) return null;
  const path = [...parent, index + (before ? -1 : 1)];
  const node = getNode(draft, path, normRoot);
  if (isTextNode(node)) {
    return {
      offset: before ? node.text.length : 0,
      path,
      ...optRoot(normRoot || undefined),
    };
  }
  return before ? findEdgeTextPoint(draft, path, true, normRoot) : null;
};

const edgePoint = (
  draft: TxDraft,
  isLast: boolean,
  target?: Path | Descendant | import('../types').NodeKey | string,
  root?: string
): Point | null => {
  if (target === undefined) {
    const normRoot = normalizeRoot(root);
    return findEdgeTextPoint(draft, [], isLast, normRoot);
  }
  const loc = resolveLocationPath(draft, target, root);
  if (!loc) return null;
  const normRoot = normalizeRoot(loc.root ?? root);
  return findEdgeTextPoint(draft, loc.path, isLast, normRoot);
};

export const pointsAfter = (
  tx: Transaction,
  target: Path | Descendant | NodeKey | string,
  root?: string
) => siblingPoint(getTxDraft(tx), false, target, root);

export const pointsBefore = (
  tx: Transaction,
  target: Path | Descendant | NodeKey | string,
  root?: string
) => siblingPoint(getTxDraft(tx), true, target, root);

export const pointsEnd = (
  tx: Transaction,
  target?: Path | Descendant | NodeKey | string,
  root?: string
) => edgePoint(getTxDraft(tx), true, target, root);

export const pointsStart = (
  tx: Transaction,
  target?: Path | Descendant | NodeKey | string,
  root?: string
) => edgePoint(getTxDraft(tx), false, target, root);
