import { type Editor, isElementNode, selectionRoot } from '../../core';
import { resolveRawBlockIndex } from '../pre-view';
import type {
  AuthoredChange,
  AuthoredChangeGroup,
  AuthoredGroupQuery,
  AuthoredViewBlock,
  AuthoredViewBlockTarget,
} from '../types';
import type { AuthoredEditorCache } from './cache';
import {
  createReviewViewContext,
  filterChangesByLocation,
  findElementPathByKey,
} from './filter';
import { resolveNodeLeafRange } from './groups';

export function queryAuthoredGroups(
  editor: Editor,
  cache: AuthoredEditorCache,
  query?: AuthoredGroupQuery
): readonly AuthoredChangeGroup[] {
  const { allGroups, allItems } = cache.getGroupsCache();

  let candidateGroups = allGroups;
  if (query?.authorId) {
    candidateGroups = candidateGroups.filter(
      (g) => g.authorId === query.authorId
    );
  }
  if (query?.groupId) {
    candidateGroups = candidateGroups.filter((g) => g.id === query.groupId);
  }
  if (query?.at === undefined || candidateGroups.length === 0) {
    return candidateGroups === allGroups
      ? allGroups
      : Object.freeze(candidateGroups);
  }

  const { at } = query;
  const {
    children,
    forEachChangeRawBlock,
    rawChildren,
    resolveProjBlockIdx,
    viewRoot,
  } = createReviewViewContext(editor);
  const rawIdxOfProj = (projIdx: number) => {
    const projBlock = children[projIdx];
    return projBlock ? resolveRawBlockIndex(projBlock, rawChildren) : -1;
  };

  let effectivePrefix: readonly number[] | null = null;
  let minProjIdx: number | null = null;
  let maxProjIdx: number | null = null;

  if (Array.isArray(at)) {
    const prefix = at as readonly number[];
    if (prefix.length === 0) {
      effectivePrefix = [];
      minProjIdx = 0;
      maxProjIdx = Math.max(0, children.length - 1);
    } else {
      const rawIdx = rawIdxOfProj(prefix[0]);
      if (rawIdx >= 0) {
        effectivePrefix = [rawIdx, ...prefix.slice(1)];
        minProjIdx = prefix[0];
        maxProjIdx = prefix[0];
      }
    }
  } else if (typeof at === 'string') {
    const matchedPath = findElementPathByKey(editor, children, at);
    if (matchedPath && matchedPath.length > 0) {
      const blockIdx = matchedPath[0];
      const rawIdx = rawIdxOfProj(blockIdx);
      if (rawIdx !== -1) effectivePrefix = [rawIdx, ...matchedPath.slice(1)];
      minProjIdx = blockIdx;
      maxProjIdx = blockIdx;
    }
  } else if (at && typeof at === 'object') {
    if (
      'anchor' in at &&
      'focus' in at &&
      at.anchor &&
      at.focus &&
      Array.isArray(at.anchor.path) &&
      Array.isArray(at.focus.path)
    ) {
      const a0 = at.anchor.path[0];
      const f0 = at.focus.path[0];
      if (typeof a0 === 'number' && typeof f0 === 'number') {
        minProjIdx = Math.min(a0, f0);
        maxProjIdx = Math.max(a0, f0);
        if (minProjIdx === maxProjIdx) {
          const rawIdx = rawIdxOfProj(minProjIdx);
          if (rawIdx >= 0) effectivePrefix = [rawIdx];
        }
      }
    } else if ('path' in at && Array.isArray(at.path) && at.path.length > 0) {
      const projIdx = at.path[0];
      const rawIdx = rawIdxOfProj(projIdx);
      if (rawIdx >= 0) {
        effectivePrefix = [rawIdx];
        minProjIdx = projIdx;
        maxProjIdx = projIdx;
      }
    }
  }

  if (minProjIdx === null || maxProjIdx === null) return Object.freeze([]);

  const itemProjBlocks = (s: AuthoredChange): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    forEachChangeRawBlock(s, (rawBlockIdx) => {
      const p = resolveProjBlockIdx(rawBlockIdx);
      if (p !== null && !seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    });
    return out;
  };

  const rangeMatchedIds =
    at &&
    typeof at === 'object' &&
    !Array.isArray(at) &&
    (('anchor' in at && 'focus' in at) ||
      ('path' in at && Array.isArray((at as { path?: unknown }).path)) ||
      ('kind' in at && (at as { kind?: unknown }).kind === 'node'))
      ? new Set(filterChangesByLocation(editor, allItems, at).map((s) => s.id))
      : null;

  const itemMatchesTarget = (s: AuthoredChange): boolean => {
    if (rangeMatchedIds !== null) return rangeMatchedIds.has(s.id);
    if (effectivePrefix && effectivePrefix.length > 1) {
      const matchesPrefix = (p: readonly number[] | undefined) =>
        Array.isArray(p) &&
        p.length >= effectivePrefix.length &&
        effectivePrefix.every((n, i) => p[i] === n);
      if ((selectionRoot(s.ranges?.[0]) ?? 'main') === viewRoot) {
        return matchesPrefix(s.path);
      }
      return Boolean(
        s.ranges?.some(
          (r) =>
            (selectionRoot(r) ?? 'main') === viewRoot &&
            (matchesPrefix(r.anchor.path) || matchesPrefix(r.focus.path))
        )
      );
    }
    return itemProjBlocks(s).some((b) => b >= minProjIdx && b <= maxProjIdx);
  };

  const matchingGroupIds = new Set<string>();
  const firstShownRankByGroup = new Map<string, number>();

  for (const s of allItems) {
    const gId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
    if (itemMatchesTarget(s)) matchingGroupIds.add(gId);
    if (query.anchored) {
      for (const b of itemProjBlocks(s)) {
        const cur = firstShownRankByGroup.get(gId);
        if (cur === undefined || b < cur) firstShownRankByGroup.set(gId, b);
      }
    }
  }

  return Object.freeze(
    candidateGroups.filter((g) => {
      if (!matchingGroupIds.has(g.id)) return false;
      if (!query.anchored) return true;
      const firstRank = firstShownRankByGroup.get(g.id);
      return (
        firstRank !== undefined &&
        firstRank >= minProjIdx &&
        firstRank <= maxProjIdx
      );
    })
  );
}

export function queryAuthoredViewBlocks(
  editor: Editor,
  cache: AuthoredEditorCache,
  target: AuthoredViewBlockTarget
): readonly AuthoredViewBlock[] {
  const { allItems } = cache.getGroupsCache();
  const {
    blockKeyAt,
    children,
    forEachChangeRawBlock,
    isPreview,
    resolveProjBlockIdx,
    viewMode,
    viewRoot,
  } = createReviewViewContext(editor);
  const projIndices = new Set<number>();
  const visibleProjIndices = new Set<number>();
  const addRawBlockIdx = (rawIdx: number, visible = true) => {
    const p = resolveProjBlockIdx(rawIdx);
    if (p !== null && p >= 0 && p < children.length) {
      projIndices.add(p);
      if (visible) visibleProjIndices.add(p);
    }
  };
  const addFromChange = (s: AuthoredChange) => {
    const hiddenInPreview =
      isPreview &&
      ((viewMode === 'accepted' && s.kind === 'insert') ||
        (viewMode === 'proposed' && s.kind === 'delete'));
    forEachChangeRawBlock(s, (rawIdx) =>
      addRawBlockIdx(rawIdx, !hiddenInPreview)
    );
  };

  if ('changeId' in target) {
    for (const s of allItems) {
      if (s.id === target.changeId) addFromChange(s);
    }
  } else if ('groupId' in target) {
    for (const s of allItems) {
      const gId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
      if (gId === target.groupId || s.id === target.groupId) addFromChange(s);
    }
  } else if ('range' in target) {
    const { range } = target;
    if (
      range?.anchor?.path &&
      range?.focus?.path &&
      (selectionRoot(range) ?? 'main') === viewRoot
    ) {
      const lo = Math.min(range.anchor.path[0] ?? 0, range.focus.path[0] ?? 0);
      const hi = Math.max(range.anchor.path[0] ?? 0, range.focus.path[0] ?? 0);
      for (let b = lo; b <= hi; b += 1) addRawBlockIdx(b, true);
    }
  }

  const rootOpt = viewRoot === 'main' ? undefined : viewRoot;
  return Object.freeze(
    [...projIndices]
      .sort((a, b) => a - b)
      .map((projIdx) => {
        const block = children[projIdx];
        const ranges = visibleProjIndices.has(projIdx)
          ? Object.freeze([resolveNodeLeafRange(block, [projIdx], rootOpt)])
          : Object.freeze([]);
        return Object.freeze({
          ...(isElementNode(block) && typeof block.id === 'string' && block.id
            ? { id: block.id }
            : {}),
          key: String(blockKeyAt(projIdx)),
          path: [projIdx],
          ranges,
        });
      })
  );
}
