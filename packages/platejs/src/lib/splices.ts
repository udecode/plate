import { span } from '../core/read';
import {
  type Doc,
  type ElementNode,
  isElementNode,
  type NodeKey,
} from '../core/types';

export { changedKeys } from '../kernel/model/query';

/** Visits just the changed branches in one side of a top-level splice. */
export function* elementsIn(
  doc: Doc,
  root?: string,
  other?: Doc,
  from = 0,
  to?: number
): Generator<readonly [NodeKey, ElementNode]> {
  if (from === to) return;
  const start = doc.point([from], 0, root);
  if (!start) return;
  const end = to === undefined ? undefined : doc.point([to], 0, root);
  const range = span(start.pos, end?.pos ?? doc.size(root), root);
  const it = doc.nodes(range)[Symbol.iterator]();
  let skip = false;
  for (let item = it.next(); !item.done; item = it.next(skip)) {
    const [key, at, node] = item.value;
    if (!isElementNode(node)) {
      skip = true;
      continue;
    }
    const shared = other?.node(key);
    skip = shared?.value === node && shared.at.root === at.root;
    if (!skip) yield [key, node];
  }
}
