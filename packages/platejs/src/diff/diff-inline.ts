import { DiffMatchPatch, DiffOp } from 'diff-match-patch-ts';

import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  sameValue,
} from '../core';
import {
  type ComparisonDocument,
  type ComparisonEffect,
  type ComparisonSpan,
  nodeIdOf,
  readRootNodes,
} from './diff-types';

export function tokenSizeOf(node: Descendant): number {
  if (isTextNode(node)) return node.text.length + 2;
  let total = 2;
  for (const child of node.children) {
    total += tokenSizeOf(child);
  }
  return total;
}

export function computeBlockTokenOffsets(
  nodes: readonly Descendant[]
): number[] {
  const offsets: number[] = new Array(nodes.length + 1);
  let pos = 0;
  offsets[0] = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    pos += tokenSizeOf(nodes[i]);
    offsets[i + 1] = pos;
  }
  return offsets;
}

interface TextLeafSpan {
  readonly contentFrom: number;
  readonly contentTo: number;
  readonly flatEnd: number;
  readonly flatStart: number;
  readonly marks: Readonly<Record<string, unknown>>;
  readonly text: string;
}

function extractLeafMarks(node: Descendant): Readonly<Record<string, unknown>> {
  const marks: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k !== 'text' && v !== undefined) {
      marks[k] = v;
    }
  }
  return Object.freeze(marks);
}

export function extractElementProps(
  node: Descendant
): Readonly<Record<string, unknown>> {
  const props: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k !== 'type' && k !== 'children' && k !== 'id' && v !== undefined) {
      props[k] = v;
    }
  }
  return Object.freeze(props);
}

interface TextRun {
  readonly marks: Readonly<Record<string, unknown>>;
  readonly text: string;
}

export function mergeTextRuns(
  leaves: readonly TextLeafSpan[]
): readonly TextRun[] {
  const runs: TextRun[] = [];
  for (const leaf of leaves) {
    const prev = runs.at(-1);
    if (prev && sameValue(prev.marks, leaf.marks)) {
      runs[runs.length - 1] = {
        marks: prev.marks,
        text: prev.text + leaf.text,
      };
    } else {
      runs.push({ marks: leaf.marks, text: leaf.text });
    }
  }
  return runs;
}

const COMPARISON_NUMBER = /(?:\p{Sc})?\p{N}+(?:[.,]\p{N}+)*%?/gu;
const COMPARISON_WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;
const MAX_TOKEN_CODE = 0xff_ff;
const TEXT_TOKEN = new RegExp(
  String.raw`${COMPARISON_NUMBER.source}|${COMPARISON_WORD.source}|\s+|.`,
  'gsu'
);

const sharedDmp = new DiffMatchPatch();
sharedDmp.Diff_Timeout = 0.2;

function semanticDiff(
  beforeText: string,
  afterText: string
): ReadonlyArray<readonly [DiffOp, string]> {
  const chunks = sharedDmp.diff_main(beforeText, afterText);
  sharedDmp.diff_cleanupSemantic(chunks);
  return chunks;
}

// Each distinct word, whitespace run, or other character becomes one UTF-16
// code unit so word boundaries stay intact and semantic cleanup folds
// one-token gaps between rewritten words.
function wordDiff(
  beforeText: string,
  afterText: string
): ReadonlyArray<readonly [DiffOp, string]> {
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
  return semanticDiff(beforeCodes, afterCodes).map(([operation, codesText]) => {
    let text = '';
    for (let at = 0; at < codesText.length; at += 1) {
      text += tokens[codesText.charCodeAt(at)] ?? '';
    }
    return [operation, text] as const;
  });
}

export function collectTextLeaves(
  node: Descendant,
  startOffset: number
): readonly TextLeafSpan[] {
  const leaves: TextLeafSpan[] = [];
  let pos = startOffset;
  let flat = 0;
  const visit = (n: Descendant): void => {
    pos += 1;
    if (isTextNode(n)) {
      const contentFrom = pos;
      pos += n.text.length;
      const contentTo = pos;
      const flatStart = flat;
      flat += n.text.length;
      leaves.push({
        contentFrom,
        contentTo,
        flatEnd: flat,
        flatStart,
        marks: extractLeafMarks(n),
        text: n.text,
      });
    } else {
      for (const child of n.children) {
        visit(child);
      }
    }
    pos += 1;
  };
  visit(node);
  return leaves;
}

function flatRangeToTokenSpans(
  leaves: readonly TextLeafSpan[],
  start: number,
  end: number,
  root: string | null
): readonly ComparisonSpan[] {
  if (start >= end) return Object.freeze([]);
  const spans: ComparisonSpan[] = [];
  for (const leaf of leaves) {
    if (leaf.flatEnd <= start || leaf.flatStart >= end) continue;
    const localStart = Math.max(start, leaf.flatStart) - leaf.flatStart;
    const localEnd = Math.min(end, leaf.flatEnd) - leaf.flatStart;
    if (localStart < localEnd) {
      spans.push(
        Object.freeze({
          from: leaf.contentFrom + localStart,
          root,
          to: leaf.contentFrom + localEnd,
        })
      );
    }
  }
  return Object.freeze(spans);
}

function flatPointToTokenSpan(
  leaves: readonly TextLeafSpan[],
  offset: number,
  root: string | null,
  fallbackFrom: number
): ComparisonSpan {
  const totalLen = leaves.at(-1)?.flatEnd ?? 0;
  const bounded = Math.max(0, Math.min(offset, totalLen));
  const leaf =
    leaves.find(
      (candidate) =>
        candidate.flatStart <= bounded && bounded <= candidate.flatEnd
    ) ?? leaves.at(-1);
  const position = leaf
    ? leaf.contentFrom +
      Math.max(0, Math.min(bounded - leaf.flatStart, leaf.text.length))
    : fallbackFrom + 1;
  return Object.freeze({ from: position, root, to: position });
}

export function buildModifiedBlockEffects(
  nextId: () => string,
  beforeNode: Descendant,
  beforeSpan: readonly ComparisonSpan[],
  afterNode: Descendant,
  afterSpan: readonly ComparisonSpan[],
  root: string | null,
  includeStructureFallback = true
): readonly ComparisonEffect[] {
  const effects: ComparisonEffect[] = [];

  const beforeProps = isElementNode(beforeNode)
    ? extractElementProps(beforeNode)
    : Object.freeze({});
  const afterProps = isElementNode(afterNode)
    ? extractElementProps(afterNode)
    : Object.freeze({});

  if (
    isElementNode(beforeNode) &&
    isElementNode(afterNode) &&
    beforeNode.type !== afterNode.type
  ) {
    effects.push(
      Object.freeze({
        after: afterSpan,
        afterType: afterNode.type,
        before: beforeSpan,
        beforeType: beforeNode.type,
        id: nextId(),
        kind: 'node-type' as const,
      })
    );
  }

  const beforeFrom = beforeSpan[0]?.from ?? 0;
  const afterFrom = afterSpan[0]?.from ?? 0;
  const beforeLeaves = collectTextLeaves(beforeNode, beforeFrom);
  const afterLeaves = collectTextLeaves(afterNode, afterFrom);
  const beforeText = beforeLeaves.map((l) => l.text).join('');
  const afterText = afterLeaves.map((l) => l.text).join('');
  const beforeRuns = mergeTextRuns(beforeLeaves);
  const afterRuns = mergeTextRuns(afterLeaves);

  const elementPropsChanged =
    isElementNode(beforeNode) &&
    isElementNode(afterNode) &&
    !sameValue(beforeProps, afterProps);
  const textMarksChanged =
    beforeText === afterText
      ? !sameValue(
          beforeRuns.map((r) => ({ marks: r.marks, text: r.text })),
          afterRuns.map((r) => ({ marks: r.marks, text: r.text }))
        )
      : !sameValue(
          beforeRuns.map((r) => r.marks),
          afterRuns.map((r) => r.marks)
        );

  if (elementPropsChanged || textMarksChanged) {
    effects.push(
      Object.freeze({
        after: afterSpan,
        afterProperties: Object.freeze([
          afterProps,
          ...afterRuns.map((r) => r.marks),
        ]),
        before: beforeSpan,
        beforeProperties: Object.freeze([
          beforeProps,
          ...beforeRuns.map((r) => r.marks),
        ]),
        id: nextId(),
        kind: 'property' as const,
      })
    );
  }

  if (beforeText !== afterText) {
    const chunks = wordDiff(beforeText, afterText);
    const tinyPunctBridge = /^[^\p{L}\p{M}\p{N}\s]{1,2}$/u;
    let beforeOffset = 0;
    let afterOffset = 0;
    let i = 0;

    while (i < chunks.length) {
      const [op, chunkText] = chunks[i];
      if (op === DiffOp.Equal) {
        beforeOffset += chunkText.length;
        afterOffset += chunkText.length;
        i += 1;
        continue;
      }
      const beforeStart = beforeOffset;
      const afterStart = afterOffset;
      while (i < chunks.length) {
        const [innerOp, innerText] = chunks[i];
        if (innerOp === DiffOp.Equal) {
          if (
            i + 1 < chunks.length &&
            chunks[i + 1][0] !== DiffOp.Equal &&
            tinyPunctBridge.test(innerText)
          ) {
            beforeOffset += innerText.length;
            afterOffset += innerText.length;
            i += 1;
            continue;
          }
          break;
        }
        if (innerOp === DiffOp.Delete) beforeOffset += innerText.length;
        else afterOffset += innerText.length;
        i += 1;
      }
      const bSpans =
        beforeStart === beforeOffset
          ? Object.freeze([
              flatPointToTokenSpan(beforeLeaves, beforeStart, root, beforeFrom),
            ])
          : flatRangeToTokenSpans(
              beforeLeaves,
              beforeStart,
              beforeOffset,
              root
            );
      const aSpans =
        afterStart === afterOffset
          ? Object.freeze([
              flatPointToTokenSpan(afterLeaves, afterStart, root, afterFrom),
            ])
          : flatRangeToTokenSpans(afterLeaves, afterStart, afterOffset, root);
      effects.push(
        Object.freeze({
          after: aSpans,
          afterText: afterText.slice(afterStart, afterOffset),
          before: bSpans,
          beforeText: beforeText.slice(beforeStart, beforeOffset),
          id: nextId(),
          kind: 'text' as const,
        })
      );
    }
  }

  if (effects.length === 0 && includeStructureFallback) {
    effects.push(
      Object.freeze({
        after: afterSpan,
        before: beforeSpan,
        id: nextId(),
        kind: 'structure' as const,
      })
    );
  }

  return Object.freeze(effects);
}

function tokenSpanToBlockRange(
  offsets: readonly number[],
  span: ComparisonSpan | undefined
): readonly [number, number] | null {
  if (!span) return null;
  let start = -1;
  let end = -1;
  for (let i = 0; i < offsets.length - 1; i += 1) {
    const bFrom = offsets[i];
    const bTo = offsets[i + 1];
    if (span.from < bTo && bFrom < span.to) {
      if (start < 0) start = i;
      end = i + 1;
    }
  }
  return start >= 0 ? [start, end] : null;
}

export function spansToBlockRange(
  offsets: readonly number[],
  spans: readonly ComparisonSpan[]
): readonly [number, number] | null {
  if (spans.length === 0) return null;
  const first = tokenSpanToBlockRange(offsets, spans[0]);
  if (!first) return null;
  if (spans.length === 1) return first;
  const last = tokenSpanToBlockRange(offsets, spans.at(-1));
  return last ? [first[0], last[1]] : first;
}

export function stripEphemeralIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripEphemeralIds);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'id') continue;
      out[k] = stripEphemeralIds(v);
    }
    return out;
  }
  return value;
}

export function sameNodeIgnoringId(a: Descendant, b: Descendant): boolean {
  if (sameValue(a, b)) return true;
  return sameValue(stripEphemeralIds(a), stripEphemeralIds(b));
}

type ElementIdCoverage = 'all' | 'none' | 'partial';

export function scanElementIds(
  nodes: readonly Descendant[],
  onElement: (id: string | null) => void
): void {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    onElement(nodeIdOf(node));
    scanElementIds(node.children, onElement);
  }
}

export function documentElementIdCoverage(
  doc: ComparisonDocument
): ElementIdCoverage {
  let withId = 0;
  let withoutId = 0;
  const onElement = (id: string | null): void => {
    if (id !== null) withId += 1;
    else withoutId += 1;
  };
  scanElementIds(doc.children, onElement);
  if (doc.roots) {
    for (const root of Object.keys(doc.roots).sort()) {
      scanElementIds(readRootNodes(doc.roots, root), onElement);
    }
  }
  if (withId === 0) return 'none';
  return withoutId === 0 ? 'all' : 'partial';
}

function stripElementIdsFromNodes(
  nodes: readonly Descendant[]
): readonly Descendant[] {
  return Object.freeze(
    nodes.map((node) => {
      if (!isElementNode(node)) return node;
      const children = stripElementIdsFromNodes(node.children);
      const { id: _id, ...rest } = node as Record<string, unknown>;
      return Object.freeze({ ...rest, children }) as unknown as Descendant;
    })
  );
}

export function stripDocumentElementIds<V extends readonly Descendant[]>(
  doc: ComparisonDocument<V>
): ComparisonDocument<V> {
  const { roots } = doc;
  return Object.freeze({
    children: stripElementIdsFromNodes(doc.children) as unknown as V,
    ...(roots
      ? {
          roots: Object.freeze(
            Object.fromEntries(
              Object.keys(roots)
                .sort()
                .map((root) => [
                  root,
                  stripElementIdsFromNodes(readRootNodes(roots, root)),
                ])
            )
          ),
        }
      : {}),
  });
}

function reconcileNodeChildren(
  beforeChildren: readonly Descendant[],
  afterChildren: readonly Descendant[],
  used: Set<string>,
  claimedMatched: Set<string>,
  mintMissing: boolean,
  draw: () => string
): readonly Descendant[] {
  const beforeElements: Array<{ index: number; node: ElementNode }> = [];
  beforeChildren.forEach((child, index) => {
    if (isElementNode(child)) beforeElements.push({ index, node: child });
  });
  const claimedBeforeChild = new Set<number>();

  return Object.freeze(
    afterChildren.map((child, childIdx) => {
      if (!isElementNode(child)) return child;
      let matchedBefore: ElementNode | undefined;
      for (const candidate of beforeElements) {
        if (claimedBeforeChild.has(candidate.index)) continue;
        if (sameNodeIgnoringId(candidate.node, child)) {
          claimedBeforeChild.add(candidate.index);
          matchedBefore = candidate.node;
          break;
        }
      }
      if (!matchedBefore) {
        const atSame = beforeElements.find(
          (c) =>
            !claimedBeforeChild.has(c.index) &&
            c.index === childIdx &&
            c.node.type === child.type
        );
        if (atSame) {
          claimedBeforeChild.add(atSame.index);
          matchedBefore = atSame.node;
        }
      }
      if (!matchedBefore) {
        const byType = beforeElements.find(
          (c) => !claimedBeforeChild.has(c.index) && c.node.type === child.type
        );
        if (byType) {
          claimedBeforeChild.add(byType.index);
          matchedBefore = byType.node;
        }
      }
      return reconcileElementNode(
        matchedBefore,
        child,
        used,
        claimedMatched,
        mintMissing,
        draw
      );
    })
  );
}

function reconcileElementNode(
  beforeNode: ElementNode | undefined,
  afterNode: ElementNode,
  used: Set<string>,
  claimedMatched: Set<string>,
  mintMissing: boolean,
  draw: () => string
): Descendant {
  const nextChildren = beforeNode
    ? reconcileNodeChildren(
        beforeNode.children,
        afterNode.children,
        used,
        claimedMatched,
        mintMissing,
        draw
      )
    : reconcileUnmatchedChildren(afterNode.children, used, mintMissing, draw);

  if (beforeNode) {
    const beforeId = nodeIdOf(beforeNode);
    if (beforeId === null) {
      const { id: _id, ...rest } = afterNode as Record<string, unknown>;
      return Object.freeze({
        ...rest,
        children: nextChildren,
      }) as unknown as Descendant;
    }
    if (!claimedMatched.has(beforeId)) {
      claimedMatched.add(beforeId);
      used.add(beforeId);
      return Object.freeze({
        ...afterNode,
        children: nextChildren,
        id: beforeId,
      });
    }
  }

  const existing = nodeIdOf(afterNode);
  if (existing !== null && !used.has(existing)) {
    used.add(existing);
    return Object.freeze({
      ...afterNode,
      children: nextChildren,
    });
  }
  if (!mintMissing && existing === null) {
    const { id: _id, ...rest } = afterNode as Record<string, unknown>;
    return Object.freeze({
      ...rest,
      children: nextChildren,
    }) as unknown as Descendant;
  }
  return Object.freeze({
    ...afterNode,
    children: nextChildren,
    id: draw(),
  });
}

export function reconcileUnmatchedChildren(
  nodes: readonly Descendant[],
  used: Set<string>,
  mintMissing: boolean,
  draw: () => string
): readonly Descendant[] {
  return Object.freeze(
    nodes.map((node) => {
      if (!isElementNode(node)) return node;
      const children = reconcileUnmatchedChildren(
        node.children,
        used,
        mintMissing,
        draw
      );
      const existing = nodeIdOf(node);
      if (existing !== null && !used.has(existing)) {
        used.add(existing);
        return Object.freeze({
          ...node,
          children,
        });
      }
      if (!mintMissing && existing === null) {
        const { id: _id, ...rest } = node as Record<string, unknown>;
        return Object.freeze({ ...rest, children }) as unknown as Descendant;
      }
      return Object.freeze({
        ...node,
        children,
        id: draw(),
      });
    })
  );
}

export function reconcileRootNodes(
  beforeNodes: readonly Descendant[],
  afterNodes: readonly Descendant[],
  matchedPairs: ReadonlyArray<readonly [number, number]>,
  used: Set<string>,
  claimedMatched: Set<string>,
  mintMissing: boolean,
  draw: () => string
): readonly Descendant[] {
  const beforeByAfter = new Map<number, number>();
  for (const [bIdx, aIdx] of matchedPairs) {
    if (!beforeByAfter.has(aIdx)) beforeByAfter.set(aIdx, bIdx);
  }
  return Object.freeze(
    afterNodes.map((node, aIdx) => {
      if (!isElementNode(node)) return node;
      const bIdx = beforeByAfter.get(aIdx);
      const beforeNode = bIdx !== undefined ? beforeNodes[bIdx] : undefined;
      return reconcileElementNode(
        beforeNode && isElementNode(beforeNode) ? beforeNode : undefined,
        node,
        used,
        claimedMatched,
        mintMissing,
        draw
      );
    })
  );
}
