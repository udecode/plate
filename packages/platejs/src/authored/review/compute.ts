import { cloneValue, type DocumentValue } from '../../core';
import {
  getAuthoredEntries,
  isFormatMark,
  isSafePropKey,
  readMarkBeforeValue,
} from '../node-helpers';
import type { AuthoredMark, AuthoredReview } from '../types';
import {
  firstNonEmptyString,
  getAuthoredMarkVerdictOutcome,
  getDocVerdicts,
  isPlainRecord,
} from '../verdict-helpers';
import type { AuthoredDocIndex } from './doc-index';
import { COLLECTED_INLINE_KINDS } from './inline';

export function computeAuthoredReview(
  rawDoc: DocumentValue,
  _readDoc: DocumentValue,
  viewMode: 'accepted' | 'proposed' | 'raw',
  rawNode: unknown,
  docIndex?: AuthoredDocIndex
): AuthoredReview {
  if (!isPlainRecord(rawNode)) {
    return Object.freeze({
      accepted: Object.freeze({}),
      hidden: false,
      marks: Object.freeze([]),
    });
  }
  const cached = docIndex?.reviewCache.get(rawNode);
  if (cached) return cached;

  const marks: AuthoredMark[] = [];
  const accepted: Record<string, unknown> = {};
  let hasInlineInsert = false;
  let hasInlineDelete = false;
  let hasSettledDelete = false;
  const verdicts = getDocVerdicts(rawDoc.records);

  for (const entry of getAuthoredEntries(rawNode)) {
    if (getAuthoredMarkVerdictOutcome(entry, verdicts) !== null) continue;
    const { kind } = entry;
    if (typeof kind !== 'string' || !COLLECTED_INLINE_KINDS.has(kind)) continue;
    if (kind === 'insert') hasInlineInsert = true;
    if (kind === 'delete') {
      hasInlineDelete = true;
      if (entry.settled === true || entry.hidden === true) {
        hasSettledDelete = true;
      }
    }
    if (isFormatMark(entry)) {
      if (
        typeof entry.key === 'string' &&
        isSafePropKey(entry.key) &&
        !Object.hasOwn(accepted, entry.key)
      ) {
        const before = readMarkBeforeValue(entry, entry.key).value;
        accepted[entry.key] =
          before === undefined ? undefined : cloneValue(before);
      }
      if (isPlainRecord(entry.prev)) {
        for (const k of Object.keys(entry.prev)) {
          if (isSafePropKey(k) && !Object.hasOwn(accepted, k)) {
            accepted[k] = cloneValue(entry.prev[k]);
          }
        }
      }
    }
    const author = firstNonEmptyString(entry.author, entry.authorId) ?? 'local';
    const id = firstNonEmptyString(entry.change, entry.id);
    const entryCreatedAt =
      typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
        ? entry.createdAt
        : typeof entry.at === 'number' && Number.isFinite(entry.at)
          ? entry.at
          : undefined;
    marks.push(
      Object.freeze({
        ...(typeof entry.at === 'number' ? { at: entry.at } : {}),
        author,
        authorId: typeof entry.authorId === 'string' ? entry.authorId : author,
        ...(id ? { change: id, id } : {}),
        ...(entryCreatedAt !== undefined ? { createdAt: entryCreatedAt } : {}),
        ...(typeof entry.groupId === 'string'
          ? { groupId: entry.groupId }
          : id
            ? { groupId: id }
            : {}),
        ...(typeof entry.key === 'string' ? { key: entry.key } : {}),
        kind: kind as AuthoredMark['kind'],
        ...(typeof entry.move === 'string' ? { move: entry.move } : {}),
      })
    );
  }

  const hidden =
    hasSettledDelete ||
    (viewMode === 'proposed' && hasInlineDelete) ||
    (viewMode === 'accepted' && hasInlineInsert);

  const result = Object.freeze({
    accepted: Object.freeze(accepted),
    hidden,
    marks: Object.freeze(marks),
  });
  docIndex?.reviewCache.set(rawNode, result);
  return result;
}
