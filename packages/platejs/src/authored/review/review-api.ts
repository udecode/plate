import { AuthoredPolicyPort, type Editor } from '../../core';
import { getRawDocumentValue } from '../../core/commit-pipeline';
import type { AuthoredApi, AuthoredRewindResult } from '../contracts';
import {
  getAuthoredEntries,
  getMarkAuthor,
  getMarkChangeId,
  isFormatMark,
} from '../node-helpers';
import type {
  AuthoredChange,
  AuthoredConflict,
  AuthoredPage,
  AuthoredQuery,
  AuthoredRewindTarget,
} from '../types';
import { walkDocPreOrder } from '../verdict-helpers';
import type { AuthoredEditorCache } from './cache';
import { filterChangesByLocation } from './filter';

export function createReviewApi(editor: Editor, cache: AuthoredEditorCache) {
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  const { getChangesCache, getGroupsCache, listAllChanges } = cache;
  return {
    canRewind: (target?: AuthoredRewindTarget): boolean =>
      !editor.state.readOnly &&
      !editor.state.plugins.disabledPluginKeys?.includes('history') &&
      (getPort()?.canRewind?.(target) ?? false),
    change: (id: string, incarnation?: string): AuthoredChange | null =>
      incarnation === undefined
        ? (listAllChanges().find((c) => c.id === id) ?? null)
        : (getChangesCache().byIncarnation.get(id)?.get(incarnation) ?? null),
    changes: (query?: AuthoredQuery): AuthoredPage => {
      let items = listAllChanges();
      if (query?.authorId) {
        items = items.filter((c) => c.authorId === query.authorId);
      }
      if (query?.group) {
        items = items.filter(
          (c) => c.groupId === query.group || c.id === query.group
        );
      }
      if (query?.kind) items = items.filter((c) => c.kind === query.kind);
      if (query?.at !== undefined) {
        items = filterChangesByLocation(editor, items, query.at);
      }
      const start =
        query?.cursor && /^\d+$/.test(query.cursor)
          ? Number.parseInt(query.cursor, 10)
          : 0;
      const limit =
        query?.limit !== undefined ? Math.max(0, query.limit) : undefined;
      const sliced =
        limit !== undefined
          ? items.slice(start, start + limit)
          : items.slice(start);
      const nextOffset = start + sliced.length;
      return {
        cursor:
          limit !== undefined && nextOffset < items.length
            ? String(nextOffset)
            : null,
        items: sliced,
      };
    },
    conflicts: (
      query?: Readonly<{ changeId?: string; groupId?: string }>
    ): readonly AuthoredConflict[] => {
      const out: AuthoredConflict[] = [];
      const seenPairs = new Set<string>();
      const pushConflict = (
        aId: string,
        bId: string,
        aAuthor: string,
        bAuthor: string,
        kind: AuthoredConflict['kind'],
        propertyKey?: string
      ) => {
        const pairKey =
          aId < bId
            ? `${aId}::${bId}::${kind}::${propertyKey ?? ''}`
            : `${bId}::${aId}::${kind}::${propertyKey ?? ''}`;
        if (seenPairs.has(pairKey)) return;
        seenPairs.add(pairKey);
        out.push(
          Object.freeze({
            authorIds: [aAuthor, bAuthor] as const,
            changeIds: [aId, bId] as const,
            id: `conflict:${aId}:${bId}`,
            kind,
            ...(propertyKey !== undefined ? { propertyKey } : {}),
          })
        );
      };
      walkDocPreOrder(getRawDocumentValue(editor), (node) => {
        const entries = getAuthoredEntries(node);
        for (let i = 0; i < entries.length; i += 1) {
          const a = entries[i];
          const aId = getMarkChangeId(a);
          const aAuthor = getMarkAuthor(a);
          if (!aId || !aAuthor) continue;
          for (let j = i + 1; j < entries.length; j += 1) {
            const b = entries[j];
            const bId = getMarkChangeId(b);
            const bAuthor = getMarkAuthor(b);
            if (!bId || !bAuthor || aId === bId || aAuthor === bAuthor) {
              continue;
            }
            if (
              isFormatMark(a) &&
              isFormatMark(b) &&
              typeof a.key === 'string' &&
              a.key === b.key
            ) {
              pushConflict(aId, bId, aAuthor, bAuthor, 'format-overlap', a.key);
            } else if (a.kind === 'delete' && b.kind === 'delete') {
              pushConflict(aId, bId, aAuthor, bAuthor, 'content-overlap');
            }
          }
        }
      });
      if (!query?.changeId && !query?.groupId) return out;
      const { groupByChangeId } = getGroupsCache();
      return out.filter(
        (c) =>
          (!query.changeId || c.changeIds.includes(query.changeId)) &&
          (!query.groupId ||
            c.changeIds.some(
              (cid) =>
                cid === query.groupId ||
                groupByChangeId.get(cid)?.id === query.groupId
            ))
      );
    },
    rewind: (target?: AuthoredRewindTarget): AuthoredRewindResult =>
      editor.state.readOnly
        ? Object.freeze({ reason: 'read-only', status: 'blocked' as const })
        : (getPort()?.rewind?.(target) ??
          Object.freeze({ status: 'empty' as const })),
  };
}
