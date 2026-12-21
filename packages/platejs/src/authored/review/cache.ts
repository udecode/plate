import {
  AuthoredPolicyPort,
  type Descendant,
  type DocumentValue,
  type Editor,
  isTextNode,
  type Range,
  SelectionApi,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import type { AuthoredApi } from '../contracts';
import {
  readPreAuthoredView,
  readVisibleEditorSuggestionsFromPreView,
} from '../pre-view';
import type { AuthoredChange, AuthoredChangeGroup } from '../types';
import {
  assignLiveGroups,
  inlineToAuthoredChange,
  resolveNodeLeafRange,
  toAuthoredChange,
} from './groups';
import { collectAllInlineAuthored, groupAllAuthoredItems } from './inline';

function getSessionVersion(editor: Editor): number {
  const session =
    EDITOR_INTERNALS.get(editor)?.getRawSession() ??
    (editor.getSession() as
      | { docVersion?: number; version?: number }
      | undefined);
  if (typeof session?.docVersion === 'number') {
    return Math.max(1, session.docVersion);
  }
  return typeof session?.version === 'number' && session.version > 0
    ? session.version
    : 1;
}

export interface AuthoredEditorCache {
  readonly getChangesCache: () => AuthoredChangesCache;
  readonly getGroupsCache: () => {
    readonly allGroups: readonly AuthoredChangeGroup[];
    readonly allItems: readonly AuthoredChange[];
    readonly groupByChangeId: ReadonlyMap<string, AuthoredChangeGroup>;
    readonly groupById: ReadonlyMap<string, AuthoredChangeGroup>;
  };
  readonly listAllChanges: () => readonly AuthoredChange[];
}

type AuthoredChangesCache = {
  changes: readonly AuthoredChange[];
  byIncarnation: Map<string, Map<string, AuthoredChange>>;
  groupByChangeId: Map<string, AuthoredChangeGroup> | null;
  groupById: Map<string, AuthoredChangeGroup> | null;
  groups: readonly AuthoredChangeGroup[] | null;
  preChildren: readonly Descendant[];
  preRecords: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  preRoots: Readonly<Record<string, readonly Descendant[]>>;
  rawDoc: DocumentValue;
  sessionVersion: number;
  viewMode: 'accepted' | 'proposed' | 'raw';
};
export function createAuthoredEditorCache(editor: Editor): AuthoredEditorCache {
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  let changesCache: AuthoredChangesCache | null = null;
  const getChangesCache = (): AuthoredChangesCache => {
    const { preView, rawDoc } = readPreAuthoredView(editor);
    const sessionVersion = getSessionVersion(editor);
    const viewMode =
      getEditorViewAuthored(editor)?.preview ??
      getPort()?.getViewMode?.() ??
      'raw';
    if (
      changesCache !== null &&
      changesCache.rawDoc === rawDoc &&
      changesCache.sessionVersion === sessionVersion &&
      changesCache.viewMode === viewMode &&
      changesCache.preChildren === preView.children &&
      changesCache.preRoots === preView.roots &&
      changesCache.preRecords === preView.records
    ) {
      return changesCache;
    }
    const fromRecords = readVisibleEditorSuggestionsFromPreView(
      preView,
      rawDoc
    ).map((s) => toAuthoredChange(s, sessionVersion));
    const preDoc: DocumentValue = {
      children: preView.children,
      ...(Object.keys(preView.roots).length > 0
        ? { roots: preView.roots }
        : {}),
    };
    const inlineCollected = collectAllInlineAuthored(preDoc);
    const leafSpanByIdAndRoot = new Map<
      string,
      Map<string, { first: Range; last: Range }>
    >();
    const fallbackRangeByIdAndRoot = new Map<string, Map<string, Range>>();
    for (const entry of inlineCollected) {
      const r = resolveNodeLeafRange(entry.node, entry.path, entry.root);
      const rRoot = SelectionApi.root(r) ?? 'main';
      if (isTextNode(entry.node)) {
        let byRoot = leafSpanByIdAndRoot.get(entry.id);
        if (!byRoot) {
          byRoot = new Map();
          leafSpanByIdAndRoot.set(entry.id, byRoot);
        }
        const existing = byRoot.get(rRoot);
        if (!existing) {
          byRoot.set(rRoot, { first: r, last: r });
        } else {
          existing.last = r;
        }
      } else {
        let byRoot = fallbackRangeByIdAndRoot.get(entry.id);
        if (!byRoot) {
          byRoot = new Map();
          fallbackRangeByIdAndRoot.set(entry.id, byRoot);
        }
        if (!byRoot.has(rRoot)) {
          byRoot.set(rRoot, r);
        }
      }
    }
    const fromInlineRaw = inlineCollected.map((entry) =>
      inlineToAuthoredChange(entry, sessionVersion)
    );
    const groupedAll = assignLiveGroups(
      [...fromRecords, ...fromInlineRaw],
      preDoc
    );
    const byIncarnation = new Map<string, Map<string, AuthoredChange>>();
    for (const item of groupedAll) {
      const incarnations =
        byIncarnation.get(item.id) ?? new Map<string, AuthoredChange>();
      byIncarnation.set(item.id, incarnations);
      const key = item.incarnations[0];
      const previous = incarnations.get(key);
      incarnations.set(
        key,
        previous
          ? { ...previous, ranges: [...previous.ranges, ...item.ranges] }
          : item
      );
    }
    const seenIds = new Set<string>();
    const deduped: AuthoredChange[] = [];
    for (const change of groupedAll) {
      if (seenIds.has(change.id)) continue;
      const item = {
        ...change,
        incarnations: [...(byIncarnation.get(change.id)?.keys() ?? [])],
      };
      seenIds.add(item.id);
      const leafByRoot = leafSpanByIdAndRoot.get(item.id);
      const fallbackByRoot = fallbackRangeByIdAndRoot.get(item.id);
      if (leafByRoot || fallbackByRoot) {
        const allRootKeys = new Set<string>([
          ...(leafByRoot?.keys() ?? []),
          ...(fallbackByRoot?.keys() ?? []),
        ]);
        const mergedRanges: Range[] = [];
        for (const rk of allRootKeys) {
          const span = leafByRoot?.get(rk);
          if (span) {
            mergedRanges.push({
              anchor: span.first.anchor,
              focus: span.last.focus,
            });
          } else {
            const fb = fallbackByRoot?.get(rk);
            if (fb) mergedRanges.push(fb);
          }
        }
        deduped.push(
          mergedRanges.length > 0 ? { ...item, ranges: mergedRanges } : item
        );
      } else {
        deduped.push(item);
      }
    }
    changesCache = {
      byIncarnation,
      changes: deduped,
      groupByChangeId: null,
      groupById: null,
      groups: null,
      preChildren: preView.children,
      preRecords: preView.records,
      preRoots: preView.roots,
      rawDoc,
      sessionVersion,
      viewMode,
    };
    return changesCache;
  };
  const getGroupsCache = (): {
    readonly allGroups: readonly AuthoredChangeGroup[];
    readonly allItems: readonly AuthoredChange[];
    readonly groupByChangeId: ReadonlyMap<string, AuthoredChangeGroup>;
    readonly groupById: ReadonlyMap<string, AuthoredChangeGroup>;
  } => {
    const cache = getChangesCache();
    if (
      cache.groups === null ||
      cache.groupById === null ||
      cache.groupByChangeId === null
    ) {
      const allGroups = Object.freeze(
        groupAllAuthoredItems(cache.changes, cache.sessionVersion)
      );
      const groupById = new Map<string, AuthoredChangeGroup>();
      for (const g of allGroups) {
        groupById.set(g.id, g);
      }
      const groupByChangeId = new Map<string, AuthoredChangeGroup>();
      for (const c of cache.changes) {
        const targetGroupId = c.groupId || c.id;
        const grp = groupById.get(targetGroupId);
        if (!grp) continue;
        if (!groupByChangeId.has(c.id)) {
          groupByChangeId.set(c.id, grp);
        }
        if (c.groupId && !groupByChangeId.has(c.groupId)) {
          groupByChangeId.set(c.groupId, grp);
        }
      }
      cache.groups = allGroups;
      cache.groupById = groupById;
      cache.groupByChangeId = groupByChangeId;
    }
    return {
      allGroups: cache.groups,
      allItems: cache.changes,
      groupByChangeId: cache.groupByChangeId,
      groupById: cache.groupById,
    };
  };
  return {
    getChangesCache,
    getGroupsCache,
    listAllChanges: () => getChangesCache().changes,
  };
}
