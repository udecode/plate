import { DiffMatchPatch, DiffOp } from 'diff-match-patch-ts';

import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  sameValue,
} from '../../core';

export { DiffOp };

const sharedDmp = new DiffMatchPatch();
const TEXT_TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
const MAX_TOKEN_CODE = 0xd7_ff;

const semanticDiff = (beforeText: string, afterText: string) => {
  const chunks = sharedDmp.diff_main(beforeText, afterText, false);
  sharedDmp.diff_cleanupSemantic(chunks);
  return chunks;
};

export const semanticWordDiff = (
  beforeText: string,
  afterText: string
): ReadonlyArray<readonly [DiffOp, string]> => {
  if (beforeText === afterText) {
    return beforeText.length > 0 ? [[DiffOp.Equal, beforeText]] : [];
  }
  if (!beforeText.length) return [[DiffOp.Insert, afterText]];
  if (!afterText.length) return [[DiffOp.Delete, beforeText]];
  const tokens: string[] = [];
  const codes = new Map<string, string>();
  const encode = (text: string): string | null => {
    let encoded = '';
    for (const [token] of text.matchAll(TEXT_TOKEN)) {
      let code = codes.get(token);
      if (code === undefined) {
        if (tokens.length > MAX_TOKEN_CODE) return null;
        code = String.fromCharCode(tokens.length);
        tokens.push(token);
        codes.set(token, code);
      }
      encoded += code;
    }
    return encoded;
  };
  const beforeCodes = encode(beforeText);
  const afterCodes = encode(afterText);
  if (beforeCodes === null || afterCodes === null) {
    return semanticDiff(beforeText, afterText);
  }
  return semanticDiff(beforeCodes, afterCodes).map(([op, codesText]) => {
    let text = '';
    for (let at = 0; at < codesText.length; at += 1) {
      text += tokens[codesText.charCodeAt(at)] ?? '';
    }
    return [op, text] as const;
  });
};

const stripElementIds = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(stripElementIds);
  if (node && typeof node === 'object') {
    const rec = node as Record<string, unknown>;
    const isEl = typeof rec.type === 'string' && Array.isArray(rec.children);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(rec)) {
      if (isEl && k === 'id') continue;
      out[k] = stripElementIds(rec[k]);
    }
    return out;
  }
  return node;
};

export const sameNodeIgnoringId = (a: unknown, b: unknown): boolean =>
  sameValue(stripElementIds(a), stripElementIds(b));

const isEmptyTextBlock = (node: Descendant): boolean =>
  isElementNode(node) &&
  node.children.every((ch) => isTextNode(ch) && ch.text.length === 0) &&
  Object.keys(node).every(
    (k) => k === 'type' || k === 'children' || k === 'id'
  );

export const nonChildPropsPatch = (
  beforeEl: ElementNode,
  afterEl: ElementNode
): Record<string, unknown> => {
  const ignored = new Set(['authored', 'children', 'id']);
  const patch: Record<string, unknown> = {};
  for (const k of Object.keys(beforeEl)) {
    if (ignored.has(k)) continue;
    if (!Object.hasOwn(afterEl, k)) {
      patch[k] = undefined;
    }
  }
  for (const k of Object.keys(afterEl)) {
    if (ignored.has(k) || k === 'locked') continue;
    if (
      !Object.hasOwn(beforeEl, k) ||
      !sameValue(
        (beforeEl as Record<string, unknown>)[k],
        (afterEl as Record<string, unknown>)[k]
      )
    ) {
      patch[k] = cloneValue((afterEl as Record<string, unknown>)[k]);
    }
  }
  return patch;
};

export type RootDiffOp =
  | {
      readonly afterBlock: Descendant;
      readonly index: number;
      readonly kind: 'insert';
      readonly order: number;
      readonly root?: string;
    }
  | {
      readonly index: number;
      readonly kind: 'delete';
      readonly order: number;
      readonly root?: string;
    }
  | {
      readonly afterBlock: Descendant;
      readonly beforeBlock: Descendant;
      readonly index: number;
      readonly kind: 'modify';
      readonly order: number;
      readonly root?: string;
    };

export interface ComparisonDocInput {
  readonly after?: { readonly document?: DocumentValue };
  readonly before?: { readonly document?: DocumentValue };
  readonly changes?: ReadonlyArray<{
    readonly afterSpan?: ReadonlyArray<{
      readonly from: number;
      readonly to: number;
    }>;
    readonly beforeSpan?: ReadonlyArray<{
      readonly from: number;
      readonly to: number;
    }>;
    readonly id?: string;
    readonly kind?: string;
  }>;
}

export function planComparisonOps(
  beforeDoc: DocumentValue,
  afterDoc: DocumentValue,
  liveDoc: DocumentValue
): {
  readonly indexMaps: Map<string, number[]>;
  readonly ops: RootDiffOp[];
} {
  const rootNames: Array<string | undefined> = [undefined];
  const allRootKeys = new Set<string>([
    ...Object.keys(beforeDoc.roots ?? {}),
    ...Object.keys(afterDoc.roots ?? {}),
  ]);
  for (const rk of allRootKeys) {
    if (isSafeObjectKey(rk)) rootNames.push(rk);
  }
  const ops: RootDiffOp[] = [];
  const indexMaps = new Map<string, number[]>();

  const rootBlocks = (doc: DocumentValue, root: string | undefined) =>
    root === undefined
      ? doc.children
      : doc.roots && Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : [];
  for (const root of rootNames) {
    const bBlocks = rootBlocks(beforeDoc, root);
    const aBlocks = rootBlocks(afterDoc, root);
    const liveBlocks = rootBlocks(liveDoc, root);
    if (sameNodeIgnoringId(bBlocks, aBlocks)) continue;
    if (
      liveBlocks.length === 0 &&
      bBlocks.length === 0 &&
      aBlocks.length === 0
    ) {
      continue;
    }

    indexMaps.set(
      root ?? '',
      Array.from({ length: bBlocks.length + 1 }, (_, i) => i)
    );

    const matchedAfter = new Set<number>();
    const beforeToAfter = new Map<number, number>();

    // 1. Trim identical prefix and suffix (ignoring ephemeral element ids).
    let prefixLen = 0;
    const minBlocks = Math.min(bBlocks.length, aBlocks.length);
    while (
      prefixLen < minBlocks &&
      sameNodeIgnoringId(bBlocks[prefixLen], aBlocks[prefixLen])
    ) {
      beforeToAfter.set(prefixLen, prefixLen);
      matchedAfter.add(prefixLen);
      prefixLen += 1;
    }
    let suffixLen = 0;
    while (
      suffixLen < minBlocks - prefixLen &&
      sameNodeIgnoringId(
        bBlocks[bBlocks.length - 1 - suffixLen],
        aBlocks[aBlocks.length - 1 - suffixLen]
      )
    ) {
      const bi = bBlocks.length - 1 - suffixLen;
      const ai = aBlocks.length - 1 - suffixLen;
      beforeToAfter.set(bi, ai);
      matchedAfter.add(ai);
      suffixLen += 1;
    }

    // 2. Align middle range using weighted LCS over exact content matches
    // (ignoring ephemeral ids) and matching explicit element ids.
    const bStart = prefixLen;
    const bEnd = bBlocks.length - suffixLen;
    const aStart = prefixLen;
    const aEnd = aBlocks.length - suffixLen;
    const m = bEnd - bStart;
    const n = aEnd - aStart;
    const anchors: Array<readonly [number, number]> = [];

    if (m > 0 && n > 0 && m * n <= 250_000) {
      const readBlockId = (node: Descendant) =>
        isElementNode(node) && typeof node.id === 'string' && node.id.length > 0
          ? node.id
          : null;
      const bSlice = bBlocks.slice(bStart, bEnd);
      const aSlice = aBlocks.slice(aStart, aEnd);
      const bIds = bSlice.map(readBlockId);
      const aIds = aSlice.map(readBlockId);
      const bStripped = bSlice.map(stripElementIds);
      const aStripped = aSlice.map(stripElementIds);
      const bNonEmpty = bSlice.map((b) => !isEmptyTextBlock(b));

      const dp: Uint32Array[] = Array.from(
        { length: m + 1 },
        () => new Uint32Array(n + 1)
      );
      const matchWeight = (i: number, j: number): number => {
        const sameContent = sameValue(bStripped[i], aStripped[j]);
        const sameId = bIds[i] !== null && bIds[i] === aIds[j];
        if (sameContent) {
          return (bNonEmpty[i] ? 10 : 1) + (sameId ? 2 : 0);
        }
        if (sameId) return 5;
        return 0;
      };
      for (let i = m - 1; i >= 0; i -= 1) {
        const row = dp[i];
        const nextRow = dp[i + 1];
        for (let j = n - 1; j >= 0; j -= 1) {
          const w = matchWeight(i, j);
          const diag = w > 0 ? w + nextRow[j + 1] : 0;
          const bestSkip = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
          row[j] = diag > bestSkip ? diag : bestSkip;
        }
      }
      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        const w = matchWeight(i, j);
        if (w > 0 && dp[i][j] === w + dp[i + 1][j + 1]) {
          anchors.push([bStart + i, aStart + j]);
          beforeToAfter.set(bStart + i, aStart + j);
          matchedAfter.add(aStart + j);
          i += 1;
          j += 1;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          i += 1;
        } else {
          j += 1;
        }
      }
    }

    // 3. Pair unmatched blocks inside each anchor gap (same-type preferred)
    // so modified paragraphs/blocks still inline-diff while keeping matched
    // unchanged blocks intact.
    const gapBounds: Array<readonly [number, number, number, number]> = [];
    let prevBi = bStart;
    let prevAi = aStart;
    for (const [bi, ai] of anchors) {
      gapBounds.push([prevBi, bi, prevAi, ai]);
      prevBi = bi + 1;
      prevAi = ai + 1;
    }
    gapBounds.push([prevBi, bEnd, prevAi, aEnd]);

    for (const [gb0, gb1, ga0, ga1] of gapBounds) {
      const gm = gb1 - gb0;
      const gn = ga1 - ga0;
      if (gm <= 0 || gn <= 0) continue;
      const pairCount = Math.min(gm, gn);
      for (let k = 0; k < pairCount; k += 1) {
        const bi = gb0 + k;
        const ai = ga0 + k;
        beforeToAfter.set(bi, ai);
        matchedAfter.add(ai);
      }
    }

    const rootOps: RootDiffOp[] = [];

    // Emit modifications & deletions on existing before blocks.
    for (let bi = 0; bi < bBlocks.length; bi += 1) {
      const ai = beforeToAfter.get(bi);
      if (ai === undefined) {
        rootOps.push({
          index: bi,
          kind: 'delete',
          order: bi * 2 + 1,
          ...(root ? { root } : {}),
        });
      } else if (!sameNodeIgnoringId(bBlocks[bi], aBlocks[ai])) {
        rootOps.push({
          afterBlock: aBlocks[ai],
          beforeBlock: bBlocks[bi],
          index: bi,
          kind: 'modify',
          order: bi * 2 + 1,
          ...(root ? { root } : {}),
        });
      }
    }

    const afterToBefore = new Map<number, number>();
    for (const [bi, ai] of beforeToAfter) afterToBefore.set(ai, bi);
    for (let ai = 0; ai < aBlocks.length; ai += 1) {
      if (matchedAfter.has(ai)) continue;
      let targetBeforeIdx = bBlocks.length;
      for (let scanAi = ai + 1; scanAi < aBlocks.length; scanAi += 1) {
        const foundBi = afterToBefore.get(scanAi);
        if (foundBi !== undefined) {
          targetBeforeIdx = foundBi;
          break;
        }
      }
      rootOps.push({
        afterBlock: aBlocks[ai],
        index: targetBeforeIdx,
        kind: 'insert',
        order: targetBeforeIdx * 2,
        ...(root ? { root } : {}),
      });
    }

    rootOps.sort((a, b) => a.order - b.order);
    ops.push(...rootOps);
  }

  return { indexMaps, ops };
}
