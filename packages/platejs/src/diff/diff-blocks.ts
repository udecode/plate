import {
  type Descendant,
  getPlainText,
  isElementNode,
  sameValue,
} from '../core';
import {
  buildModifiedBlockEffects,
  collectTextLeaves,
  computeBlockTokenOffsets,
  documentElementIdCoverage,
  extractElementProps,
  mergeTextRuns,
  reconcileRootNodes,
  reconcileUnmatchedChildren,
  sameNodeIgnoringId,
  scanElementIds,
  stripDocumentElementIds,
  tokenSizeOf,
} from './diff-inline';
import {
  changeBlockMeta,
  type ComparedChange,
  type CompareInput,
  type Comparison,
  type ComparisonDocument,
  type ComparisonEffect,
  type ComparisonSnapshot,
  type ComparisonSpan,
  createAbortError,
  hashKey,
  nodeIdOf,
  readRootNodes,
  schemaIdentityOf,
  toComparisonDocument,
} from './diff-types';

function normalizeWhitespace(text: string): string {
  return text.trim().replaceAll(/\s+/gu, ' ');
}

function matchesSplitOrJoin(
  whole: Descendant,
  parts: readonly Descendant[]
): boolean {
  if (parts.length < 2) return false;
  const wholeText = getPlainText([whole]);
  if (wholeText.trim().length === 0) return false;
  const partTexts = parts.map((p) => getPlainText([p]));
  if (partTexts.every((t) => t.trim().length === 0)) return false;
  if (partTexts.join('') === wholeText) return true;
  return (
    normalizeWhitespace(partTexts.join(' ')) === normalizeWhitespace(wholeText)
  );
}

function isNonEmptyBlock(node: Descendant): boolean {
  if (getPlainText([node]).trim().length > 0) return true;
  return (
    isElementNode(node) && Object.keys(extractElementProps(node)).length > 0
  );
}

const SIMILARITY_WORD = /[\p{L}\p{M}\p{N}]+/gu;

function normalizedBlockWords(node: Descendant): string[] {
  return (
    getPlainText([node])
      .normalize('NFC')
      .toLowerCase()
      .match(SIMILARITY_WORD) ?? []
  );
}

function blockTextSimilarity(a: Descendant, b: Descendant): number {
  const wordsA = normalizedBlockWords(a);
  const wordsB = normalizedBlockWords(b);
  if (wordsA.length === 0 || wordsB.length === 0) return 0;
  const countsB = new Map<string, number>();
  for (const w of wordsB) {
    countsB.set(w, (countsB.get(w) ?? 0) + 1);
  }
  let shared = 0;
  for (const w of wordsA) {
    const count = countsB.get(w) ?? 0;
    if (count > 0) {
      shared += 1;
      countsB.set(w, count - 1);
    }
  }
  return (2 * shared) / (wordsA.length + wordsB.length);
}

interface IndexedNode {
  readonly index: number;
  readonly node: Descendant;
}

interface BlockRegion {
  readonly added: IndexedNode[];
  readonly anchorAfter: number;
  readonly anchorBefore: number;
  readonly removed: IndexedNode[];
}

function computeBlockRegions(
  before: readonly Descendant[],
  after: readonly Descendant[],
  equal: (a: Descendant, b: Descendant) => boolean
): {
  readonly equalPairs: Array<readonly [number, number]>;
  readonly regions: BlockRegion[];
} {
  const m = before.length;
  const n = after.length;
  const equalPairs: Array<readonly [number, number]> = [];
  const regions: BlockRegion[] = [];

  let prefix = 0;
  while (prefix < m && prefix < n && equal(before[prefix], after[prefix])) {
    equalPairs.push([prefix, prefix]);
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    equal(before[m - 1 - suffix], after[n - 1 - suffix])
  ) {
    suffix += 1;
  }
  const bLen = m - prefix - suffix;
  const aLen = n - prefix - suffix;

  if (bLen === 0 && aLen > 0) {
    regions.push({
      added: Array.from({ length: aLen }, (_, j) => ({
        index: prefix + j,
        node: after[prefix + j],
      })),
      anchorAfter: prefix,
      anchorBefore: prefix,
      removed: [],
    });
  } else if (aLen === 0 && bLen > 0) {
    regions.push({
      added: [],
      anchorAfter: prefix,
      anchorBefore: prefix,
      removed: Array.from({ length: bLen }, (_, i) => ({
        index: prefix + i,
        node: before[prefix + i],
      })),
    });
  } else if (bLen > 0 && aLen > 0) {
    if (bLen * aLen <= 250_000) {
      const dp = new Int32Array((bLen + 1) * (aLen + 1));
      const stride = aLen + 1;
      for (let i = bLen - 1; i >= 0; i -= 1) {
        for (let j = aLen - 1; j >= 0; j -= 1) {
          if (equal(before[prefix + i], after[prefix + j])) {
            dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
          } else {
            const down = dp[(i + 1) * stride + j];
            const right = dp[i * stride + (j + 1)];
            dp[i * stride + j] = down >= right ? down : right;
          }
        }
      }
      let removed: IndexedNode[] = [];
      let added: IndexedNode[] = [];
      let regionBefore = prefix;
      let regionAfter = prefix;
      const flush = (): void => {
        if (removed.length > 0 || added.length > 0) {
          regions.push({
            added,
            anchorAfter: regionAfter,
            anchorBefore: regionBefore,
            removed,
          });
          removed = [];
          added = [];
        }
      };
      let i = 0;
      let j = 0;
      while (i < bLen || j < aLen) {
        if (
          i < bLen &&
          j < aLen &&
          equal(before[prefix + i], after[prefix + j])
        ) {
          flush();
          equalPairs.push([prefix + i, prefix + j]);
          i += 1;
          j += 1;
          regionBefore = prefix + i;
          regionAfter = prefix + j;
        } else if (
          j < aLen &&
          (i === bLen || dp[i * stride + (j + 1)] >= dp[(i + 1) * stride + j])
        ) {
          if (removed.length === 0 && added.length === 0) {
            regionBefore = prefix + i;
            regionAfter = prefix + j;
          }
          added.push({ index: prefix + j, node: after[prefix + j] });
          j += 1;
        } else {
          if (removed.length === 0 && added.length === 0) {
            regionBefore = prefix + i;
            regionAfter = prefix + j;
          }
          removed.push({ index: prefix + i, node: before[prefix + i] });
          i += 1;
        }
      }
      flush();
    } else {
      const max = Math.max(bLen, aLen);
      for (let k = 0; k < max; k += 1) {
        const b = k < bLen ? before[prefix + k] : undefined;
        const a = k < aLen ? after[prefix + k] : undefined;
        if (b !== undefined && a !== undefined && equal(b, a)) {
          equalPairs.push([prefix + k, prefix + k]);
        } else {
          regions.push({
            added: a !== undefined ? [{ index: prefix + k, node: a }] : [],
            anchorAfter: prefix + k,
            anchorBefore: prefix + k,
            removed: b !== undefined ? [{ index: prefix + k, node: b }] : [],
          });
        }
      }
    }
  }

  for (let s = suffix - 1; s >= 0; s -= 1) {
    equalPairs.push([m - 1 - s, n - 1 - s]);
  }
  return { equalPairs, regions };
}

interface PendingRootChange {
  readonly afterCount: number;
  readonly afterIndex: number;
  readonly afterSpan: readonly ComparisonSpan[];
  readonly beforeCount: number;
  readonly beforeIndex: number;
  readonly beforeSpan: readonly ComparisonSpan[];
  readonly buildEffects: (
    nextId: () => string,
    nextMoveId: () => string
  ) => readonly ComparisonEffect[];
  readonly isMove?: boolean;
  readonly sortAfter: number;
  readonly sortBefore: number;
  readonly targetBeforeIndex?: number;
}

function analyzeRootDiff(
  root: string | null,
  beforeNodes: readonly Descendant[],
  afterNodes: readonly Descendant[],
  equal: (a: Descendant, b: Descendant) => boolean,
  authoritativeIds: boolean
): {
  readonly matchedPairs: Array<readonly [number, number]>;
  readonly pendingChanges: PendingRootChange[];
} {
  const beforeOffsets = computeBlockTokenOffsets(beforeNodes);
  const afterOffsets = computeBlockTokenOffsets(afterNodes);
  const spanForBefore = (index: number): ComparisonSpan =>
    Object.freeze({
      from: beforeOffsets[index],
      root,
      to: beforeOffsets[index + 1],
    });
  const spanForAfter = (index: number): ComparisonSpan =>
    Object.freeze({
      from: afterOffsets[index],
      root,
      to: afterOffsets[index + 1],
    });

  const { equalPairs, regions } = computeBlockRegions(
    beforeNodes,
    afterNodes,
    equal
  );
  const matchedPairs: Array<readonly [number, number]> = [...equalPairs];
  const pendingChanges: PendingRootChange[] = [];
  const unmatchedRemoved: Array<IndexedNode & { anchorAfter: number }> = [];
  const unmatchedAdded: Array<IndexedNode & { anchorBefore: number }> = [];

  const pushSplitOrJoin = (
    kind: 'join' | 'split',
    bList: readonly IndexedNode[],
    aList: readonly IndexedNode[]
  ): void => {
    const beforeSpan = Object.freeze(
      bList.map((item) => spanForBefore(item.index))
    );
    const afterSpan = Object.freeze(
      aList.map((item) => spanForAfter(item.index))
    );
    matchedPairs.push([bList[0].index, aList[0].index]);
    pendingChanges.push({
      afterCount: aList.length,
      afterIndex: aList[0].index,
      afterSpan,
      beforeCount: bList.length,
      beforeIndex: bList[0].index,
      beforeSpan,
      buildEffects: (nextId) => {
        const effects: ComparisonEffect[] = [
          Object.freeze({
            after: afterSpan,
            before: beforeSpan,
            id: nextId(),
            kind,
            parts: kind === 'split' ? aList.length : bList.length,
          }),
        ];
        const beforeElProps = bList.map((item) =>
          isElementNode(item.node)
            ? extractElementProps(item.node)
            : Object.freeze({})
        );
        const afterElProps = aList.map((item) =>
          isElementNode(item.node)
            ? extractElementProps(item.node)
            : Object.freeze({})
        );
        const beforeRuns = bList.flatMap((item) =>
          mergeTextRuns(collectTextLeaves(item.node, beforeOffsets[item.index]))
        );
        const afterRuns = aList.flatMap((item) =>
          mergeTextRuns(collectTextLeaves(item.node, afterOffsets[item.index]))
        );
        const baseElProps =
          kind === 'split' ? beforeElProps[0] : afterElProps[0];
        const elPropsChanged =
          kind === 'split'
            ? afterElProps.some((p) => !sameValue(p, baseElProps))
            : beforeElProps.some((p) => !sameValue(p, baseElProps));
        const hasNonEmptyMarks =
          beforeRuns.some((r) => Object.keys(r.marks).length > 0) ||
          afterRuns.some((r) => Object.keys(r.marks).length > 0);
        const marksChanged =
          hasNonEmptyMarks &&
          !sameValue(
            beforeRuns.map((r) => r.marks),
            afterRuns.map((r) => r.marks)
          );
        if (elPropsChanged || marksChanged) {
          effects.push(
            Object.freeze({
              after: afterSpan,
              afterProperties: Object.freeze([
                ...afterElProps,
                ...afterRuns.map((r) => r.marks),
              ]),
              before: beforeSpan,
              beforeProperties: Object.freeze([
                ...beforeElProps,
                ...beforeRuns.map((r) => r.marks),
              ]),
              id: nextId(),
              kind: 'property' as const,
            })
          );
        }
        return Object.freeze(effects);
      },
      sortAfter: aList[0].index,
      sortBefore: bList[0].index,
    });
  };

  const pushModified = (bItem: IndexedNode, aItem: IndexedNode): void => {
    const beforeSpan = Object.freeze([spanForBefore(bItem.index)]);
    const afterSpan = Object.freeze([spanForAfter(aItem.index)]);
    matchedPairs.push([bItem.index, aItem.index]);
    pendingChanges.push({
      afterCount: 1,
      afterIndex: aItem.index,
      afterSpan,
      beforeCount: 1,
      beforeIndex: bItem.index,
      beforeSpan,
      buildEffects: (nextId) =>
        buildModifiedBlockEffects(
          nextId,
          bItem.node,
          beforeSpan,
          aItem.node,
          afterSpan,
          root
        ),
      sortAfter: aItem.index,
      sortBefore: bItem.index,
    });
  };

  for (const region of regions) {
    const { added, anchorAfter, anchorBefore, removed } = region;
    if (
      removed.length === 1 &&
      added.length >= 2 &&
      matchesSplitOrJoin(
        removed[0].node,
        added.map((a) => a.node)
      )
    ) {
      pushSplitOrJoin('split', removed, added);
      continue;
    }
    if (
      removed.length >= 2 &&
      added.length === 1 &&
      matchesSplitOrJoin(
        added[0].node,
        removed.map((r) => r.node)
      )
    ) {
      pushSplitOrJoin('join', removed, added);
      continue;
    }
    if (removed.length === 1 && added.length === 1) {
      pushModified(removed[0], added[0]);
      continue;
    }
    if (removed.length > 0 && added.length > 0) {
      const usedR = new Set<number>();
      const usedA = new Set<number>();
      const regionCandidates: Array<{
        aPos: number;
        rPos: number;
        score: number;
      }> = [];
      for (let rPos = 0; rPos < removed.length; rPos += 1) {
        const rId = nodeIdOf(removed[rPos].node);
        for (let aPos = 0; aPos < added.length; aPos += 1) {
          const aId = nodeIdOf(added[aPos].node);
          if (rId !== null && rId === aId) {
            regionCandidates.push({ aPos, rPos, score: 2 });
            continue;
          }
          const sim = blockTextSimilarity(removed[rPos].node, added[aPos].node);
          if (sim >= 0.3) {
            regionCandidates.push({ aPos, rPos, score: sim });
          }
        }
      }
      regionCandidates.sort(
        (x, y) => y.score - x.score || x.rPos - y.rPos || x.aPos - y.aPos
      );
      const pairedInRegion: Array<{
        readonly aIndex: number;
        readonly rIndex: number;
      }> = [];
      for (const c of regionCandidates) {
        if (usedR.has(c.rPos) || usedA.has(c.aPos)) continue;
        usedR.add(c.rPos);
        usedA.add(c.aPos);
        pairedInRegion.push({
          aIndex: added[c.aPos].index,
          rIndex: removed[c.rPos].index,
        });
        pushModified(removed[c.rPos], added[c.aPos]);
      }
      const remLeft = removed.filter((_, idx) => !usedR.has(idx));
      const addLeft = added.filter((_, idx) => !usedA.has(idx));
      const pairs = Math.min(remLeft.length, addLeft.length);
      for (let p = 0; p < pairs; p += 1) {
        pairedInRegion.push({
          aIndex: addLeft[p].index,
          rIndex: remLeft[p].index,
        });
        pushModified(remLeft[p], addLeft[p]);
      }
      for (let p = pairs; p < remLeft.length; p += 1) {
        unmatchedRemoved.push({ ...remLeft[p], anchorAfter });
      }
      for (let p = pairs; p < addLeft.length; p += 1) {
        const addItem = addLeft[p];
        let itemAnchorBefore = anchorBefore;
        let bestAfter = -1;
        for (const pair of pairedInRegion) {
          if (pair.aIndex < addItem.index && pair.aIndex > bestAfter) {
            bestAfter = pair.aIndex;
            itemAnchorBefore = pair.rIndex + 1;
          }
        }
        unmatchedAdded.push({ ...addItem, anchorBefore: itemAnchorBefore });
      }
      continue;
    }
    for (const item of removed) {
      unmatchedRemoved.push({ ...item, anchorAfter });
    }
    for (const item of added) {
      unmatchedAdded.push({ ...item, anchorBefore });
    }
  }

  // Pair unmatched removed + added blocks as moves (by id, exact content, or similarity).
  const movedR = new Set<number>();
  const movedA = new Set<number>();
  if (unmatchedRemoved.length > 0 && unmatchedAdded.length > 0) {
    const moveCandidates: Array<{
      aPos: number;
      priority: number;
      rPos: number;
      score: number;
    }> = [];
    for (let rPos = 0; rPos < unmatchedRemoved.length; rPos += 1) {
      const rNode = unmatchedRemoved[rPos].node;
      const rId = nodeIdOf(rNode);
      const rNonEmpty = isNonEmptyBlock(rNode);
      for (let aPos = 0; aPos < unmatchedAdded.length; aPos += 1) {
        const aNode = unmatchedAdded[aPos].node;
        const aId = nodeIdOf(aNode);
        const sameType =
          isElementNode(rNode) && isElementNode(aNode)
            ? rNode.type === aNode.type
            : !isElementNode(rNode) && !isElementNode(aNode);
        if (rId !== null && rId === aId && (authoritativeIds || sameType)) {
          moveCandidates.push({ aPos, priority: 3, rPos, score: 1 });
          continue;
        }
        if (rNonEmpty && sameNodeIgnoringId(rNode, aNode)) {
          moveCandidates.push({ aPos, priority: 2, rPos, score: 1 });
          continue;
        }
        if (rNonEmpty && isNonEmptyBlock(aNode)) {
          const sim = blockTextSimilarity(rNode, aNode);
          if ((sameType && sim >= 0.58) || sim >= 0.8) {
            moveCandidates.push({ aPos, priority: 1, rPos, score: sim });
          }
        }
      }
    }
    moveCandidates.sort(
      (x, y) =>
        y.priority - x.priority ||
        y.score - x.score ||
        unmatchedRemoved[x.rPos].index - unmatchedRemoved[y.rPos].index ||
        unmatchedAdded[x.aPos].index - unmatchedAdded[y.aPos].index
    );
    for (const c of moveCandidates) {
      if (movedR.has(c.rPos) || movedA.has(c.aPos)) continue;
      movedR.add(c.rPos);
      movedA.add(c.aPos);
      const rItem = unmatchedRemoved[c.rPos];
      const aItem = unmatchedAdded[c.aPos];
      const beforeSpan = Object.freeze([spanForBefore(rItem.index)]);
      const afterSpan = Object.freeze([spanForAfter(aItem.index)]);
      const nodeId = nodeIdOf(rItem.node) ?? undefined;
      matchedPairs.push([rItem.index, aItem.index]);
      pendingChanges.push({
        afterCount: 1,
        afterIndex: aItem.index,
        afterSpan,
        beforeCount: 1,
        beforeIndex: rItem.index,
        beforeSpan,
        buildEffects: (nextId, nextMoveId) => {
          const moveEffect: ComparisonEffect = Object.freeze({
            after: afterSpan,
            before: beforeSpan,
            id: nextId(),
            kind: 'move' as const,
            moveId: nextMoveId(),
            ...(nodeId !== undefined ? { nodeId } : {}),
            sourcePath: Object.freeze([rItem.index]),
            sourceRoot: root,
            targetPath: Object.freeze([aItem.index]),
            targetRoot: root,
            unit: 'block' as const,
          });
          if (sameNodeIgnoringId(rItem.node, aItem.node)) {
            return Object.freeze([moveEffect]);
          }
          const inner = buildModifiedBlockEffects(
            nextId,
            rItem.node,
            beforeSpan,
            aItem.node,
            afterSpan,
            root,
            false
          );
          return Object.freeze([moveEffect, ...inner]);
        },
        isMove: true,
        sortAfter: aItem.index,
        sortBefore: rItem.index,
        targetBeforeIndex: aItem.anchorBefore,
      });
    }
  }

  for (let rPos = 0; rPos < unmatchedRemoved.length; rPos += 1) {
    if (movedR.has(rPos)) continue;
    const item = unmatchedRemoved[rPos];
    const beforeSpan = Object.freeze([spanForBefore(item.index)]);
    const afterSpan = Object.freeze([] as ComparisonSpan[]);
    pendingChanges.push({
      afterCount: 0,
      afterIndex: item.anchorAfter,
      afterSpan,
      beforeCount: 1,
      beforeIndex: item.index,
      beforeSpan,
      buildEffects: (nextId) =>
        Object.freeze([
          Object.freeze({
            after: afterSpan,
            before: beforeSpan,
            beforeText: getPlainText([item.node]),
            id: nextId(),
            kind: 'delete' as const,
          }),
        ]),
      sortAfter: item.anchorAfter,
      sortBefore: item.index,
    });
  }

  for (let aPos = 0; aPos < unmatchedAdded.length; aPos += 1) {
    if (movedA.has(aPos)) continue;
    const item = unmatchedAdded[aPos];
    const beforeSpan = Object.freeze([] as ComparisonSpan[]);
    const afterSpan = Object.freeze([spanForAfter(item.index)]);
    pendingChanges.push({
      afterCount: 1,
      afterIndex: item.index,
      afterSpan,
      beforeCount: 0,
      beforeIndex: item.anchorBefore,
      beforeSpan,
      buildEffects: (nextId) =>
        Object.freeze([
          Object.freeze({
            after: afterSpan,
            afterText: getPlainText([item.node]),
            before: beforeSpan,
            id: nextId(),
            kind: 'insert' as const,
          }),
        ]),
      sortAfter: item.index,
      sortBefore: item.anchorBefore,
    });
  }

  pendingChanges.sort(
    (a, b) => a.sortBefore - b.sortBefore || a.sortAfter - b.sortAfter
  );

  return { matchedPairs, pendingChanges };
}

/** Computes a structured comparison between before and after document inputs. */
export function compare<
  V extends readonly Descendant[] = readonly Descendant[],
>(input: CompareInput<V>): Promise<Comparison<V>> {
  if (input.signal?.aborted) {
    return Promise.reject(createAbortError('Comparison aborted'));
  }
  const beforeDoc = toComparisonDocument<V>(input.before);
  const rawAfterDoc = toComparisonDocument<V>(input.after);

  const assertDocument =
    input.schema &&
    typeof input.schema === 'object' &&
    'assertDocument' in input.schema &&
    typeof input.schema.assertDocument === 'function'
      ? (
          input.schema as {
            assertDocument: (
              doc: unknown,
              options?: Readonly<Record<string, unknown>>
            ) => unknown;
          }
        ).assertDocument
      : null;
  if (assertDocument) {
    try {
      const assertOptions = {
        unknownElements: 'reject' as const,
        unknownRecords: input.unknownRecords ?? 'preserve',
      };
      assertDocument(beforeDoc, assertOptions);
      assertDocument(rawAfterDoc, assertOptions);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  const beforeIdCoverage = documentElementIdCoverage(beforeDoc);
  const afterIdCoverage = documentElementIdCoverage(rawAfterDoc);
  const authoritativeIds =
    input.identity === 'authoritative' &&
    beforeIdCoverage === 'all' &&
    afterIdCoverage === 'all';
  const reconcilesIds = !authoritativeIds && beforeIdCoverage !== 'none';
  const equalNodes = authoritativeIds ? sameValue : sameNodeIgnoringId;

  const beforeRoots = beforeDoc.roots ?? {};
  const rawAfterRoots = rawAfterDoc.roots ?? {};
  const createRoots = new Set<string>(
    Object.keys(rawAfterRoots)
      .filter((k) => !Object.hasOwn(beforeRoots, k))
      .sort()
  );
  const deleteRoots = new Set<string>(
    Object.keys(beforeRoots)
      .filter((k) => !Object.hasOwn(rawAfterRoots, k))
      .sort()
  );
  const sharedRoots = Object.keys(beforeRoots)
    .filter((k) => Object.hasOwn(rawAfterRoots, k))
    .sort();

  const mainAnalysis = analyzeRootDiff(
    null,
    beforeDoc.children,
    rawAfterDoc.children,
    equalNodes,
    authoritativeIds
  );
  const sharedRootAnalyses = sharedRoots.map((root) => ({
    analysis: analyzeRootDiff(
      root,
      readRootNodes(beforeRoots, root),
      readRootNodes(rawAfterRoots, root),
      equalNodes,
      authoritativeIds
    ),
    root,
  }));

  let afterDoc: ComparisonDocument<V>;
  if (reconcilesIds) {
    const used = new Set<string>();
    scanElementIds(beforeDoc.children, (id) => {
      if (id !== null) used.add(id);
    });
    for (const root of Object.keys(beforeRoots).sort()) {
      scanElementIds(readRootNodes(beforeRoots, root), (id) => {
        if (id !== null) used.add(id);
      });
    }
    const claimedMatched = new Set<string>();
    const mintMissing = beforeIdCoverage === 'all';
    let fillSeq = 0;
    const draw = (): string => {
      while (used.has(`fill.${fillSeq}`)) fillSeq += 1;
      const id = `fill.${fillSeq}`;
      used.add(id);
      fillSeq += 1;
      return id;
    };
    const reconciledChildren = reconcileRootNodes(
      beforeDoc.children,
      rawAfterDoc.children,
      mainAnalysis.matchedPairs,
      used,
      claimedMatched,
      mintMissing,
      draw
    ) as unknown as V;
    const afterRootKeys = Object.keys(rawAfterRoots).sort();
    const sharedPairMap = new Map(
      sharedRootAnalyses.map(({ analysis, root }) => [
        root,
        analysis.matchedPairs,
      ])
    );
    const reconciledRoots =
      afterRootKeys.length > 0
        ? Object.freeze(
            Object.fromEntries(
              afterRootKeys.map((root) => {
                const pairs = sharedPairMap.get(root);
                return [
                  root,
                  pairs
                    ? reconcileRootNodes(
                        readRootNodes(beforeRoots, root),
                        readRootNodes(rawAfterRoots, root),
                        pairs,
                        used,
                        claimedMatched,
                        mintMissing,
                        draw
                      )
                    : reconcileUnmatchedChildren(
                        readRootNodes(rawAfterRoots, root),
                        used,
                        mintMissing,
                        draw
                      ),
                ];
              })
            )
          )
        : undefined;
    afterDoc = Object.freeze({
      children: reconciledChildren,
      ...(reconciledRoots ? { roots: reconciledRoots } : {}),
    });
  } else if (!authoritativeIds && afterIdCoverage !== 'none') {
    afterDoc = stripDocumentElementIds(rawAfterDoc);
  } else {
    afterDoc = rawAfterDoc;
  }

  const schemaId = schemaIdentityOf(input.schema);
  const beforeSnap: ComparisonSnapshot<V> = Object.freeze({
    document: beforeDoc,
    envelopeFingerprint: null,
    schema: schemaId,
  });
  const afterSnap: ComparisonSnapshot<V> = Object.freeze({
    document: afterDoc,
    envelopeFingerprint: null,
    schema: schemaId,
  });

  const cmpId = `cmp:${hashKey(JSON.stringify([beforeDoc, afterDoc]))}`;
  const changes: ComparedChange[] = [];
  let moveSeq = 0;
  const nextMoveId = (): string => {
    const id = `${cmpId}:move:${moveSeq}`;
    moveSeq += 1;
    return id;
  };

  const materializePending = (items: readonly PendingRootChange[]): void => {
    for (const item of items) {
      const idx = changes.length;
      let effectSeq = 0;
      const nextEffectId = (): string => {
        const id =
          effectSeq === 0
            ? `${cmpId}:effect:${idx}`
            : `${cmpId}:effect:${idx}:${effectSeq}`;
        effectSeq += 1;
        return id;
      };
      const effects = item.buildEffects(nextEffectId, nextMoveId);
      const change = Object.freeze({
        after: item.afterSpan,
        before: item.beforeSpan,
        correspondence: Object.freeze([
          Object.freeze({
            after: item.afterSpan,
            before: item.beforeSpan,
            kind: 'primary' as const,
          }),
        ]),
        effects,
        id: `${cmpId}:change:${idx}`,
        requiredChangeIds: Object.freeze([]),
      });
      changeBlockMeta.set(change, {
        afterCount: item.afterCount,
        afterIndex: item.afterIndex,
        beforeCount: item.beforeCount,
        beforeIndex: item.beforeIndex,
        ...(item.isMove
          ? { isMove: true, targetBeforeIndex: item.targetBeforeIndex }
          : {}),
      });
      changes.push(change);
    }
  };

  materializePending(mainAnalysis.pendingChanges);
  for (const { analysis } of sharedRootAnalyses) {
    materializePending(analysis.pendingChanges);
  }

  const afterRoots = afterDoc.roots ?? {};
  for (const root of createRoots) {
    const idx = changes.length;
    const afterRootNodes = Object.hasOwn(afterRoots, root)
      ? (afterRoots[root] ?? [])
      : [];
    const afterLen = afterRootNodes.reduce(
      (sum, node) => sum + tokenSizeOf(node),
      0
    );
    const afterSpan = Object.freeze([
      Object.freeze({ from: 0, root, to: afterLen }),
    ]);
    changes.push(
      Object.freeze({
        after: afterSpan,
        before: Object.freeze([]),
        correspondence: Object.freeze([]),
        effects: Object.freeze([
          Object.freeze({
            after: afterSpan,
            before: Object.freeze([]),
            id: `${cmpId}:effect:${idx}`,
            kind: 'root-create' as const,
            root,
          }),
        ]),
        id: `${cmpId}:change:${idx}`,
        requiredChangeIds: Object.freeze([]),
      })
    );
  }
  for (const root of deleteRoots) {
    const idx = changes.length;
    const beforeRootNodes = Object.hasOwn(beforeRoots, root)
      ? (beforeRoots[root] ?? [])
      : [];
    const beforeLen = beforeRootNodes.reduce(
      (sum, node) => sum + tokenSizeOf(node),
      0
    );
    const beforeSpan = Object.freeze([
      Object.freeze({ from: 0, root, to: beforeLen }),
    ]);
    changes.push(
      Object.freeze({
        after: Object.freeze([]),
        before: beforeSpan,
        correspondence: Object.freeze([]),
        effects: Object.freeze([
          Object.freeze({
            after: Object.freeze([]),
            before: beforeSpan,
            id: `${cmpId}:effect:${idx}`,
            kind: 'root-delete' as const,
            root,
          }),
        ]),
        id: `${cmpId}:change:${idx}`,
        requiredChangeIds: Object.freeze([]),
      })
    );
  }

  return Promise.resolve(
    Object.freeze({
      after: afterSnap,
      before: beforeSnap,
      change: Object.freeze({
        createRoots,
        deleteRoots,
        empty: changes.length === 0,
      }),
      changes: Object.freeze(changes),
      diagnostics: Object.freeze([]),
      id: cmpId,
    })
  );
}
