import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
} from '../../core';
import {
  getAuthoredEntries,
  isFormatMark,
  isSafePropKey,
  readMarkBeforeValue,
} from '../node-helpers';
import type { AuthoredChangeGroup } from '../types';
import {
  firstNonEmptyString,
  getAuthoredMarkVerdictOutcome,
  getDocVerdicts,
  isPlainRecord,
  walkDocPreOrder,
} from '../verdict-helpers';

export interface CollectedInlineAuthoredEntry {
  readonly afterProps?: Readonly<Record<string, unknown>>;
  readonly authorId: string;
  readonly beforeProps?: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly groupId: string;
  readonly id: string;
  readonly kind:
    | 'delete'
    | 'end'
    | 'format'
    | 'insert'
    | 'join'
    | 'reserve'
    | 'split'
    | 'unwrap'
    | 'update'
    | 'wrap';
  readonly move?: string;
  readonly node?: Descendant;
  readonly nodeType?: string;
  readonly path: Path;
  readonly root?: string;
  readonly text?: string;
}

export const COLLECTED_INLINE_KINDS = new Set<string>([
  'delete',
  'format',
  'insert',
  'join',
  'split',
  'unwrap',
  'update',
  'wrap',
]);

export function collectAllInlineAuthored(
  doc: DocumentValue
): CollectedInlineAuthoredEntry[] {
  const verdicts = getDocVerdicts(doc.records);
  const out: CollectedInlineAuthoredEntry[] = [];
  walkDocPreOrder(doc, (node, path, root) => {
    const rawAuthored = getAuthoredEntries(node);
    for (let j = 0; j < rawAuthored.length; j += 1) {
      const entry = rawAuthored[j];
      if (getAuthoredMarkVerdictOutcome(entry, verdicts) !== null) continue;
      const { kind } = entry;
      if (typeof kind !== 'string' || !COLLECTED_INLINE_KINDS.has(kind)) {
        continue;
      }
      const authorId =
        firstNonEmptyString(entry.authorId, entry.author) ?? 'local';
      const id =
        firstNonEmptyString(entry.change, entry.id) ??
        `inline_${root ?? 'main'}_${path.join('_')}_${j}`;
      const groupId = firstNonEmptyString(entry.groupId) ?? id;
      const createdAt =
        typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
          ? entry.createdAt
          : typeof entry.at === 'number' && Number.isFinite(entry.at)
            ? entry.at
            : 0;
      let beforeProps: Record<string, unknown> | undefined;
      let afterProps: Record<string, unknown> | undefined;
      if (isFormatMark(entry)) {
        const nodeRec = node as Readonly<Record<string, unknown>>;
        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        if (typeof entry.key === 'string' && isSafeObjectKey(entry.key)) {
          const k = entry.key;
          before[k] = readMarkBeforeValue(entry, k).value;
          after[k] = isPlainRecord(entry.write)
            ? entry.write.kind === 'unset'
              ? undefined
              : entry.write.value
            : Object.hasOwn(nodeRec, k)
              ? nodeRec[k]
              : undefined;
        } else if (isPlainRecord(entry.prev)) {
          for (const k of Object.keys(entry.prev)) {
            if (!isSafePropKey(k)) continue;
            before[k] = entry.prev[k];
            after[k] = Object.hasOwn(nodeRec, k) ? nodeRec[k] : undefined;
          }
        }
        if (Object.keys(before).length > 0 || Object.keys(after).length > 0) {
          beforeProps = before;
          afterProps = after;
        }
      }
      out.push({
        ...(afterProps ? { afterProps } : {}),
        authorId,
        ...(beforeProps ? { beforeProps } : {}),
        createdAt,
        ...(isPlainRecord(entry.data) ? { data: entry.data } : {}),
        groupId,
        id,
        kind: kind as CollectedInlineAuthoredEntry['kind'],
        ...(firstNonEmptyString(entry.move)
          ? { move: entry.move as string }
          : {}),
        node,
        ...(isElementNode(node) ? { nodeType: node.type } : {}),
        path,
        ...(root !== undefined ? { root } : {}),
        ...(isTextNode(node) ? { text: node.text } : {}),
      });
    }
  });
  return out;
}

export function getBlockPlainText(node: Descendant): string {
  if (isTextNode(node)) return node.text;
  let out = '';
  for (const child of node.children) out += getBlockPlainText(child);
  return out;
}

export function groupAllAuthoredItems(
  items: ReadonlyArray<{
    readonly authorId: string;
    readonly createdAt: number;
    readonly groupId?: string;
    readonly id: string;
  }>,
  sessionVersion: number
): AuthoredChangeGroup[] {
  const buckets = new Map<
    string,
    { authorId: string; changeCount: number; createdAt: number; id: string }
  >();
  for (const s of items) {
    const groupId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
    const existing = buckets.get(groupId);
    if (existing) {
      existing.changeCount += 1;
      if (
        s.createdAt > 0 &&
        (existing.createdAt === 0 || s.createdAt < existing.createdAt)
      ) {
        existing.createdAt = s.createdAt;
      }
    } else {
      buckets.set(groupId, {
        authorId: s.authorId,
        changeCount: 1,
        createdAt: s.createdAt,
        id: groupId,
      });
    }
  }
  const rev = Math.max(1, sessionVersion);
  return [...buckets.values()].map((b) =>
    Object.freeze({
      authorId: b.authorId,
      changeCount: b.changeCount,
      createdAt: b.createdAt,
      id: b.id,
      revision: rev,
    })
  );
}
