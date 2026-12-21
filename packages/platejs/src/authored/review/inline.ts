import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
} from '../../core';
import type { AuthoredChangeGroup } from '../types';
import { isPlainRecord, readVerdictOutcomeFromMap } from '../verdict-helpers';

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

function collectInlineAuthoredEntries(
  nodes: readonly Descendant[],
  root?: string,
  prefix: readonly number[] = [],
  out: CollectedInlineAuthoredEntry[] = [],
  verdicts?: Readonly<Record<string, unknown>>
): CollectedInlineAuthoredEntry[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const path = [...prefix, i];
    const rawAuthored = (node as Record<string, unknown>).authored;
    if (Array.isArray(rawAuthored)) {
      for (let j = 0; j < rawAuthored.length; j += 1) {
        const entry = rawAuthored[j];
        if (!isPlainRecord(entry)) continue;
        if (verdicts) {
          const rawId =
            typeof entry.change === 'string' && entry.change.length > 0
              ? entry.change
              : typeof entry.id === 'string' && entry.id.length > 0
                ? entry.id
                : undefined;
          const rawGroupId =
            typeof entry.groupId === 'string' && entry.groupId.length > 0
              ? entry.groupId
              : undefined;
          if (
            (rawId && readVerdictOutcomeFromMap(verdicts, rawId) !== null) ||
            (rawGroupId &&
              readVerdictOutcomeFromMap(verdicts, rawGroupId) !== null)
          ) {
            continue;
          }
        }
        const { kind } = entry;
        if (
          kind !== 'insert' &&
          kind !== 'delete' &&
          kind !== 'format' &&
          kind !== 'update' &&
          kind !== 'split' &&
          kind !== 'join' &&
          kind !== 'wrap' &&
          kind !== 'unwrap'
        ) {
          continue;
        }
        const authorId =
          typeof entry.authorId === 'string' && entry.authorId.length > 0
            ? entry.authorId
            : typeof entry.author === 'string' && entry.author.length > 0
              ? entry.author
              : 'local';
        const id =
          typeof entry.change === 'string' && entry.change.length > 0
            ? entry.change
            : typeof entry.id === 'string' && entry.id.length > 0
              ? entry.id
              : `inline_${root ?? 'main'}_${path.join('_')}_${j}`;
        const groupId =
          typeof entry.groupId === 'string' && entry.groupId.length > 0
            ? entry.groupId
            : id;
        const createdAt =
          typeof entry.createdAt === 'number' &&
          Number.isFinite(entry.createdAt)
            ? entry.createdAt
            : typeof entry.at === 'number' && Number.isFinite(entry.at)
              ? entry.at
              : 0;
        let beforeProps: Record<string, unknown> | undefined;
        let afterProps: Record<string, unknown> | undefined;
        if (kind === 'format' || kind === 'update') {
          const nodeRec = node as Readonly<Record<string, unknown>>;
          const before: Record<string, unknown> = {};
          const after: Record<string, unknown> = {};
          if (typeof entry.key === 'string' && isSafeObjectKey(entry.key)) {
            const k = entry.key;
            before[k] = Object.hasOwn(entry, 'before')
              ? entry.before
              : isPlainRecord(entry.prev) && Object.hasOwn(entry.prev, k)
                ? entry.prev[k]
                : undefined;
            if (isPlainRecord(entry.write)) {
              after[k] =
                entry.write.kind === 'unset' ? undefined : entry.write.value;
            } else {
              after[k] = Object.hasOwn(nodeRec, k) ? nodeRec[k] : undefined;
            }
          } else if (isPlainRecord(entry.prev)) {
            for (const k of Object.keys(entry.prev)) {
              if (
                !isSafeObjectKey(k) ||
                k === 'authored' ||
                k === 'children' ||
                k === 'text'
              ) {
                continue;
              }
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
          kind,
          ...(typeof entry.move === 'string' && entry.move.length > 0
            ? { move: entry.move }
            : {}),
          node,
          ...(isElementNode(node) ? { nodeType: node.type } : {}),
          path,
          ...(root !== undefined ? { root } : {}),
          ...(isTextNode(node) ? { text: node.text } : {}),
        });
      }
    }
    if (isElementNode(node)) {
      collectInlineAuthoredEntries(node.children, root, path, out, verdicts);
    }
  }
  return out;
}

export function collectAllInlineAuthored(
  doc: DocumentValue
): CollectedInlineAuthoredEntry[] {
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts =
    rawVerdicts && typeof rawVerdicts === 'object'
      ? (rawVerdicts as Readonly<Record<string, unknown>>)
      : undefined;
  const out = collectInlineAuthoredEntries(
    doc.children,
    undefined,
    [],
    [],
    verdicts
  );
  if (doc.roots) {
    for (const rootKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootKey) || !Object.hasOwn(doc.roots, rootKey)) {
        continue;
      }
      collectInlineAuthoredEntries(
        doc.roots[rootKey],
        rootKey,
        [],
        out,
        verdicts
      );
    }
  }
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
    {
      authorId: string;
      changeCount: number;
      createdAt: number;
      id: string;
    }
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
