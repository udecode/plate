import {
  type Descendant,
  type Path,
  type Point,
  isElementNode,
  isTextNode,
} from '../../../core';
import type { Value } from '../../internal/plateAdapter.internal';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  reviewLoss,
  type DecodedStoryResult,
  type VerifiedReviewBindings,
} from './reviewRestore';

const collectTextLeavesWithPaths = (
  nodes: readonly Descendant[],
  basePath: Path = []
): Array<{ path: Path; text: string }> => {
  const result: Array<{ path: Path; text: string }> = [];

  nodes.forEach((node, index) => {
    const path = [...basePath, index];

    if (isTextNode(node)) {
      result.push({ path, text: node.text });
    } else {
      result.push(...collectTextLeavesWithPaths(node.children, path));
    }
  });

  return result;
};

const startsInSpan = (from: number, length: number, offset: number) =>
  length > 0 ? offset >= from && offset < from + length : offset === from;

const endsInSpan = (from: number, length: number, offset: number) =>
  length > 0 ? offset > from && offset <= from + length : offset === from;

export const movedStandingOfMarks = (
  authored: readonly unknown[]
): ReadonlySet<string> => {
  const out = new Set<string>();
  for (const member of authored) {
    if (
      member &&
      typeof member === 'object' &&
      (member as Record<string, unknown>).kind === 'moved' &&
      typeof (member as Record<string, unknown>).of === 'string'
    ) {
      out.add((member as Record<string, unknown>).of as string);
    }
  }

  return out;
};

const nodesHoldPendingAuthoredMarks = (
  nodes: readonly Descendant[],
  ignoreJoinedOnly = false
): boolean =>
  nodes.some((node) => {
    if ('authored' in node && node.authored !== undefined) {
      if (!ignoreJoinedOnly) return true;
      if (Array.isArray(node.authored)) {
        const movedStandingOf = movedStandingOfMarks(node.authored);
        const hasRealMark = node.authored.some((entry) => {
          if (!entry || typeof entry !== 'object') return true;
          const { at, change, kind } = entry as Record<string, unknown>;

          if (kind === 'joined' || kind === 'end' || kind === 'moved') {
            return false;
          }
          if (
            kind === 'insert' &&
            typeof change === 'string' &&
            typeof at === 'number' &&
            movedStandingOf.has(JSON.stringify([change, at]))
          ) {
            return false;
          }

          return true;
        });

        if (hasRealMark) return true;
      } else {
        return true;
      }
    }

    return (
      isElementNode(node) &&
      nodesHoldPendingAuthoredMarks(node.children, ignoreJoinedOnly)
    );
  });

export const mapBodySpansThroughDecoded = (
  bodySpans: readonly DocxRawBodySpan[],
  nodeRangeByBlock: ReadonlyArray<Readonly<{ end: number; start: number }>>
): readonly DocxRawBodySpan[] => {
  const mapped: DocxRawBodySpan[] = [];
  let cursor = 0;

  for (const span of bodySpans) {
    let blockStart: number;
    let blockEnd: number;

    if (span.blockStart < span.blockEnd) {
      let minStart = Number.POSITIVE_INFINITY;
      let maxEnd = -1;

      for (let idx = span.blockStart; idx < span.blockEnd; idx += 1) {
        const range = nodeRangeByBlock[idx];

        if (!range) continue;
        if (range.start < minStart) minStart = range.start;
        if (range.end > maxEnd) maxEnd = range.end;
      }
      if (maxEnd < 0) {
        blockStart = cursor;
        blockEnd = cursor;
      } else {
        blockStart = minStart;
        blockEnd = maxEnd;
        cursor = maxEnd;
      }
    } else {
      blockStart = cursor;
      blockEnd = cursor;
    }

    const prev = mapped.at(-1);

    if (
      prev &&
      blockStart < blockEnd &&
      prev.blockStart < prev.blockEnd &&
      blockStart < prev.blockEnd
    ) {
      mapped[mapped.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, blockEnd),
        blockStart: Math.min(prev.blockStart, blockStart),
        xmlEnd: span.xmlEnd,
        xmlStart: prev.xmlStart,
      });
    } else {
      mapped.push(
        Object.freeze({
          blockEnd,
          blockStart,
          xmlEnd: span.xmlEnd,
          xmlStart: span.xmlStart,
        })
      );
    }
  }

  return Object.freeze(mapped);
};

export const substituteReviewBindings = (
  decoded: DecodedStoryResult,
  review: VerifiedReviewBindings,
  mainDocumentPart: string,
  diagnostics: DocxDiagnostic[],
  inputSpans: readonly DocxRawBodySpan[]
): Readonly<{
  endpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >;
  hasUnbackedPendingMarks: boolean;
  nodes: readonly Descendant[];
  spans: readonly DocxRawBodySpan[];
}> => {
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();

  decoded.nodes.forEach((node, index) => {
    const ids = decoded.bindingIdsByBlock.get(node);

    if (!ids) return;
    for (const id of ids) {
      if (!starts.has(id)) starts.set(id, index);
      ends.set(id, index);
    }
  });

  const ranges: Array<{ from: number; nodes: Value; to: number }> = [];

  for (const [id, binding] of review.bindings) {
    const from = starts.get(id);
    const to = ends.get(id);

    if (from !== undefined && to !== undefined && from <= to) {
      ranges.push({ from, nodes: binding.nodes, to });
    } else {
      diagnostics.push(
        reviewLoss(
          `The DOCX conversion lost the place of review binding ${binding.name}, so its review facts are lost.`,
          mainDocumentPart
        )
      );
    }
  }

  const groups: Array<{ from: number; nodes: Descendant[]; to: number }> = [];

  for (const range of ranges.toSorted((a, b) => a.from - b.from)) {
    const last = groups.at(-1);

    if (last && range.from <= last.to) {
      last.nodes.push(...range.nodes);
      last.to = Math.max(last.to, range.to);
    } else {
      groups.push({ ...range, nodes: [...range.nodes] });
    }
  }

  // `''` encodes an id-less stored list (unset `listId` on unreplaced siblings).
  const decodedToStoredListId = new Map<string, string | null>();
  const decodedToStoredListLevels = new Map<
    string,
    Readonly<Record<string, unknown>> | null
  >();
  const recordListIdPair = (
    storedNode: Readonly<Record<string, unknown>>,
    decodedNode: Readonly<Record<string, unknown>>
  ) => {
    const decodedId = decodedNode.listId;

    if (typeof decodedId !== 'string' || decodedId.length === 0) return;
    const rawStoredId = storedNode.listId;
    const storedId =
      typeof rawStoredId === 'string' && rawStoredId.length > 0
        ? rawStoredId
        : '';

    if (storedId !== decodedId) {
      const existing = decodedToStoredListId.get(decodedId);

      if (existing === undefined) {
        decodedToStoredListId.set(decodedId, storedId);
      } else if (existing !== storedId) {
        decodedToStoredListId.set(decodedId, null);
      }
    }

    const storedLevels = storedNode.listLevels;

    if (
      storedLevels &&
      typeof storedLevels === 'object' &&
      !Array.isArray(storedLevels)
    ) {
      const levelsKey = `${decodedId}\0${String(storedNode.listType)}`;
      const existingLevels = decodedToStoredListLevels.get(levelsKey);

      if (existingLevels === undefined) {
        decodedToStoredListLevels.set(
          levelsKey,
          storedLevels as Readonly<Record<string, unknown>>
        );
      } else if (
        existingLevels !== null &&
        JSON.stringify(existingLevels) !== JSON.stringify(storedLevels)
      ) {
        decodedToStoredListLevels.set(levelsKey, null);
      }
    }
  };
  const pairNodeTrees = (
    storedNodes: readonly Descendant[],
    decodedNodes: readonly Descendant[]
  ): void => {
    if (storedNodes.length === decodedNodes.length) {
      for (let i = 0; i < storedNodes.length; i += 1) {
        const storedRaw = storedNodes[i];
        const decodedRaw = decodedNodes[i];

        if (!isElementNode(storedRaw) || !isElementNode(decodedRaw)) {
          continue;
        }
        const storedNode = storedRaw as Readonly<Record<string, unknown>>;
        const decodedNode = decodedRaw as Readonly<Record<string, unknown>>;

        if (
          typeof storedNode.listType === 'string' &&
          storedNode.listType === decodedNode.listType
        ) {
          recordListIdPair(storedNode, decodedNode);
        }
        if (storedRaw.children.length > 0 && decodedRaw.children.length > 0) {
          pairNodeTrees(storedRaw.children, decodedRaw.children);
        }
      }

      return;
    }

    for (const storedRaw of storedNodes) {
      if (!isElementNode(storedRaw)) continue;
      const storedNode = storedRaw as Readonly<Record<string, unknown>>;

      if (typeof storedNode.listType !== 'string') continue;
      const matchingDecoded = decodedNodes.filter((candidateRaw) => {
        if (!isElementNode(candidateRaw)) return false;
        const candidate = candidateRaw as Readonly<Record<string, unknown>>;

        return (
          candidate.listType === storedNode.listType &&
          typeof candidate.listId === 'string' &&
          candidate.listId.length > 0
        );
      });
      const uniqueDecodedIds = new Set(
        matchingDecoded.map(
          (candidate) =>
            (candidate as Readonly<Record<string, unknown>>).listId as string
        )
      );

      if (uniqueDecodedIds.size === 1) {
        recordListIdPair(storedNode, matchingDecoded[0]);
      }
    }
  };

  for (const group of groups) {
    pairNodeTrees(group.nodes, decoded.nodes.slice(group.from, group.to + 1));
  }

  const unreplacedDecodedListIds = new Set<string>();
  let hasUnreplacedIdlessList = false;
  const collectDecodedListIds = (node: Descendant): void => {
    if (!isElementNode(node)) return;
    const record = node as Readonly<Record<string, unknown>>;

    if (typeof record.listId === 'string' && record.listId.length > 0) {
      unreplacedDecodedListIds.add(record.listId);
    } else if (typeof record.listType === 'string') {
      hasUnreplacedIdlessList = true;
    }
    for (const child of node.children) {
      collectDecodedListIds(child);
    }
  };

  {
    let scanCursor = 0;

    for (const group of groups) {
      for (let i = scanCursor; i < group.from; i += 1) {
        collectDecodedListIds(decoded.nodes[i]);
      }
      scanCursor = group.to + 1;
    }
    for (let i = scanCursor; i < decoded.nodes.length; i += 1) {
      collectDecodedListIds(decoded.nodes[i]);
    }
  }

  const targetStoredCounts = new Map<string, number>();

  for (const storedId of decodedToStoredListId.values()) {
    if (storedId !== null) {
      targetStoredCounts.set(
        storedId,
        (targetStoredCounts.get(storedId) ?? 0) + 1
      );
    }
  }

  const listIdRemap = new Map<string, string>();

  for (const [decodedId, storedId] of decodedToStoredListId) {
    if (storedId === null) continue;
    if (storedId === '') {
      if (!hasUnreplacedIdlessList && targetStoredCounts.get('') === 1) {
        listIdRemap.set(decodedId, '');
      }
    } else if (!unreplacedDecodedListIds.has(storedId)) {
      listIdRemap.set(decodedId, storedId);
    }
  }

  const remapUnreplacedNodeListId = (node: Descendant): Descendant => {
    if (
      (listIdRemap.size === 0 && decodedToStoredListLevels.size === 0) ||
      !isElementNode(node)
    ) {
      return node;
    }
    const record = node as Readonly<Record<string, unknown>>;
    const decodedListId =
      typeof record.listId === 'string' && record.listId.length > 0
        ? record.listId
        : undefined;
    const mappedListId =
      decodedListId !== undefined ? listIdRemap.get(decodedListId) : undefined;
    const restoredLevels =
      decodedListId !== undefined && typeof record.listType === 'string'
        ? decodedToStoredListLevels.get(`${decodedListId}\0${record.listType}`)
        : undefined;
    let childrenChanged = false;
    const nextChildren = node.children.map((child) => {
      const mappedChild = remapUnreplacedNodeListId(child);

      if (mappedChild !== child) childrenChanged = true;

      return mappedChild;
    });

    if (mappedListId === undefined && !restoredLevels && !childrenChanged) {
      return node;
    }

    const nextNode: Record<string, unknown> = {
      ...node,
      children: nextChildren,
    };

    if (mappedListId === '') {
      delete nextNode.listId;
    } else if (mappedListId !== undefined) {
      nextNode.listId = mappedListId;
    }

    if (restoredLevels) {
      nextNode.listLevels = restoredLevels;
      const depthKey = String(
        typeof record.indent === 'number' && record.indent > 0
          ? record.indent
          : 1
      );
      const levelEntry = restoredLevels[depthKey];
      const levelStyle =
        levelEntry &&
        typeof levelEntry === 'object' &&
        !Array.isArray(levelEntry)
          ? (levelEntry as Record<string, unknown>).style
          : undefined;

      if (typeof levelStyle === 'string' && record.listStyle === levelStyle) {
        delete nextNode.listStyle;
      }
    }

    return nextNode as Descendant;
  };

  const resultNodes: Descendant[] = [];
  const blockIndexMap = new Map<number, number>();
  const groupRecords: Array<{
    from: number;
    resultStart: number;
    sourceLeaves: Array<{ path: Path; start: number; text: string }>;
    sourceText: string;
    targetLeaves: Array<{ path: Path; start: number; text: string }>;
    targetText: string;
    to: number;
  }> = [];
  let cursor = 0;
  let hasUnbackedPendingMarks = false;

  for (const group of groups) {
    for (let i = cursor; i < group.from; i += 1) {
      blockIndexMap.set(i, resultNodes.length);
      resultNodes.push(remapUnreplacedNodeListId(decoded.nodes[i]));
    }
    const resultStart = resultNodes.length;
    const replacedNodes = decoded.nodes.slice(group.from, group.to + 1);
    const restoredNodes = group.nodes;

    if (
      nodesHoldPendingAuthoredMarks(restoredNodes, true) &&
      !nodesHoldPendingAuthoredMarks(replacedNodes)
    ) {
      hasUnbackedPendingMarks = true;
    }
    const rawSourceLeaves = collectTextLeavesWithPaths(replacedNodes).map(
      (entry) => ({
        ...entry,
        path: [entry.path[0] + group.from, ...entry.path.slice(1)],
      })
    );
    let sourceOffset = 0;
    const sourceLeaves = rawSourceLeaves.map((entry) => {
      const start = sourceOffset;

      sourceOffset += entry.text.length;

      return { ...entry, start };
    });
    const rawTargetLeaves = collectTextLeavesWithPaths(restoredNodes).map(
      (entry) => ({
        ...entry,
        path: [entry.path[0] + resultStart, ...entry.path.slice(1)],
      })
    );
    let targetOffset = 0;
    const targetLeaves = rawTargetLeaves.map((entry) => {
      const start = targetOffset;

      targetOffset += entry.text.length;

      return { ...entry, start };
    });

    groupRecords.push({
      from: group.from,
      resultStart,
      sourceLeaves,
      sourceText: sourceLeaves.map((l) => l.text).join(''),
      targetLeaves,
      targetText: targetLeaves.map((l) => l.text).join(''),
      to: group.to,
    });
    resultNodes.push(...restoredNodes);
    cursor = group.to + 1;
  }
  for (let i = cursor; i < decoded.nodes.length; i += 1) {
    blockIndexMap.set(i, resultNodes.length);
    resultNodes.push(remapUnreplacedNodeListId(decoded.nodes[i]));
  }

  const pathKey = (path: Path) => path.join(',');
  const groupEntryByOldTop = new Map<
    number,
    Readonly<{
      group: (typeof groupRecords)[number];
      groupIdx: number;
      sourceLeafByPath: ReadonlyMap<
        string,
        (typeof groupRecords)[number]['sourceLeaves'][number]
      >;
    }>
  >();

  for (let groupIdx = 0; groupIdx < groupRecords.length; groupIdx += 1) {
    const group = groupRecords[groupIdx];
    const sourceLeafByPath = new Map(
      group.sourceLeaves.map((leaf) => [pathKey(leaf.path), leaf] as const)
    );
    const entry = { group, groupIdx, sourceLeafByPath };

    for (let oldTop = group.from; oldTop <= group.to; oldTop += 1) {
      groupEntryByOldTop.set(oldTop, entry);
    }
  }

  const remappedEndpoints = new Map<
    string,
    Readonly<{ end?: Point; start?: Point }>
  >();

  for (const [id, endpoint] of decoded.endpoints) {
    let startTargetLeafIndex: number | undefined;
    let startAbsoluteOffset: number | undefined;

    const remapPoint = (
      pt: Point | undefined,
      isEnd: boolean
    ): Point | undefined => {
      if (!pt || pt.path.length === 0) return pt;
      const oldTop = pt.path[0];
      const nextTop = blockIndexMap.get(oldTop);

      if (nextTop !== undefined) {
        return { offset: pt.offset, path: [nextTop, ...pt.path.slice(1)] };
      }

      const groupEntry = groupEntryByOldTop.get(oldTop);

      if (
        !groupEntry ||
        groupEntry.group.sourceText !== groupEntry.group.targetText
      ) {
        return undefined;
      }
      const { group, sourceLeafByPath } = groupEntry;
      const sourceLeaf = sourceLeafByPath.get(pathKey(pt.path));

      if (!sourceLeaf || group.targetLeaves.length === 0) return undefined;
      const absoluteOffset = sourceLeaf.start + pt.offset;
      const found =
        isEnd &&
        startTargetLeafIndex !== undefined &&
        startAbsoluteOffset === absoluteOffset
          ? startTargetLeafIndex
          : group.targetLeaves.findIndex((leaf) =>
              (isEnd ? endsInSpan : startsInSpan)(
                leaf.start,
                leaf.text.length,
                absoluteOffset
              )
            );
      const targetIndex =
        found === -1 ? (isEnd ? 0 : group.targetLeaves.length - 1) : found;
      const targetLeaf = group.targetLeaves[targetIndex];

      if (!isEnd) {
        startTargetLeafIndex = targetIndex;
        startAbsoluteOffset = absoluteOffset;
      }

      return {
        offset: Math.max(
          0,
          Math.min(targetLeaf.text.length, absoluteOffset - targetLeaf.start)
        ),
        path: targetLeaf.path,
      };
    };

    const nextStart = remapPoint(endpoint.start, false);
    const nextEnd = remapPoint(endpoint.end, true);
    const nextRef = remapPoint(endpoint.ref, false);

    remappedEndpoints.set(id, {
      ...(nextEnd ? { end: nextEnd } : {}),
      ...(nextRef ? { ref: nextRef } : {}),
      ...(nextStart ? { start: nextStart } : {}),
    });
  }

  const mappedSpans: DocxRawBodySpan[] = [];
  let spanCursor = 0;

  for (const span of inputSpans) {
    let blockStart: number;
    let blockEnd: number;

    if (span.blockStart < span.blockEnd) {
      let minStart = Number.POSITIVE_INFINITY;
      let maxEnd = -1;

      for (let i = span.blockStart; i < span.blockEnd; i += 1) {
        const direct = blockIndexMap.get(i);

        if (direct !== undefined) {
          if (direct < minStart) minStart = direct;
          if (direct + 1 > maxEnd) maxEnd = direct + 1;
          continue;
        }
        const groupEntry = groupEntryByOldTop.get(i);

        if (groupEntry) {
          const groupNodeCount = groups[groupEntry.groupIdx]?.nodes.length ?? 0;

          if (groupEntry.group.resultStart < minStart) {
            minStart = groupEntry.group.resultStart;
          }
          if (groupEntry.group.resultStart + groupNodeCount > maxEnd) {
            maxEnd = groupEntry.group.resultStart + groupNodeCount;
          }
        }
      }
      if (maxEnd < 0) {
        blockStart = spanCursor;
        blockEnd = spanCursor;
      } else {
        blockStart = minStart;
        blockEnd = maxEnd;
        spanCursor = maxEnd;
      }
    } else {
      blockStart = spanCursor;
      blockEnd = spanCursor;
    }

    const prev = mappedSpans.at(-1);

    if (
      prev &&
      blockStart < blockEnd &&
      prev.blockStart < prev.blockEnd &&
      blockStart < prev.blockEnd
    ) {
      mappedSpans[mappedSpans.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, blockEnd),
        blockStart: Math.min(prev.blockStart, blockStart),
        xmlEnd: span.xmlEnd,
        xmlStart: prev.xmlStart,
      });
    } else {
      mappedSpans.push(
        Object.freeze({
          blockEnd,
          blockStart,
          xmlEnd: span.xmlEnd,
          xmlStart: span.xmlStart,
        })
      );
    }
  }

  return {
    endpoints: remappedEndpoints,
    hasUnbackedPendingMarks,
    nodes: resultNodes,
    spans: Object.freeze(mappedSpans),
  };
};
