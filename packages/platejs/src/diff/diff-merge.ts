import {
  cloneValue,
  type Descendant,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  sameValue,
} from '../core';
import { stripEphemeralIds, tokenSizeOf } from './diff-inline';
import {
  type ComparisonDocument,
  type ComparisonSnapshot,
  type ConflictHunk,
  type ConflictHunkResolution,
  createAbortError,
  createPreparedDiffHandle,
  type DiffSchemaInput,
  hashKey,
  makeRegion,
  type MergeConflict,
  type MergeConflictProperty,
  type MergeConflictReason,
  type MergeInput,
  type MergeRegion,
  type MergeResolution,
  type MergeResult,
  nodeIdOf,
  type RebaseChangeRequestBranchResult,
  schemaIdentityOf,
  toComparisonDocument,
} from './diff-types';

function sameNodeContent(
  a: Descendant | undefined,
  b: Descendant | undefined
): boolean {
  if (sameValue(a, b)) return true;
  if (!a || !b) return false;
  const aHasId = isElementNode(a) && typeof a.id === 'string';
  const bHasId = isElementNode(b) && typeof b.id === 'string';
  if (aHasId !== bHasId) {
    return sameValue(stripEphemeralIds(a), stripEphemeralIds(b));
  }
  return false;
}

function clonePreservingId(
  node: Descendant,
  fallback?: Descendant,
  secondaryFallback?: Descendant
): Descendant {
  const cloned = cloneValue(node);
  if (isElementNode(cloned) && typeof cloned.id !== 'string') {
    const preservedId =
      (fallback && isElementNode(fallback) && typeof fallback.id === 'string'
        ? fallback.id
        : undefined) ??
      (secondaryFallback &&
      isElementNode(secondaryFallback) &&
      typeof secondaryFallback.id === 'string'
        ? secondaryFallback.id
        : undefined);
    if (preservedId !== undefined) {
      return { ...cloned, id: preservedId };
    }
  }
  return cloned;
}

function tokenizeForMerge(text: string): string[] {
  if (text.length === 0) return [];
  return text.match(/\S+|\s+/gu) ?? [text];
}

interface TextHunk {
  readonly end: number;
  readonly insert: readonly string[];
  readonly start: number;
}

function computeTokenHunks(
  base: readonly string[],
  target: readonly string[]
): readonly TextHunk[] {
  const n = base.length;
  const m = target.length;
  // Bail out on huge blocks to keep DP bounded.
  if (n * m > 250_000) return [];
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    Array.from({ length: m + 1 }, () => 0)
  );
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] =
        base[i] === target[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const hunks: TextHunk[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === target[j]) {
      i += 1;
      j += 1;
      continue;
    }
    const startI = i;
    const startJ = j;
    while (i < n || j < m) {
      if (i < n && j < m && base[i] === target[j]) break;
      if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) {
        i += 1;
      } else {
        j += 1;
      }
    }
    hunks.push({
      end: i,
      insert: target.slice(startJ, j),
      start: startI,
    });
  }
  return hunks;
}

function isPlainTextElement(
  node: Descendant | undefined
): node is ElementNode & {
  readonly children: readonly [{ readonly text: string }];
} {
  if (!node || !isElementNode(node) || node.children.length !== 1) return false;
  const leaf = node.children[0];
  return isTextNode(leaf) && Object.keys(leaf).length === 1;
}

function elementPropsWithoutId(node: ElementNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'children' || k === 'id') continue;
    out[k] = v;
  }
  return out;
}

function tryThreeWayMergeTextBlock(
  bNode: Descendant | undefined,
  cNode: Descendant | undefined,
  iNode: Descendant | undefined
): Descendant | null {
  if (
    !isPlainTextElement(bNode) ||
    !isPlainTextElement(cNode) ||
    !isPlainTextElement(iNode)
  ) {
    return null;
  }
  if (
    !sameValue(elementPropsWithoutId(bNode), elementPropsWithoutId(cNode)) ||
    !sameValue(elementPropsWithoutId(bNode), elementPropsWithoutId(iNode))
  ) {
    return null;
  }
  const baseTokens = tokenizeForMerge(bNode.children[0].text);
  const currentTokens = tokenizeForMerge(cNode.children[0].text);
  const incomingTokens = tokenizeForMerge(iNode.children[0].text);
  if (
    baseTokens.length * currentTokens.length > 250_000 ||
    baseTokens.length * incomingTokens.length > 250_000
  ) {
    return null;
  }
  const cHunks = computeTokenHunks(baseTokens, currentTokens);
  const iHunks = computeTokenHunks(baseTokens, incomingTokens);
  const merged: TextHunk[] = [];
  let ci = 0;
  let ii = 0;
  while (ci < cHunks.length || ii < iHunks.length) {
    const ch = cHunks[ci];
    const ih = iHunks[ii];
    if (!ih) {
      merged.push(ch);
      ci += 1;
      continue;
    }
    if (!ch) {
      merged.push(ih);
      ii += 1;
      continue;
    }
    if (
      ch.start === ih.start &&
      ch.end === ih.end &&
      sameValue(ch.insert, ih.insert)
    ) {
      merged.push(ch);
      ci += 1;
      ii += 1;
      continue;
    }
    if (
      ch.end < ih.start ||
      (ch.end === ih.start && (ch.start < ch.end || ih.start < ih.end))
    ) {
      merged.push(ch);
      ci += 1;
      continue;
    }
    if (
      ih.end < ch.start ||
      (ih.end === ch.start && (ih.start < ih.end || ch.start < ch.end))
    ) {
      merged.push(ih);
      ii += 1;
      continue;
    }
    return null;
  }

  const outTokens: string[] = [];
  let cursor = 0;
  for (const hunk of merged) {
    if (hunk.start < cursor) return null;
    for (let k = cursor; k < hunk.start; k += 1) {
      outTokens.push(baseTokens[k]);
    }
    outTokens.push(...hunk.insert);
    cursor = hunk.end;
  }
  for (let k = cursor; k < baseTokens.length; k += 1) {
    outTokens.push(baseTokens[k]);
  }
  return clonePreservingId(
    { ...cNode, children: [{ text: outTokens.join('') }] },
    cNode,
    bNode
  );
}

/** Performs a three-way merge of current and incoming documents against a shared base. */
export function merge<V extends readonly Descendant[] = readonly Descendant[]>(
  input: MergeInput<V>
): Promise<MergeResult<V>> {
  if (input.signal?.aborted) {
    return Promise.reject(createAbortError('Merge aborted'));
  }
  const baseDoc = toComparisonDocument<V>(input.base);
  const currentDoc = toComparisonDocument<V>(input.current);
  const incomingDoc = toComparisonDocument<V>(input.incoming);
  const schemaId = schemaIdentityOf(input.schema);

  const resolutionMap = new Map<string, MergeResolution<V>>();
  for (const res of input.resolutions ?? []) {
    resolutionMap.set(res.conflictId, res);
  }

  const base = baseDoc.children;
  const current = currentDoc.children;
  const incoming = incomingDoc.children;
  const max = Math.max(base.length, current.length, incoming.length);
  const unresolved: Array<MergeConflict<V>> = [];
  const mergedChildren: Descendant[] = [];
  let mergedTokenOffset = 0;
  const pushMerged = (node: Descendant): void => {
    mergedChildren.push(node);
    mergedTokenOffset += tokenSizeOf(node);
  };

  for (let i = 0; i < max; i += 1) {
    const bNode = base[i];
    const cNode = current[i];
    const iNode = incoming[i];
    const currentChanged = !sameNodeContent(bNode, cNode);
    const incomingChanged = !sameNodeContent(bNode, iNode);

    if (!currentChanged && !incomingChanged) {
      if (cNode) pushMerged(clonePreservingId(cNode, bNode));
      else if (bNode) pushMerged(cloneValue(bNode));
      continue;
    }
    if (currentChanged && !incomingChanged) {
      if (cNode) pushMerged(clonePreservingId(cNode, bNode));
      continue;
    }
    if (!currentChanged && incomingChanged) {
      if (iNode) pushMerged(clonePreservingId(iNode, cNode, bNode));
      continue;
    }
    if (sameNodeContent(cNode, iNode)) {
      if (cNode) pushMerged(clonePreservingId(cNode, bNode));
      continue;
    }

    const autoMerged = tryThreeWayMergeTextBlock(bNode, cNode, iNode);
    if (autoMerged) {
      pushMerged(autoMerged);
      continue;
    }

    let propertyConflictList: MergeConflictProperty[] | undefined;
    if (
      bNode &&
      cNode &&
      iNode &&
      isElementNode(bNode) &&
      isElementNode(cNode) &&
      isElementNode(iNode) &&
      bNode.type === cNode.type &&
      bNode.type === iNode.type &&
      sameValue(bNode.children, cNode.children) &&
      sameValue(bNode.children, iNode.children)
    ) {
      const propKeys = new Set<string>();
      for (const node of [bNode, cNode, iNode]) {
        for (const k of Object.keys(node)) {
          if (k === 'children' || k === 'id' || k === 'type') continue;
          propKeys.add(k);
        }
      }
      const conflicts: MergeConflictProperty[] = [];
      const mergedProps: Record<string, unknown> = {
        ...clonePreservingId(cNode, bNode),
      };
      for (const key of [...propKeys].sort()) {
        const bVal = (bNode as Record<string, unknown>)[key];
        const cVal = (cNode as Record<string, unknown>)[key];
        const iVal = (iNode as Record<string, unknown>)[key];
        const cChanged = !sameValue(bVal, cVal);
        const iChanged = !sameValue(bVal, iVal);
        if (cChanged && iChanged && !sameValue(cVal, iVal)) {
          conflicts.push(
            Object.freeze({
              base: bVal,
              current: cVal,
              incoming: iVal,
              key,
            })
          );
        } else if (iChanged && !cChanged) {
          if (iVal === undefined) {
            delete mergedProps[key];
          } else {
            mergedProps[key] = cloneValue(iVal);
          }
        }
      }
      if (conflicts.length === 0) {
        pushMerged(mergedProps as unknown as Descendant);
        continue;
      }
      propertyConflictList = conflicts;
    }

    const reason: MergeConflictReason =
      !cNode || !iNode
        ? 'delete-edit'
        : propertyConflictList
          ? 'property'
          : 'text-overlap';
    const conflictId = `merge-conflict:${hashKey(
      JSON.stringify([i, reason, bNode ?? null, cNode ?? null, iNode ?? null])
    )}`;
    const resolution = resolutionMap.get(conflictId);
    if (resolution) {
      if (resolution.choice === 'current') {
        if (cNode) pushMerged(clonePreservingId(cNode, bNode));
      } else if (resolution.choice === 'incoming') {
        if (iNode) pushMerged(clonePreservingId(iNode, cNode, bNode));
      } else if (resolution.choice === 'both') {
        if (cNode) pushMerged(clonePreservingId(cNode, bNode));
        if (iNode) pushMerged(cloneValue(iNode));
      } else if (resolution.choice === 'custom') {
        const customNodes = resolution.content.content;
        for (let idx = 0; idx < customNodes.length; idx += 1) {
          pushMerged(
            idx === 0 && customNodes.length === 1
              ? clonePreservingId(customNodes[idx], cNode, bNode)
              : cloneValue(customNodes[idx])
          );
        }
      }
      continue;
    }

    const previewStart = mergedTokenOffset;
    if (cNode) pushMerged(cloneValue(cNode));
    else if (iNode) pushMerged(cloneValue(iNode));
    const previewEnd = mergedTokenOffset;

    unresolved.push(
      Object.freeze({
        base: bNode
          ? Object.freeze([makeRegion<V>([bNode], 'base', i)])
          : Object.freeze([]),
        choices: Object.freeze([
          'current',
          'incoming',
          'both',
          'custom',
        ] as const),
        current: cNode
          ? Object.freeze([makeRegion<V>([cNode], 'current', i)])
          : Object.freeze([]),
        id: conflictId,
        incoming: iNode
          ? Object.freeze([makeRegion<V>([iNode], 'incoming', i)])
          : Object.freeze([]),
        previewSpans: Object.freeze([
          Object.freeze({ from: previewStart, root: null, to: previewEnd }),
        ]),
        ...(propertyConflictList
          ? { properties: Object.freeze(propertyConflictList) }
          : {}),
        reason,
      })
    );
  }

  const finalDoc: ComparisonDocument<V> = Object.freeze({
    children: mergedChildren as unknown as V,
    ...(currentDoc.roots ? { roots: currentDoc.roots } : {}),
  });

  if (unresolved.length > 0) {
    const conflicts = unresolved as [
      MergeConflict<V>,
      ...Array<MergeConflict<V>>,
    ];
    return Promise.resolve(
      Object.freeze({
        conflicts: Object.freeze(conflicts),
        kind: 'conflicts' as const,
        preview: finalDoc,
      })
    );
  }

  const beforeSnap: ComparisonSnapshot<V> = Object.freeze({
    document: currentDoc,
    envelopeFingerprint: null,
    schema: schemaId,
  });
  const empty = sameValue(currentDoc.children, finalDoc.children);
  const diff = createPreparedDiffHandle<V>(beforeSnap, finalDoc, empty);
  return Promise.resolve(Object.freeze({ diff, kind: 'ready' as const }));
}

/** Extracts newline-joined plain text from a list of merge regions. */
export function mergeRegionText<
  V extends readonly Descendant[] = readonly Descendant[],
>(regions: ReadonlyArray<MergeRegion<V>>): string {
  const parts: string[] = [];
  for (const region of regions) {
    const text = getPlainText(region.content.content);
    if (text.length > 0) parts.push(text);
  }
  return parts.join('\n');
}

/** Converts a merge conflict into a display-ready conflict hunk with text excerpts. */
export function conflictHunkOf<
  V extends readonly Descendant[] = readonly Descendant[],
>(conflict: MergeConflict<V>): ConflictHunk<V> {
  const ids = new Set<string>();
  for (const group of [conflict.base, conflict.current, conflict.incoming]) {
    for (const region of group) {
      for (const node of region.content.content) {
        const id = nodeIdOf(node);
        if (id) ids.add(id);
      }
      if (region.placement.parentId !== null) {
        ids.add(region.placement.parentId);
      }
    }
  }
  const root =
    conflict.previewSpans[0]?.root ??
    conflict.base[0]?.span.root ??
    conflict.current[0]?.span.root ??
    conflict.incoming[0]?.span.root ??
    null;

  return Object.freeze({
    base: conflict.base,
    baseText: mergeRegionText(conflict.base),
    blockIds: Object.freeze([...ids]),
    choices: conflict.choices,
    current: conflict.current,
    currentText: mergeRegionText(conflict.current),
    id: conflict.id,
    incoming: conflict.incoming,
    incomingText: mergeRegionText(conflict.incoming),
    previewSpans: conflict.previewSpans,
    ...(conflict.properties ? { properties: conflict.properties } : {}),
    reason: conflict.reason,
    root,
  });
}

/** Extracts all conflict hunks from a merge result, or an empty list when clean. */
export function conflictHunksOf<
  V extends readonly Descendant[] = readonly Descendant[],
>(result: MergeResult<V>): ReadonlyArray<ConflictHunk<V>> {
  if (result.kind !== 'conflicts') return Object.freeze([]);
  return Object.freeze(result.conflicts.map(conflictHunkOf));
}

/** Rebases a change-request branch against the latest document via three-way merge. */
export async function rebaseChangeRequestBranch<
  V extends readonly Descendant[] = readonly Descendant[],
>(
  input: Readonly<{
    base: unknown;
    branch: unknown;
    current: unknown;
    resolutions?: ReadonlyArray<ConflictHunkResolution<V>>;
    schema?: DiffSchemaInput;
    signal?: AbortSignal;
    workLimit?: number;
  }>
): Promise<RebaseChangeRequestBranchResult<V>> {
  const merged = await merge<V>({
    base: input.base,
    current: input.current,
    incoming: input.branch,
    resolutions: input.resolutions,
    schema: input.schema,
    signal: input.signal,
    workLimit: input.workLimit,
  });
  if (merged.kind === 'ready') {
    return Object.freeze({
      diff: merged.diff,
      hunks: Object.freeze([] as const),
      status: 'rebased',
    });
  }
  if (merged.kind === 'blocked') {
    return Object.freeze({
      reason: merged.reason,
      status: 'blocked',
    });
  }
  return Object.freeze({
    hunks: conflictHunksOf(merged),
    preview: merged.preview,
    status: 'conflicted',
  });
}
