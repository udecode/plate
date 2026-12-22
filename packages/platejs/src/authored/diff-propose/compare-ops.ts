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

export const DiffOp = {
  Delete: -1,
  Equal: 0,
  Insert: 1,
} as const;

export type DiffOp = (typeof DiffOp)[keyof typeof DiffOp];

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

const wordDiffTokenRe =
  /(?:\p{Sc})?\p{N}+(?:[.,]\p{N}+)*%?|[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*|\s+|./gsu;

const MYERS_MAX_EDITS = 512;

type TokenChunk = [DiffOp, string[]];

function tokenizeForWordDiff(text: string): string[] {
  const tokens: string[] = [];
  for (const [token] of text.matchAll(wordDiffTokenRe)) {
    tokens.push(token);
  }
  return tokens;
}

function myersTokenDiff(
  a: readonly string[],
  b: readonly string[]
): TokenChunk[] {
  const n = a.length;
  const m = b.length;
  const maxD = Math.min(n + m, MYERS_MAX_EDITS);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= maxD; d += 1) {
    if (d > 0) {
      trace.push(v.slice(offset - (d - 1), offset + d));
    }
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  if (foundD === -1) {
    const fallback: TokenChunk[] = [];
    if (n > 0) fallback.push([DiffOp.Delete, a.slice()]);
    if (m > 0) fallback.push([DiffOp.Insert, b.slice()]);
    return fallback;
  }

  const revOps: Array<readonly [DiffOp, string]> = [];
  let x = n;
  let y = m;
  for (let d = foundD; d >= 1; d -= 1) {
    const prev = trace[d - 1];
    const prevOffset = d - 1;
    const k = x - y;
    const prevK =
      k === -d ||
      (k !== d && prev[k - 1 + prevOffset] < prev[k + 1 + prevOffset])
        ? k + 1
        : k - 1;
    const prevX = prev[prevK + prevOffset];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      revOps.push([DiffOp.Equal, a[x - 1]]);
      x -= 1;
      y -= 1;
    }
    if (x === prevX) {
      revOps.push([DiffOp.Insert, b[y - 1]]);
      y -= 1;
    } else {
      revOps.push([DiffOp.Delete, a[x - 1]]);
      x -= 1;
    }
  }
  while (x > 0 && y > 0) {
    revOps.push([DiffOp.Equal, a[x - 1]]);
    x -= 1;
    y -= 1;
  }

  const chunks: TokenChunk[] = [];
  for (let i = revOps.length - 1; i >= 0; i -= 1) {
    const [op, token] = revOps[i];
    const last = chunks.at(-1);
    if (last && last[0] === op) {
      last[1].push(token);
    } else {
      chunks.push([op, [token]]);
    }
  }
  return chunks;
}

function mergeTokenChunks(input: TokenChunk[]): TokenChunk[] {
  const chunks = input
    .filter(([, toks]) => toks.length > 0)
    .map(([op, toks]): TokenChunk => [op, toks.slice()]);
  let changed = true;
  while (changed) {
    changed = false;
    chunks.push([DiffOp.Equal, []]);
    let pointer = 0;
    let countDelete = 0;
    let countInsert = 0;
    const deleted: string[] = [];
    const inserted: string[] = [];

    while (pointer < chunks.length) {
      const [op, toks] = chunks[pointer];
      if (op === DiffOp.Insert) {
        countInsert += 1;
        inserted.push(...toks);
        pointer += 1;
      } else if (op === DiffOp.Delete) {
        countDelete += 1;
        deleted.push(...toks);
        pointer += 1;
      } else {
        if (countDelete + countInsert > 1) {
          if (countDelete > 0 && countInsert > 0) {
            let prefix = 0;
            const minLen = Math.min(deleted.length, inserted.length);
            while (prefix < minLen && deleted[prefix] === inserted[prefix]) {
              prefix += 1;
            }
            if (prefix > 0) {
              const common = deleted.splice(0, prefix);
              inserted.splice(0, prefix);
              const beforeIdx = pointer - countDelete - countInsert - 1;
              if (beforeIdx >= 0 && chunks[beforeIdx][0] === DiffOp.Equal) {
                chunks[beforeIdx][1].push(...common);
              } else {
                chunks.unshift([DiffOp.Equal, common]);
                pointer += 1;
              }
              changed = true;
            }
            let suffix = 0;
            const remMin = Math.min(deleted.length, inserted.length);
            while (
              suffix < remMin &&
              deleted[deleted.length - 1 - suffix] ===
                inserted[inserted.length - 1 - suffix]
            ) {
              suffix += 1;
            }
            if (suffix > 0) {
              const common = deleted.splice(deleted.length - suffix, suffix);
              inserted.splice(inserted.length - suffix, suffix);
              chunks[pointer][1].unshift(...common);
              changed = true;
            }
          }
          const spanStart = pointer - countDelete - countInsert;
          const replacement: TokenChunk[] = [];
          if (deleted.length > 0) {
            replacement.push([DiffOp.Delete, deleted.slice()]);
          }
          if (inserted.length > 0) {
            replacement.push([DiffOp.Insert, inserted.slice()]);
          }
          chunks.splice(spanStart, countDelete + countInsert, ...replacement);
          pointer = spanStart + replacement.length + 1;
        } else if (pointer > 0 && chunks[pointer - 1][0] === DiffOp.Equal) {
          chunks[pointer - 1][1].push(...toks);
          chunks.splice(pointer, 1);
          if (toks.length > 0) changed = true;
        } else {
          pointer += 1;
        }
        countDelete = 0;
        countInsert = 0;
        deleted.length = 0;
        inserted.length = 0;
      }
    }
    const tail = chunks.at(-1);
    if (tail && tail[1].length === 0) {
      chunks.pop();
    }
  }
  return chunks;
}

function cleanupSemanticTokens(chunks: TokenChunk[]): TokenChunk[] {
  const work = mergeTokenChunks(chunks);
  let changes = false;
  const equalities: number[] = [];
  let lastEquality: string[] | null = null;
  let pointer = 0;
  let lenIns1 = 0;
  let lenDel1 = 0;
  let lenIns2 = 0;
  let lenDel2 = 0;

  while (pointer < work.length) {
    const [op, toks] = work[pointer];
    if (op === DiffOp.Equal) {
      equalities.push(pointer);
      lenIns1 = lenIns2;
      lenDel1 = lenDel2;
      lenIns2 = 0;
      lenDel2 = 0;
      lastEquality = toks;
    } else {
      if (op === DiffOp.Insert) {
        lenIns2 += toks.length;
      } else {
        lenDel2 += toks.length;
      }
      if (
        lastEquality !== null &&
        lastEquality.length <= Math.max(lenIns1, lenDel1) &&
        lastEquality.length <= Math.max(lenIns2, lenDel2)
      ) {
        const eqIdx = equalities.pop();
        if (eqIdx === undefined) break;
        work.splice(
          eqIdx,
          1,
          [DiffOp.Delete, lastEquality.slice()],
          [DiffOp.Insert, lastEquality.slice()]
        );
        equalities.pop();
        pointer = equalities.at(-1) ?? -1;
        lenIns1 = 0;
        lenDel1 = 0;
        lenIns2 = 0;
        lenDel2 = 0;
        lastEquality = null;
        changes = true;
      }
    }
    pointer += 1;
  }

  return changes ? mergeTokenChunks(work) : work;
}

export const semanticWordDiff = (
  beforeText: string,
  afterText: string
): ReadonlyArray<readonly [DiffOp, string]> => {
  if (beforeText === afterText) {
    return beforeText.length > 0 ? [[DiffOp.Equal, beforeText]] : [];
  }
  if (beforeText.length === 0) return [[DiffOp.Insert, afterText]];
  if (afterText.length === 0) return [[DiffOp.Delete, beforeText]];

  const beforeTokens = tokenizeForWordDiff(beforeText);
  const afterTokens = tokenizeForWordDiff(afterText);

  let prefixLen = 0;
  const minLen = Math.min(beforeTokens.length, afterTokens.length);
  while (
    prefixLen < minLen &&
    beforeTokens[prefixLen] === afterTokens[prefixLen]
  ) {
    prefixLen += 1;
  }
  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    beforeTokens[beforeTokens.length - 1 - suffixLen] ===
      afterTokens[afterTokens.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const midBefore = beforeTokens.slice(
    prefixLen,
    beforeTokens.length - suffixLen
  );
  const midAfter = afterTokens.slice(prefixLen, afterTokens.length - suffixLen);

  const chunks: TokenChunk[] = [];
  if (prefixLen > 0) {
    chunks.push([DiffOp.Equal, beforeTokens.slice(0, prefixLen)]);
  }
  if (midBefore.length === 0) {
    if (midAfter.length > 0) chunks.push([DiffOp.Insert, midAfter]);
  } else if (midAfter.length === 0) {
    chunks.push([DiffOp.Delete, midBefore]);
  } else {
    chunks.push(...myersTokenDiff(midBefore, midAfter));
  }
  if (suffixLen > 0) {
    chunks.push([
      DiffOp.Equal,
      beforeTokens.slice(beforeTokens.length - suffixLen),
    ]);
  }

  return cleanupSemanticTokens(chunks)
    .filter(([, toks]) => toks.length > 0)
    .map(([op, toks]) => [op, toks.join('')] as const);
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

  for (const root of rootNames) {
    const bBlocks =
      root === undefined
        ? beforeDoc.children
        : beforeDoc.roots && Object.hasOwn(beforeDoc.roots, root)
          ? beforeDoc.roots[root]
          : [];
    const aBlocks =
      root === undefined
        ? afterDoc.children
        : afterDoc.roots && Object.hasOwn(afterDoc.roots, root)
          ? afterDoc.roots[root]
          : [];
    const liveBlocks =
      root === undefined
        ? liveDoc.children
        : liveDoc.roots && Object.hasOwn(liveDoc.roots, root)
          ? liveDoc.roots[root]
          : [];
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
      const bIds = bBlocks
        .slice(bStart, bEnd)
        .map((b) =>
          isElementNode(b) && typeof b.id === 'string' && b.id.length > 0
            ? b.id
            : null
        );
      const aIds = aBlocks
        .slice(aStart, aEnd)
        .map((a) =>
          isElementNode(a) && typeof a.id === 'string' && a.id.length > 0
            ? a.id
            : null
        );
      const bStripped = bBlocks
        .slice(bStart, bEnd)
        .map((b) => stripElementIds(b));
      const aStripped = aBlocks
        .slice(aStart, aEnd)
        .map((a) => stripElementIds(a));
      const bNonEmpty = bBlocks
        .slice(bStart, bEnd)
        .map((b) => !isEmptyTextBlock(b));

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

    // Emit newly inserted after blocks at their relative position.
    for (let ai = 0; ai < aBlocks.length; ai += 1) {
      if (matchedAfter.has(ai)) continue;
      let targetBeforeIdx = bBlocks.length;
      for (let scanAi = ai + 1; scanAi < aBlocks.length; scanAi += 1) {
        let foundBi = -1;
        for (const [bi, mappedAi] of beforeToAfter) {
          if (mappedAi === scanAi) {
            foundBi = bi;
            break;
          }
        }
        if (foundBi !== -1) {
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
