import { pathCompare } from '../clone';
import { collectNodeText } from '../node-query';
import { type Reader, readStateOf } from '../reader';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { isRangeLike, orderRangePoints } from '../tx-delete';
import { isElementNode, isTextNode, type Path, type Selection } from '../types';
import { childrenGet, nodeGet, nodesEntries } from './nodes';

/** Returns the visible plain text at `at` (path, range/selection, or whole root) from `reader`. */
export function textString(
  reader: Reader,
  at?: Path | Selection,
  root?: string
): string {
  const state = readStateOf(reader);
  if (state.destroyed) return '';
  if (Array.isArray(at)) {
    if (!at.length) {
      return childrenGet(reader, root)
        .filter(
          (n) =>
            !isElementNode(n) || !(n.childRoots && state.schema.isVoid(n.type))
        )
        .map(collectNodeText)
        .join('');
    }
    const n = nodeGet(reader, at, root);
    return n ? collectNodeText(n) : '';
  }
  if (isRangeLike(at)) {
    const r = root ?? explicitRootOf(at) ?? trySelectionRoot(at);
    const [start, end] = orderRangePoints(at.anchor, at.focus);
    if (pathCompare(start.path, end.path) === 0) {
      const leaf = nodeGet(reader, start.path, r);
      return isTextNode(leaf) ? leaf.text.slice(start.offset, end.offset) : '';
    }
    let out = '';
    for (const [node, path] of nodesEntries(reader, { root: r })) {
      if (!isTextNode(node)) continue;
      const from = pathCompare(path, start.path);
      const to = pathCompare(path, end.path);
      if (from >= 0 && to <= 0) {
        out += node.text.slice(
          from === 0 ? start.offset : 0,
          to === 0 ? end.offset : node.text.length
        );
      }
    }
    return out;
  }
  return childrenGet(reader, root).map(collectNodeText).join('\n');
}
