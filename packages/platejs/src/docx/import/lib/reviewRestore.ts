import {
  type Descendant,
  isTextNode,
  type Path,
  type Point,
  isElementNode,
} from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import {
  decodeXml,
  relationshipPartFor,
  parseOptionalXml,
} from '../../internal/packageParts';
import type {
  Value,
  EditorDocumentRecords,
} from '../../internal/plateAdapter.internal';
import {
  isCustomXmlItem,
  parseReviewPart,
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
  type ReviewPart,
  type ReviewPartBinding,
} from '../../internal/reviewPart';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  XMLNS_NAMESPACE,
  xmlChildElements,
  xmlTextContent,
  type XmlDocument,
} from '../../internal/xmlTree';
import {
  coalesceMappedBodySpans,
  iterActiveAuthoredMembers,
} from './verifyReviewMatcher.internal';

type LeafWithOffset = Readonly<{
  path: Path;
  start: number;
  text: string;
}>;

type SubstitutionGroupRecord = Readonly<{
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

const collectLeavesWithOffsets = (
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

const remapDecodedEndpointsAndSpans = (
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

type SubstitutionGroup = Readonly<{
  from: number;
  nodes: readonly Descendant[];
  to: number;
}>;

const buildUnreplacedListRemapper = (
  groups: readonly SubstitutionGroup[],
  decodedNodes: readonly Descendant[]
): ((node: Descendant) => Descendant) => {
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
    decodedSlice: readonly Descendant[]
  ): void => {
    if (storedNodes.length === decodedSlice.length) {
      for (let i = 0; i < storedNodes.length; i += 1) {
        const storedRaw = storedNodes[i];
        const decodedRaw = decodedSlice[i];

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
      const matchingDecoded = decodedSlice.filter((candidateRaw) => {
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
    pairNodeTrees(group.nodes, decodedNodes.slice(group.from, group.to + 1));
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

  let scanCursor = 0;

  for (const group of groups) {
    for (let i = scanCursor; i < group.from; i += 1) {
      collectDecodedListIds(decodedNodes[i]);
    }
    scanCursor = group.to + 1;
  }
  for (let i = scanCursor; i < decodedNodes.length; i += 1) {
    collectDecodedListIds(decodedNodes[i]);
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

  return remapUnreplacedNodeListId;
};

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

export type DecodedStoryResult = Readonly<{
  bindingIdsByBlock: ReadonlyMap<Descendant, readonly string[]>;
  endpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >;
  nodeRangeByBlock: ReadonlyArray<Readonly<{ end: number; start: number }>>;
  nodes: readonly Descendant[];
}>;

export const reviewLoss = (message: string, part: string): DocxDiagnostic =>
  docxLossyContent({
    feature: 'authored-review',
    message,
    part,
  });

const readReviewPart = (
  entries: ReadonlyMap<string, Uint8Array>,
  customXmlParts: readonly string[]
): ReviewPart | null | undefined => {
  const candidates = new Set<string>(customXmlParts);

  for (const name of entries.keys()) {
    if (isCustomXmlItem(name)) candidates.add(name);
  }

  let matched: ReviewPart | null | undefined;
  let matchCount = 0;

  for (const part of candidates) {
    const bytes = entries.get(part);
    const doc = parseOptionalXml(entries, part);

    if (!doc || !bytes || doc.root.uri !== REVIEW_PART_NAMESPACE) continue;

    matchCount += 1;
    if (matchCount > 1) return null;
    const hasExtraRootAttr = doc.root.attributes.some(
      (attr) =>
        attr.uri !== XMLNS_NAMESPACE &&
        attr.name !== 'xmlns' &&
        attr.prefix !== 'xmlns'
    );

    if (
      doc.root.local !== 'review' ||
      hasExtraRootAttr ||
      xmlChildElements(doc.root).length > 0 ||
      decodeXml(bytes).includes('<!--')
    ) {
      return null;
    }
    matched = parseReviewPart(xmlTextContent(doc.root));
  }

  return matched;
};

export type VerifiedReviewBindings = Readonly<{
  bindingBookmarks: ReadonlyMap<string, string>;
  bindings: ReadonlyMap<string, ReviewPartBinding>;
  records: EditorDocumentRecords | undefined;
}>;

export const verifyReviewBindings = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDocumentPart: string,
  mainDoc: XmlDocument,
  numberingDoc: XmlDocument | undefined,
  stylesDoc: XmlDocument | undefined,
  customXmlParts: readonly string[],
  diagnostics: DocxDiagnostic[]
): VerifiedReviewBindings | null => {
  const part = readReviewPart(entries, customXmlParts);

  if (part === undefined) return null;
  if (part === null) {
    diagnostics.push(
      reviewLoss(
        'The DOCX review part cannot be read, so its review facts are lost.',
        mainDocumentPart
      )
    );

    return null;
  }

  const names = new Set(part.bindings.map(({ name }) => name));
  const xmlBookmarks = reviewBindingBookmarks(mainDoc, names);
  const fingerprints = reviewBindingFingerprints(
    xmlBookmarks,
    reviewPackageKeys(
      mainDoc,
      {
        numbering: numberingDoc,
        relationships: parseOptionalXml(
          entries,
          relationshipPartFor(mainDocumentPart)
        ),
        styles: stylesDoc,
      },
      (path) => entries.get(path),
      mainDocumentPart
    )
  );
  const bindingBookmarks = new Map<string, string>();
  const bindings = new Map<string, ReviewPartBinding>();

  part.bindings.forEach((binding, index) => {
    const bookmark = xmlBookmarks.get(binding.name);

    if (
      bookmark?.start &&
      bookmark?.end &&
      fingerprints.get(binding.name) === binding.fingerprint
    ) {
      const id = String(index);

      bindingBookmarks.set(binding.name, id);
      bindings.set(id, binding);
    } else {
      diagnostics.push(
        reviewLoss(
          `The DOCX changed the block that review binding ${binding.name} keeps, so its review facts are lost.`,
          mainDocumentPart
        )
      );
    }
  });

  return {
    bindingBookmarks,
    bindings,
    records: part.records,
  };
};

export const replacePlaceholderImageUrls = <T>(
  value: T,
  replacements: ReadonlyMap<string, string>,
  seen = new Map<object, unknown>()
): T => {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const existing = seen.get(value);

  if (existing !== undefined) {
    return existing as T;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const mapped = new Array<unknown>(value.length);

    seen.set(value, mapped);
    for (let i = 0; i < value.length; i += 1) {
      const nextItem = replacePlaceholderImageUrls(
        value[i],
        replacements,
        seen
      );

      mapped[i] = nextItem;
      if (nextItem !== value[i]) changed = true;
    }

    return (changed ? Object.freeze(mapped) : value) as T;
  }

  const record = value as Record<string, unknown>;
  let changed = false;
  const clone: Record<string, unknown> = {};

  seen.set(value, clone);
  for (const key of Object.keys(record)) {
    const prop = record[key];

    if (key === 'url' && typeof prop === 'string') {
      const nextUrl = replacements.get(prop);

      if (nextUrl !== undefined) {
        clone[key] = nextUrl;
        changed = true;
        continue;
      }
    }
    const nextProp = replacePlaceholderImageUrls(prop, replacements, seen);

    clone[key] = nextProp;
    if (nextProp !== prop) changed = true;
  }

  return (changed ? Object.freeze(clone) : value) as T;
};
