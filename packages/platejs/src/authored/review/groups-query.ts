import {
  AuthoredPolicyPort,
  type Descendant,
  type Editor,
  type ElementNode,
  type InternalSession,
  isElementNode,
  type Path,
  SelectionApi,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import type { AuthoredApi } from '../contracts';
import { getAuthoredEntries } from '../node-helpers';
import {
  buildRawIndexTables,
  resolveRawBlockIndex,
  walkOriginChain,
} from '../pre-view';
import type {
  AuthoredChange,
  AuthoredChangeGroup,
  AuthoredGroupQuery,
  AuthoredViewBlock,
  AuthoredViewBlockTarget,
} from '../types';
import type { AuthoredEditorCache } from './cache';
import { filterChangesByLocation } from './filter';
import { resolveNodeLeafRange } from './groups';

export function queryAuthoredGroups(
  editor: Editor,
  cache: AuthoredEditorCache,
  query?: AuthoredGroupQuery
): readonly AuthoredChangeGroup[] {
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  const { getGroupsCache } = cache;
  const { allGroups, allItems } = getGroupsCache();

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
  const viewRoot = editor.read.view.root() ?? 'main';
  const children = editor.read.children();
  const rawDoc = getRawDocumentValue(editor);
  const rawChildren =
    viewRoot === 'main'
      ? rawDoc.children
      : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
        ? rawDoc.roots[viewRoot]
        : [];
  const viewMode =
    getEditorViewAuthored(editor)?.preview ??
    getPort()?.getViewMode?.() ??
    'raw';
  const isPreview = viewMode !== 'raw';
  const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawChildren);
  const rawToProjIdx = new Map<number, number>();
  for (let pi = 0; pi < children.length; pi += 1) {
    const ri = resolveRawBlockIndex(
      children[pi],
      rawChildren,
      rawIndexByRef,
      rawIdCounts
    );
    if (ri >= 0 && !rawToProjIdx.has(ri)) {
      rawToProjIdx.set(ri, pi);
    }
  }

  const resolveProjBlockIdx = (rawIdx: number): number | null => {
    const mapped = rawToProjIdx.get(rawIdx);
    if (mapped !== undefined) return mapped;
    if (isPreview) {
      const rawNode = rawChildren[rawIdx];
      if (rawNode && isElementNode(rawNode)) {
        const entries = getAuthoredEntries(rawNode);
        const omitted =
          viewMode === 'accepted'
            ? entries.some((m) => m.kind === 'insert')
            : entries.some((m) => m.kind === 'delete');
        const mergedIntoPrev =
          !omitted &&
          ((viewMode === 'accepted' &&
            entries.some((m) => m.kind === 'split')) ||
            (viewMode === 'proposed' &&
              entries.some((m) => m.kind === 'join')));
        if (mergedIntoPrev) {
          for (let prev = rawIdx - 1; prev >= 0; prev -= 1) {
            const prevMapped = rawToProjIdx.get(prev);
            if (prevMapped !== undefined) return prevMapped;
          }
        }
      }
      return null;
    }
    return rawIdx >= 0 && rawIdx < children.length ? rawIdx : null;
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
      const projBlock = children[prefix[0]];
      const rawIdx = projBlock
        ? resolveRawBlockIndex(projBlock, rawChildren)
        : -1;
      if (rawIdx >= 0) {
        effectivePrefix = [rawIdx, ...prefix.slice(1)];
        minProjIdx = prefix[0];
        maxProjIdx = prefix[0];
      }
    }
  } else if (typeof at === 'string') {
    const session = (EDITOR_INTERNALS.get(editor)?.getRawSession() ??
      editor.getSession()) as InternalSession | undefined;
    const matchesExistingNodeKey = (node: Descendant): boolean => {
      if (!session) return false;
      const hasKey =
        typeof session.hasNodeKey === 'function'
          ? (target: object) => session.hasNodeKey(target)
          : () => true;
      if (hasKey(node) && String(session.getNodeKey(node)) === at) {
        return true;
      }
      return (
        walkOriginChain(node, (cur) =>
          hasKey(cur) && String(session.getNodeKey(cur)) === at
            ? true
            : undefined
        ) === true
      );
    };
    const findElementPath = (
      nodes: readonly Descendant[],
      predicate: (node: ElementNode, idx: number, depth: number) => boolean,
      prefix: readonly number[] = []
    ): Path | null => {
      for (let idx = 0; idx < nodes.length; idx += 1) {
        const node = nodes[idx];
        if (!isElementNode(node)) continue;
        const p = [...prefix, idx];
        if (predicate(node, idx, prefix.length)) return p;
        const nested = findElementPath(node.children, predicate, p);
        if (nested) return nested;
      }
      return null;
    };
    const matchedPath =
      findElementPath(children, (node) => matchesExistingNodeKey(node)) ??
      findElementPath(
        children,
        (node, idx, depth) =>
          node.id === at || (depth === 0 && `block-${idx}` === at)
      );
    if (matchedPath && matchedPath.length > 0) {
      const blockIdx = matchedPath[0];
      const rawIdx = resolveRawBlockIndex(children[blockIdx], rawChildren);
      if (rawIdx !== -1) {
        effectivePrefix = [rawIdx, ...matchedPath.slice(1)];
      }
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
      const r = at;
      const a0 = r.anchor.path[0];
      const f0 = r.focus.path[0];
      if (typeof a0 === 'number' && typeof f0 === 'number') {
        minProjIdx = Math.min(a0, f0);
        maxProjIdx = Math.max(a0, f0);
        if (minProjIdx === maxProjIdx) {
          const projBlock = children[minProjIdx];
          const rawIdx = projBlock
            ? resolveRawBlockIndex(projBlock, rawChildren)
            : -1;
          if (rawIdx >= 0) effectivePrefix = [rawIdx];
        }
      }
    } else if ('path' in at && Array.isArray(at.path)) {
      const pt = at;
      if (pt.path.length > 0) {
        const projIdx = pt.path[0];
        const projBlock = children[projIdx];
        const rawIdx = projBlock
          ? resolveRawBlockIndex(projBlock, rawChildren)
          : -1;
        if (rawIdx >= 0) {
          effectivePrefix = [rawIdx];
          minProjIdx = projIdx;
          maxProjIdx = projIdx;
        }
      }
    }
  }

  if (minProjIdx === null || maxProjIdx === null) {
    return Object.freeze([]);
  }

  const itemProjBlocks = (s: AuthoredChange): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    const addRaw = (rawBlockIdx: number) => {
      const p = resolveProjBlockIdx(rawBlockIdx);
      if (p !== null && !seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    };
    const primaryRoot = SelectionApi.root(s.ranges?.[0]) ?? 'main';
    if (
      primaryRoot === viewRoot &&
      Array.isArray(s.path) &&
      s.path.length > 0
    ) {
      addRaw(s.path[0]);
    }
    if (s.ranges) {
      for (const r of s.ranges) {
        const rRoot = SelectionApi.root(r) ?? 'main';
        if (rRoot !== viewRoot) continue;
        const lo = Math.min(
          r.anchor.path[0] ?? 0,
          r.focus.path[0] ?? r.anchor.path[0] ?? 0
        );
        const hi = Math.max(
          r.anchor.path[0] ?? 0,
          r.focus.path[0] ?? r.anchor.path[0] ?? 0
        );
        for (let b = lo; b <= hi; b += 1) {
          addRaw(b);
        }
      }
    }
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
    const primaryRoot = SelectionApi.root(s.ranges?.[0]) ?? 'main';
    if (effectivePrefix && effectivePrefix.length > 1) {
      if (primaryRoot === viewRoot) {
        const itemPath = s.path;
        return (
          Array.isArray(itemPath) &&
          itemPath.length >= effectivePrefix.length &&
          effectivePrefix.every((n, i) => itemPath[i] === n)
        );
      }
      return Boolean(
        s.ranges?.some((r) => {
          if ((SelectionApi.root(r) ?? 'main') !== viewRoot) return false;
          return (
            (r.anchor.path.length >= effectivePrefix.length &&
              effectivePrefix.every((n, i) => r.anchor.path[i] === n)) ||
            (r.focus.path.length >= effectivePrefix.length &&
              effectivePrefix.every((n, i) => r.focus.path[i] === n))
          );
        })
      );
    }
    const blocks = itemProjBlocks(s);
    return blocks.some((b) => b >= minProjIdx && b <= maxProjIdx);
  };

  const matchingGroupIds = new Set<string>();
  const firstShownRankByGroup = new Map<string, number>();

  for (const s of allItems) {
    const gId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
    if (itemMatchesTarget(s)) {
      matchingGroupIds.add(gId);
    }
    if (query.anchored) {
      const blocks = itemProjBlocks(s);
      for (const b of blocks) {
        const cur = firstShownRankByGroup.get(gId);
        if (cur === undefined || b < cur) {
          firstShownRankByGroup.set(gId, b);
        }
      }
    }
  }

  const filtered = candidateGroups.filter((g) => {
    if (!matchingGroupIds.has(g.id)) return false;
    if (query.anchored) {
      const firstRank = firstShownRankByGroup.get(g.id);
      return (
        firstRank !== undefined &&
        firstRank >= minProjIdx &&
        firstRank <= maxProjIdx
      );
    }
    return true;
  });

  return Object.freeze(filtered);
}

export function queryAuthoredViewBlocks(
  editor: Editor,
  cache: AuthoredEditorCache,
  target: AuthoredViewBlockTarget
): readonly AuthoredViewBlock[] {
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  const { getGroupsCache } = cache;
  const { allItems } = getGroupsCache();
  const viewRoot = editor.read.view.root() ?? 'main';
  const children = editor.read.children();
  const rawDoc = getRawDocumentValue(editor);
  const rawChildren =
    viewRoot === 'main'
      ? rawDoc.children
      : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
        ? rawDoc.roots[viewRoot]
        : [];
  const viewMode =
    getEditorViewAuthored(editor)?.preview ??
    getPort()?.getViewMode?.() ??
    'raw';
  const isPreview = viewMode !== 'raw';
  const rawToProjIdx = new Map<number, number>();
  for (let pi = 0; pi < children.length; pi += 1) {
    const ri = resolveRawBlockIndex(children[pi], rawChildren);
    if (ri >= 0 && !rawToProjIdx.has(ri)) {
      rawToProjIdx.set(ri, pi);
    }
  }
  const resolveProjIdx = (rawIdx: number): number | null => {
    const mapped = rawToProjIdx.get(rawIdx);
    if (mapped !== undefined) return mapped;
    if (isPreview) {
      const rawNode = rawChildren[rawIdx];
      if (rawNode && isElementNode(rawNode)) {
        const entries = getAuthoredEntries(rawNode);
        const omitted =
          viewMode === 'accepted'
            ? entries.some((m) => m.kind === 'insert')
            : entries.some((m) => m.kind === 'delete');
        const mergedIntoPrev =
          !omitted &&
          ((viewMode === 'accepted' &&
            entries.some((m) => m.kind === 'split')) ||
            (viewMode === 'proposed' &&
              entries.some((m) => m.kind === 'join')));
        if (mergedIntoPrev) {
          for (let prev = rawIdx - 1; prev >= 0; prev -= 1) {
            const prevMapped = rawToProjIdx.get(prev);
            if (prevMapped !== undefined) return prevMapped;
          }
        }
      }
      return null;
    }
    return rawIdx >= 0 && rawIdx < children.length ? rawIdx : null;
  };
  const projIndices = new Set<number>();
  const visibleProjIndices = new Set<number>();
  const addRawBlockIdx = (rawIdx: number, visible = true) => {
    const p = resolveProjIdx(rawIdx);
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
    const visible = !hiddenInPreview;
    const primaryRoot = SelectionApi.root(s.ranges?.[0]) ?? 'main';
    if (
      primaryRoot === viewRoot &&
      Array.isArray(s.path) &&
      s.path.length > 0
    ) {
      addRawBlockIdx(s.path[0], visible);
    }
    if (s.ranges) {
      for (const r of s.ranges) {
        const rRoot = SelectionApi.root(r) ?? 'main';
        if (rRoot !== viewRoot) continue;
        const lo = Math.min(
          r.anchor.path[0] ?? 0,
          r.focus.path[0] ?? r.anchor.path[0] ?? 0
        );
        const hi = Math.max(
          r.anchor.path[0] ?? 0,
          r.focus.path[0] ?? r.anchor.path[0] ?? 0
        );
        for (let b = lo; b <= hi; b += 1) {
          addRawBlockIdx(b, visible);
        }
      }
    }
  };
  if ('changeId' in target) {
    for (const s of allItems) {
      if (s.id === target.changeId) addFromChange(s);
    }
  } else if ('groupId' in target) {
    for (const s of allItems) {
      const gId = s.groupId && s.groupId.length > 0 ? s.groupId : s.id;
      if (gId === target.groupId || s.id === target.groupId) {
        addFromChange(s);
      }
    }
  } else if ('range' in target) {
    const { range } = target;
    if (range?.anchor?.path && range?.focus?.path) {
      const rRoot = SelectionApi.root(range) ?? 'main';
      if (rRoot === viewRoot) {
        const lo = Math.min(
          range.anchor.path[0] ?? 0,
          range.focus.path[0] ?? 0
        );
        const hi = Math.max(
          range.anchor.path[0] ?? 0,
          range.focus.path[0] ?? 0
        );
        for (let b = lo; b <= hi; b += 1) {
          addRawBlockIdx(b, true);
        }
      }
    }
  }
  const sorted = [...projIndices].sort((a, b) => a - b);
  const rootOpt = viewRoot === 'main' ? undefined : viewRoot;
  return Object.freeze(
    sorted.map((projIdx) => {
      const block = children[projIdx];
      const rawKey =
        editor.read.key(block) ??
        editor.read.key([projIdx]) ??
        (isElementNode(block) && typeof block.id === 'string' && block.id
          ? block.id
          : `block-${projIdx}`);
      const ranges = visibleProjIndices.has(projIdx)
        ? Object.freeze([resolveNodeLeafRange(block, [projIdx], rootOpt)])
        : Object.freeze([]);
      return Object.freeze({
        ...(isElementNode(block) && typeof block.id === 'string' && block.id
          ? { id: block.id }
          : {}),
        key: String(rawKey),
        path: [projIdx],
        ranges,
      });
    })
  );
}
