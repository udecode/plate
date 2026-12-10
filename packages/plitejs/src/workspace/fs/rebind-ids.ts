import { cloneJson, isRecord } from '../../core/change/json';
import {
  getValueRecords,
  showsValueRecords,
  showValueRecords,
  withValueRecords,
} from '../../core/record-store';
import type {
  BlockIdSpanMap,
  BlockSpanEntry,
  ParsedBlockSpan,
} from '../../interfaces/bridge';
import type { EditorDocumentValue } from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import type { Descendant } from '../../interfaces/node';
import { TextApi } from '../../interfaces/text';
import { sha256HexSync } from '../../sync/wire/sha256';

const MAX_LCS_CELLS = 250_000;
const DEFAULT_SIMILARITY_THRESHOLD = 0.35;

/** Input to full-tree recursive `rebindDocumentIds`. */
export type RebindDocumentIdsInput = Readonly<{
  baseDoc: EditorDocumentValue;
  baseSpans?: BlockIdSpanMap;
  mintId?: (
    index: number,
    block: Element,
    occupied: ReadonlySet<string>
  ) => string;
  nextDoc: EditorDocumentValue;
  nextSpans: readonly ParsedBlockSpan[];
  similarityThreshold?: number;
}>;

/** Result of full-tree recursive `rebindDocumentIds`. */
export type RebindDocumentIdsResult = Readonly<{
  /**
   * Base block IDs whose survival was ambiguous (for example identical duplicate
   * paragraphs reduced in count). If a concurrent CRDT edit touched any of these IDs,
   * the 3-way reconciler escalates to a conflict instead of guessing.
   */
  ambiguousBaseIds: readonly string[];
  blockIdSpanMap: BlockIdSpanMap;
  deletedIds: readonly string[];
  document: EditorDocumentValue;
  preservedIds: readonly string[];
  remintedIds: readonly string[];
}>;

/** Cryptographically random unique element ID generator disjoint from `occupied`. */
export const mintRandomElementId = (occupied: ReadonlySet<string>): string => {
  const bytes = new Uint8Array(8);

  for (let attempt = 0; attempt < 16; attempt += 1) {
    crypto.getRandomValues(bytes);
    let hex = '';

    for (const byte of bytes) {
      hex += byte.toString(16).padStart(2, '0');
    }
    const candidate = `b_${hex}`;

    if (!occupied.has(candidate)) return candidate;
  }

  return `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
};

const collectAllElementIds = (
  nodes: readonly Descendant[],
  out: Set<string>
): void => {
  for (const node of nodes) {
    if (!ElementApi.isElement(node)) continue;
    const { id } = node as Readonly<Record<string, unknown>>;

    if (typeof id === 'string' && id.length > 0) {
      out.add(id);
    }
    collectAllElementIds(node.children, out);
  }
};

const extractPlainText = (node: Descendant): string => {
  if (TextApi.isText(node)) return node.text;
  if (!ElementApi.isElement(node)) return '';

  return node.children.map(extractPlainText).join('');
};

/**
 * Strips `id` and parse-minted `listId` before hashing semantic likeness so
 * re-parsed lists and blocks match their base counterparts cleanly.
 */
const stripTransientIdentity = (node: Descendant): unknown => {
  if (TextApi.isText(node)) return node;
  if (!ElementApi.isElement(node)) return node;
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(node).sort()) {
    if (key === 'id' || key === 'listId') continue;
    if (key === 'children') {
      out.children = node.children.map(stripTransientIdentity);
    } else {
      out[key] = (node as Readonly<Record<string, unknown>>)[key];
    }
  }

  return out;
};

const semanticElementHash = (node: Element): string =>
  sha256HexSync(JSON.stringify(stripTransientIdentity(node)));

const bigrams = (text: string): Map<string, number> => {
  const normalized = text.trim().replace(/\s+/g, ' ').toLowerCase();
  const map = new Map<string, number>();

  if (normalized.length === 0) return map;
  if (normalized.length === 1) {
    map.set(normalized, 1);

    return map;
  }
  for (let i = 0; i < normalized.length - 1; i += 1) {
    const pair = normalized.slice(i, i + 2);

    map.set(pair, (map.get(pair) ?? 0) + 1);
  }

  return map;
};

const diceSimilarity = (leftText: string, rightText: string): number => {
  const a = leftText.trim();
  const b = rightText.trim();

  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  if (a === b) return 1;

  // Prefix/concatenation boost aligns split_node and join_nodes with extractV4Between.
  if (a.startsWith(b) || b.startsWith(a)) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);

    return Math.max(0.5, ratio);
  }

  const mapA = bigrams(a);
  const mapB = bigrams(b);
  let totalA = 0;
  let totalB = 0;
  let overlap = 0;

  for (const count of mapA.values()) totalA += count;
  for (const count of mapB.values()) totalB += count;
  for (const [pair, countA] of mapA.entries()) {
    const countB = mapB.get(pair);

    if (countB !== undefined) {
      overlap += Math.min(countA, countB);
    }
  }

  return totalA + totalB === 0 ? 0 : (2 * overlap) / (totalA + totalB);
};

const computeHashLcsPairs = (
  baseHashes: readonly string[],
  nextHashes: readonly string[]
): Array<readonly [number, number]> => {
  const n = baseHashes.length;
  const m = nextHashes.length;

  if (n === 0 || m === 0) return [];

  // Trim common prefix and suffix first for fast O(N) performance on small edits.
  let prefix = 0;

  while (
    prefix < n &&
    prefix < m &&
    baseHashes[prefix] === nextHashes[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    baseHashes[n - 1 - suffix] === nextHashes[m - 1 - suffix]
  ) {
    suffix += 1;
  }

  const pairs: Array<readonly [number, number]> = [];

  for (let i = 0; i < prefix; i += 1) {
    pairs.push([i, i]);
  }

  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;

  if (midN > 0 && midM > 0) {
    if (midN * midM <= MAX_LCS_CELLS) {
      const width = midM + 1;
      const dp = new Uint32Array((midN + 1) * width);

      for (let i = midN - 1; i >= 0; i -= 1) {
        const bHash = baseHashes[prefix + i];
        const rowOffset = i * width;
        const nextRowOffset = (i + 1) * width;

        for (let j = midM - 1; j >= 0; j -= 1) {
          if (bHash === nextHashes[prefix + j]) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
          } else {
            const down = dp[nextRowOffset + j];
            const right = dp[rowOffset + j + 1];

            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;

      while (i < midN && j < midM) {
        if (baseHashes[prefix + i] === nextHashes[prefix + j]) {
          pairs.push([prefix + i, prefix + j]);
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
          i += 1;
        } else {
          j += 1;
        }
      }
    } else {
      // Unique-hash anchor greedy matching fallback for very large documents.
      const baseCounts = new Map<string, number>();
      const nextCounts = new Map<string, number>();
      const nextIndexByHash = new Map<string, number>();

      for (let i = 0; i < midN; i += 1) {
        const h = baseHashes[prefix + i];

        baseCounts.set(h, (baseCounts.get(h) ?? 0) + 1);
      }
      for (let j = 0; j < midM; j += 1) {
        const h = nextHashes[prefix + j];

        nextCounts.set(h, (nextCounts.get(h) ?? 0) + 1);
        nextIndexByHash.set(h, j);
      }
      let lastJ = -1;

      for (let i = 0; i < midN; i += 1) {
        const h = baseHashes[prefix + i];

        if (baseCounts.get(h) === 1 && nextCounts.get(h) === 1) {
          const j = nextIndexByHash.get(h) ?? -1;

          if (j > lastJ) {
            pairs.push([prefix + i, prefix + j]);
            lastJ = j;
          }
        }
      }
    }
  }

  for (let k = suffix - 1; k >= 0; k -= 1) {
    pairs.push([n - 1 - k, m - 1 - k]);
  }

  return pairs;
};

const assignElementId = (
  node: Element,
  id: string,
  baseMatch?: Element,
  listIdMap?: ReadonlyMap<string, string>
): Element => {
  const cloned = cloneJson(node) as Record<string, unknown>;

  cloned.id = id;
  // Restore parse-minted `listId` from matched base block or sibling list group map.
  if (typeof cloned.listId === 'string') {
    const baseListId =
      baseMatch && isRecord(baseMatch) && typeof baseMatch.listId === 'string'
        ? baseMatch.listId
        : listIdMap?.get(cloned.listId);

    if (baseListId !== undefined) {
      cloned.listId = baseListId;
    }
  }

  return cloned as Element;
};

/**
 * Recursively rebinds descendant element IDs inside a matched parent element so
 * every element in the document carries a stable unique `id` (required by `extractV4Between`).
 */
const rebindChildrenRecursive = (
  baseChildren: readonly Descendant[],
  nextChildren: readonly Descendant[],
  occupied: Set<string>,
  similarityThreshold: number,
  mintIdFn: (index: number, el: Element, occ: ReadonlySet<string>) => string
): Descendant[] => {
  const baseElements: Array<{ el: Element; index: number }> = [];
  const nextElements: Array<{ el: Element; index: number }> = [];

  for (let i = 0; i < baseChildren.length; i += 1) {
    const child = baseChildren[i];

    if (ElementApi.isElement(child)) baseElements.push({ el: child, index: i });
  }
  for (let i = 0; i < nextChildren.length; i += 1) {
    const child = nextChildren[i];

    if (ElementApi.isElement(child)) nextElements.push({ el: child, index: i });
  }

  const baseHashes = baseElements.map((item) => semanticElementHash(item.el));
  const nextHashes = nextElements.map((item) => semanticElementHash(item.el));
  const matchedNextToBase = new Map<number, number>();
  const usedBase = new Set<number>();

  // 1. Exact LCS match on semantic hash.
  for (const [bi, ni] of computeHashLcsPairs(baseHashes, nextHashes)) {
    matchedNextToBase.set(ni, bi);
    usedBase.add(bi);
  }

  // 2. Structural-slot & similarity match for remaining unmatched nested elements.
  for (let ni = 0; ni < nextElements.length; ni += 1) {
    if (matchedNextToBase.has(ni)) continue;
    const nextEl = nextElements[ni].el;
    const nextText = extractPlainText(nextEl);
    let bestBi = -1;
    let bestScore = -1;

    for (let bi = 0; bi < baseElements.length; bi += 1) {
      if (usedBase.has(bi)) continue;
      const baseEl = baseElements[bi].el;

      if (baseEl.type !== nextEl.type) continue;
      const textScore = diceSimilarity(extractPlainText(baseEl), nextText);
      const posBonus =
        1 -
        Math.abs(bi - ni) /
          Math.max(1, Math.max(baseElements.length, nextElements.length));
      const score = textScore * 0.8 + posBonus * 0.2;

      if (
        (textScore >= similarityThreshold ||
          baseEl.type === 'tr' ||
          baseEl.type === 'td' ||
          baseEl.type === 'th') &&
        score > bestScore
      ) {
        bestScore = score;
        bestBi = bi;
      }
    }

    if (bestBi !== -1) {
      matchedNextToBase.set(ni, bestBi);
      usedBase.add(bestBi);
    }
  }

  const nextElementLookup = new Map<number, number>();

  for (let ni = 0; ni < nextElements.length; ni += 1) {
    nextElementLookup.set(nextElements[ni].index, ni);
  }

  return nextChildren.map((child, childIdx) => {
    if (!ElementApi.isElement(child)) return cloneJson(child);
    const ni = nextElementLookup.get(childIdx);
    const bi = ni !== undefined ? matchedNextToBase.get(ni) : undefined;
    const matchedBase = bi !== undefined ? baseElements[bi].el : undefined;
    const baseId =
      matchedBase &&
      typeof (matchedBase as Readonly<Record<string, unknown>>).id === 'string'
        ? ((matchedBase as Readonly<Record<string, unknown>>).id as string)
        : undefined;

    let chosenId: string;

    if (baseId && !occupied.has(baseId)) {
      chosenId = baseId;
    } else {
      chosenId = mintIdFn(childIdx, child, occupied);
    }
    occupied.add(chosenId);

    const reboundChildren = rebindChildrenRecursive(
      matchedBase ? matchedBase.children : [],
      child.children,
      occupied,
      similarityThreshold,
      mintIdFn
    );
    const rebound = assignElementId(child, chosenId, matchedBase);

    return { ...rebound, children: reboundChildren };
  });
};

/**
 * Full-tree recursive block and descendant element ID rebinding engine.
 * Preserves stable element IDs and `listId`s across external Markdown edits so
 * `extractV4Between` and `#3 computeThreeWayBranchMerge` produce surgical edits
 * instead of whole-document delete+insert churn.
 */
export const rebindDocumentIds = (
  input: RebindDocumentIdsInput
): RebindDocumentIdsResult => {
  const similarityThreshold =
    input.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const mintIdFn =
    input.mintId ??
    ((_index: number, _el: Element, occ: ReadonlySet<string>) =>
      mintRandomElementId(occ));

  const baseBlocks = input.baseDoc.children.filter((node): node is Element =>
    ElementApi.isElement(node)
  );
  const nextBlocks = input.nextDoc.children.filter((node): node is Element =>
    ElementApi.isElement(node)
  );

  const allBaseIds = new Set<string>();

  collectAllElementIds(input.baseDoc.children, allBaseIds);
  if (input.baseDoc.roots) {
    for (const rootNodes of Object.values(input.baseDoc.roots)) {
      if (Array.isArray(rootNodes)) {
        collectAllElementIds(rootNodes, allBaseIds);
      }
    }
  }

  const baseTopIds = baseBlocks.map((block) => {
    const { id } = block as Readonly<Record<string, unknown>>;

    return typeof id === 'string' && id.length > 0 ? id : null;
  });

  const baseHashes = baseBlocks.map(semanticElementHash);
  const nextHashes = nextBlocks.map(semanticElementHash);

  // Detect ambiguous duplicate reductions (e.g. [P("x"), P("x")] -> [P("x")]).
  const baseHashIndices = new Map<string, number[]>();
  const nextHashCounts = new Map<string, number>();

  for (let i = 0; i < baseHashes.length; i += 1) {
    const h = baseHashes[i];
    const list = baseHashIndices.get(h);

    if (list) list.push(i);
    else baseHashIndices.set(h, [i]);
  }
  for (const h of nextHashes) {
    nextHashCounts.set(h, (nextHashCounts.get(h) ?? 0) + 1);
  }

  const ambiguousBaseIds: string[] = [];

  for (const [h, indices] of baseHashIndices.entries()) {
    const nextCount = nextHashCounts.get(h) ?? 0;

    if (indices.length > 1 && nextCount > 0 && nextCount !== indices.length) {
      for (const idx of indices) {
        const id = baseTopIds[idx];

        if (id) ambiguousBaseIds.push(id);
      }
    }
  }

  const matchedNextToBase = new Map<number, number>();
  const usedBase = new Set<number>();
  const explicitNextIds = new Map<number, string>();

  // Pass 0: Honor explicit unique block IDs (from Obsidian ` ^id` or `<block id>`).
  const baseIndexById = new Map<string, number>();

  for (let bi = 0; bi < baseTopIds.length; bi += 1) {
    const id = baseTopIds[bi];

    if (id) baseIndexById.set(id, bi);
  }

  const claimedExplicit = new Set<string>();

  for (let ni = 0; ni < nextBlocks.length; ni += 1) {
    const span = input.nextSpans[ni];
    // Pass 0 trusts ONLY explicit source syntax (e.g. Obsidian `^block-id`), never
    // parser/schema-fitted positional IDs such as `fill.0`, `fill.1`.
    const explicit = span?.explicitBlockId;

    if (explicit && !claimedExplicit.has(explicit)) {
      claimedExplicit.add(explicit);
      explicitNextIds.set(ni, explicit);
      const bi = baseIndexById.get(explicit);

      if (bi !== undefined && !usedBase.has(bi)) {
        matchedNextToBase.set(ni, bi);
        usedBase.add(bi);
      }
    }
  }

  // Pass 1: Exact semantic-hash LCS over remaining blocks.
  const lcsPairs = computeHashLcsPairs(baseHashes, nextHashes);

  for (const [bi, ni] of lcsPairs) {
    if (matchedNextToBase.has(ni) || usedBase.has(bi)) continue;
    matchedNextToBase.set(ni, bi);
    usedBase.add(bi);
  }

  // Pass 2: In-place modified block recovery inside bounded gaps between anchors.
  const anchors: Array<readonly [number, number]> = [
    [-1, -1],
    ...[...matchedNextToBase.entries()]
      .map(([ni, bi]) => [bi, ni] as const)
      .sort((a, b) => a[0] - b[0]),
    [baseBlocks.length, nextBlocks.length],
  ];

  for (let a = 0; a < anchors.length - 1; a += 1) {
    const [baseLo, nextLo] = anchors[a];
    const [baseHi, nextHi] = anchors[a + 1];

    if (baseHi - baseLo <= 1 || nextHi - nextLo <= 1) continue;

    // Score candidate (bi, ni) pairs inside this gap.
    const candidates: Array<{ bi: number; ni: number; score: number }> = [];

    for (let bi = baseLo + 1; bi < baseHi; bi += 1) {
      if (usedBase.has(bi)) continue;
      const baseEl = baseBlocks[bi];
      const baseText = extractPlainText(baseEl);

      for (let ni = nextLo + 1; ni < nextHi; ni += 1) {
        if (matchedNextToBase.has(ni)) continue;
        const nextEl = nextBlocks[ni];

        if (baseEl.type !== nextEl.type) continue;
        const sim = diceSimilarity(baseText, extractPlainText(nextEl));

        if (sim >= similarityThreshold) {
          const distPenalty = Math.abs(bi - baseLo - (ni - nextLo)) * 0.001;

          candidates.push({ bi, ni, score: sim - distPenalty });
        }
      }
    }

    // Prefer higher similarity, breaking ties by earlier index (prefix keeps ID on split, first keeps ID on join).
    candidates.sort((x, y) => y.score - x.score || x.bi - y.bi || x.ni - y.ni);

    for (const candidate of candidates) {
      if (usedBase.has(candidate.bi) || matchedNextToBase.has(candidate.ni)) {
        continue;
      }
      matchedNextToBase.set(candidate.ni, candidate.bi);
      usedBase.add(candidate.bi);
    }
  }

  // Pass 3: Rebind full trees, ensuring zero duplicate IDs across the entire document.
  const occupied = new Set<string>();
  const preservedIds: string[] = [];
  const remintedIds: string[] = [];
  const reboundTopBlocks: Element[] = [];
  const nextSpanEntries: Record<string, BlockSpanEntry> = {};

  // Reserve all IDs from base so freshly minted IDs never collide with CRDT-deleted IDs.
  const mintOccupied = new Set<string>(allBaseIds);

  const safeMint = (idx: number, el: Element): string => {
    const minted = mintIdFn(idx, el, mintOccupied);

    mintOccupied.add(minted);
    occupied.add(minted);

    return minted;
  };

  // Map freshly parsed contiguous `listId`s to their matched base `listId` so inserting
  // a new list item into an existing list inherits the same `listId` instead of splitting it.
  const parsedListIdToBaseListId = new Map<string, string>();

  for (const [ni, bi] of matchedNextToBase.entries()) {
    const nextListId = (nextBlocks[ni] as Readonly<Record<string, unknown>>)
      .listId;
    const baseListId = (baseBlocks[bi] as Readonly<Record<string, unknown>>)
      .listId;

    if (
      typeof nextListId === 'string' &&
      nextListId.length > 0 &&
      typeof baseListId === 'string' &&
      baseListId.length > 0 &&
      !parsedListIdToBaseListId.has(nextListId)
    ) {
      parsedListIdToBaseListId.set(nextListId, baseListId);
    }
  }

  for (let ni = 0; ni < nextBlocks.length; ni += 1) {
    const nextEl = nextBlocks[ni];
    const bi = matchedNextToBase.get(ni);
    const matchedBase = bi !== undefined ? baseBlocks[bi] : undefined;
    const baseId = bi !== undefined ? baseTopIds[bi] : null;
    const explicit = explicitNextIds.get(ni);

    let chosenId: string;

    if (explicit && !occupied.has(explicit)) {
      chosenId = explicit;
      if (baseId === explicit || allBaseIds.has(explicit)) {
        preservedIds.push(chosenId);
      } else {
        remintedIds.push(chosenId);
      }
    } else if (baseId && !occupied.has(baseId)) {
      chosenId = baseId;
      preservedIds.push(chosenId);
    } else {
      chosenId = safeMint(ni, nextEl);
      remintedIds.push(chosenId);
    }
    occupied.add(chosenId);
    mintOccupied.add(chosenId);

    const reboundChildren = rebindChildrenRecursive(
      matchedBase ? matchedBase.children : [],
      nextEl.children,
      occupied,
      similarityThreshold,
      (idx, el) => safeMint(idx, el)
    );
    const reboundEl: Element = {
      ...assignElementId(
        nextEl,
        chosenId,
        matchedBase,
        parsedListIdToBaseListId
      ),
      children: reboundChildren,
    };

    reboundTopBlocks.push(reboundEl);

    const span = input.nextSpans[ni];

    if (span) {
      nextSpanEntries[chosenId] = Object.freeze({
        blockId: chosenId,
        blockIndex: ni,
        encodedHash: span.encodedHash,
        endOffset: span.endOffset,
        ...(span.explicitBlockId !== undefined
          ? { explicitBlockId: span.explicitBlockId }
          : {}),
        fidelity: span.fidelity,
        groupEndOffset: span.groupEndOffset,
        groupStartOffset: span.groupStartOffset,
        rawHash: span.rawHash,
        startOffset: span.startOffset,
      });
    }
  }

  const preservedSet = new Set(preservedIds);
  const deletedIds: string[] = [];

  for (const id of baseTopIds) {
    if (id && !preservedSet.has(id)) {
      deletedIds.push(id);
    }
  }

  const clonedNext = cloneJson(input.nextDoc);
  const nextRecords = getValueRecords(input.nextDoc);
  const reboundDoc: EditorDocumentValue = showsValueRecords(input.nextDoc)
    ? showValueRecords(
        {
          ...clonedNext,
          children: reboundTopBlocks,
        },
        nextRecords
      )
    : withValueRecords(
        {
          ...clonedNext,
          children: reboundTopBlocks,
        },
        nextRecords
      );

  return Object.freeze({
    ambiguousBaseIds: Object.freeze(ambiguousBaseIds),
    blockIdSpanMap: Object.freeze(nextSpanEntries),
    deletedIds: Object.freeze(deletedIds),
    document: reboundDoc,
    preservedIds: Object.freeze(preservedIds),
    remintedIds: Object.freeze(remintedIds),
  });
};
