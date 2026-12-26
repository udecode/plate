import { type Descendant, isElementNode, type Point } from '../../../core';
import type { Value } from '../../internal/plateAdapter.internal';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  collectLeavesWithOffsets,
  remapDecodedEndpointsAndSpans,
  type SubstitutionGroupRecord,
} from './remapReviewEndpoints.internal';
import { buildUnreplacedListRemapper } from './remapReviewLists.internal';
import {
  type DecodedStoryResult,
  reviewLoss,
  type VerifiedReviewBindings,
} from './reviewRestore';
import {
  coalesceMappedBodySpans,
  iterActiveAuthoredMembers,
} from './verifyReviewShared.internal';

const IGNORED_PENDING_MARK_KINDS = new Set(['end', 'joined', 'moved']);

const nodesHoldPendingAuthoredMarks = (
  nodes: readonly Descendant[],
  ignoreJoinedOnly = false
): boolean =>
  nodes.some((node) => {
    if ('authored' in node && node.authored !== undefined) {
      if (!ignoreJoinedOnly || !Array.isArray(node.authored)) return true;
      if (
        node.authored.some(
          (entry) => !entry || typeof entry !== 'object' || Array.isArray(entry)
        ) ||
        iterActiveAuthoredMembers(node.authored, {
          excludeKinds: IGNORED_PENDING_MARK_KINDS,
          skipMovedInserts: true,
        }).length > 0
      ) {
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
): readonly DocxRawBodySpan[] =>
  coalesceMappedBodySpans(bodySpans, (idx) => nodeRangeByBlock[idx]);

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

  const remapUnreplacedNodeListId = buildUnreplacedListRemapper(
    groups,
    decoded.nodes
  );

  const resultNodes: Descendant[] = [];
  const blockIndexMap = new Map<number, number>();
  const groupRecords: SubstitutionGroupRecord[] = [];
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
    const sourceLeaves = collectLeavesWithOffsets(replacedNodes, group.from);
    const targetLeaves = collectLeavesWithOffsets(restoredNodes, resultStart);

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

  const { endpoints, spans } = remapDecodedEndpointsAndSpans(
    decoded.endpoints,
    inputSpans,
    blockIndexMap,
    groupRecords,
    groups
  );

  return {
    endpoints,
    hasUnbackedPendingMarks,
    nodes: resultNodes,
    spans,
  };
};
