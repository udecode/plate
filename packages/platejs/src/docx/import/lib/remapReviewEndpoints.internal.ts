import {
  type Descendant,
  isTextNode,
  type Path,
  type Point,
} from '../../../core';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { SubstitutionGroup } from './remapReviewLists.internal';
import { coalesceMappedBodySpans } from './verifyReviewShared.internal';

export type LeafWithOffset = Readonly<{
  path: Path;
  start: number;
  text: string;
}>;

export type SubstitutionGroupRecord = Readonly<{
  from: number;
  resultStart: number;
  sourceLeaves: readonly LeafWithOffset[];
  sourceText: string;
  targetLeaves: readonly LeafWithOffset[];
  targetText: string;
  to: number;
}>;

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

export const collectLeavesWithOffsets = (
  nodes: readonly Descendant[],
  topIndexOffset: number
): readonly LeafWithOffset[] => {
  let offset = 0;

  return collectTextLeavesWithPaths(nodes).map((entry) => {
    const start = offset;

    offset += entry.text.length;

    return {
      path: [entry.path[0] + topIndexOffset, ...entry.path.slice(1)],
      start,
      text: entry.text,
    };
  });
};

const startsInSpan = (from: number, length: number, offset: number) =>
  length > 0 ? offset >= from && offset < from + length : offset === from;

const endsInSpan = (from: number, length: number, offset: number) =>
  length > 0 ? offset > from && offset <= from + length : offset === from;

const pathKey = (path: Path) => path.join(',');

export const remapDecodedEndpointsAndSpans = (
  decodedEndpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >,
  inputSpans: readonly DocxRawBodySpan[],
  blockIndexMap: ReadonlyMap<number, number>,
  groupRecords: readonly SubstitutionGroupRecord[],
  groups: readonly SubstitutionGroup[]
): Readonly<{
  endpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >;
  spans: readonly DocxRawBodySpan[];
}> => {
  const groupEntryByOldTop = new Map<
    number,
    Readonly<{
      group: SubstitutionGroupRecord;
      groupIdx: number;
      sourceLeafByPath: ReadonlyMap<string, LeafWithOffset>;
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
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >();

  for (const [id, endpoint] of decodedEndpoints) {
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

  const spans = coalesceMappedBodySpans(inputSpans, (idx) => {
    const direct = blockIndexMap.get(idx);

    if (direct !== undefined) {
      return { end: direct + 1, start: direct };
    }
    const groupEntry = groupEntryByOldTop.get(idx);

    if (!groupEntry) return undefined;
    const groupNodeCount = groups[groupEntry.groupIdx]?.nodes.length ?? 0;

    return {
      end: groupEntry.group.resultStart + groupNodeCount,
      start: groupEntry.group.resultStart,
    };
  });

  return { endpoints: remappedEndpoints, spans };
};
