import type { Point, Transaction } from '../../core';
import { insertTextLeaf, optRoot } from '../../core/tx-utils';

export function insertMarkedText(
  tx: Transaction,
  pt: Point,
  text: string,
  marks: Readonly<Record<string, unknown>> | null,
  root?: string
): Point {
  if (marks !== null) tx.setStoredMarks(null);
  const res = insertTextLeaf(tx, pt, text, marks, root);
  if (!res) return pt;
  tx.setSelection({
    anchor: res.point,
    focus: res.point,
    kind: 'text',
    ...optRoot(root),
  });
  if (res.keepMarks) tx.setStoredMarks(res.keepMarks);
  return res.point;
}
