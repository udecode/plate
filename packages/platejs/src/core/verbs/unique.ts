import { sameValue } from '../clone';
import { isString } from '../plugin-utils';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import type { Transaction } from '../tx-types';
import { type Descendant, isElementNode } from '../types';
import { findNodeAcrossRoots } from './nodes';

const uniqueHolder = (
  tx: Transaction,
  property: string,
  value: unknown,
  opts?: { readonly root?: string }
) => {
  const draft = getTxDraft(tx);
  if (value === undefined) return null;
  const explicitRoot = opts?.root;
  const matchesNode = (n: Descendant): boolean =>
    isElementNode(n) &&
    Object.hasOwn(n, property) &&
    sameValue((n as Readonly<Record<string, unknown>>)[property], value);

  const found = findNodeAcrossRoots(
    draft,
    matchesNode,
    normalizeRoot(explicitRoot),
    explicitRoot === 'main'
  );
  if (!found) return null;
  const key = (
    draft.params.getNodeKey
      ? draft.params.getNodeKey(found.node)
      : isElementNode(found.node) && isString(found.node.id)
        ? found.node.id
        : ''
  ) as import('../types').NodeKey;
  return Object.freeze({
    key,
    path: found.path,
    root: found.root ?? 'main',
  });
};

export function uniqueSurface(tx: Transaction) {
  return { holder: uniqueHolder.bind(null, tx) };
}
