import {
  getNodeAtDoc,
  isTextNode,
  type Point,
  type Transaction,
  textInsertAt,
} from '../../core';
import { pathInsertChildren } from '../../core/verbs/path-ops';
import { sameTextLeafMarks } from '../input-helpers';

export function insertMarkedText(
  tx: Transaction,
  pt: Point,
  text: string,
  marks: Readonly<Record<string, unknown>>,
  root?: string
): Point {
  const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
  if (!isTextNode(leaf)) return pt;
  const next = {
    ...Object.fromEntries(
      Object.entries(marks).filter(([, v]) => v !== false && v != null)
    ),
    text,
  };
  tx.setStoredMarks(null);
  if (!leaf.text || sameTextLeafMarks(leaf, next)) {
    if (!leaf.text) {
      const patch: Record<string, unknown> = { ...marks };
      for (const k in leaf) {
        if (k !== 'text' && !Object.hasOwn(marks, k)) patch[k] = undefined;
      }
      tx.setLeafMarks(pt.path, patch, root);
    }
    textInsertAt(tx, pt, text, root);
    return { path: pt.path, offset: pt.offset + text.length };
  }
  const parent = pt.path.slice(0, -1);
  const index = (pt.path.at(-1) ?? 0) + Number(pt.offset > 0);
  if (pt.offset && pt.offset < leaf.text.length) {
    tx.splitLeaf(pt.path, pt.offset, root);
  }
  pathInsertChildren(tx, parent, index, [next], root);
  return { path: [...parent, index], offset: text.length };
}
