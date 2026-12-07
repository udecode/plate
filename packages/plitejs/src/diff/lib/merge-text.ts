import { jsonEqual } from '../../core/change/json';
import {
  isElementNode,
  isTextNode,
  type JsonElementNode,
  type JsonNode,
} from '../../core/change/tokens';
import { expandsAtEnd, expandsAtStart } from '../../core/schema-compiler';
import { storedElementIdOf } from '../../core/stored-element-id';
import { assertComparisonActive } from './comparison-internal';
import type { MergeConflictReason } from './comparison-types';
import {
  DEFAULT_MARK_POLICY_ENTRY,
  deltasEqual,
  hasExclusiveMarkConflict,
  type MarkDeltaOp,
  type MarkRecord,
  mergeMarks,
  normalizeMarks,
  type TextMarkPolicy,
  type TextMarkPolicyEntry,
  textMarksOf,
} from './merge-marks';

export type { TextMarkPolicy, TextMarkPolicyEntry } from './merge-marks';

export class MergeWorkLimitError extends Error {
  constructor() {
    super('Merge exceeded its deterministic work budget.');
    this.name = 'MergeWorkLimitError';
  }
}

export type MergeBudget = {
  checkSignal: () => void;
  consume: (steps?: number) => void;
  used: () => number;
};

export const DEFAULT_MERGE_WORK_LIMIT = 400_000;

export const createMergeBudget = (
  limit = DEFAULT_MERGE_WORK_LIMIT,
  signal?: AbortSignal
): MergeBudget => {
  let consumed = 0;

  return {
    checkSignal: () => {
      assertComparisonActive(signal);
    },
    consume: (steps = 1) => {
      consumed += steps;
      if (consumed > limit) throw new MergeWorkLimitError();
    },
    used: () => consumed,
  };
};

type CharToken = Readonly<{
  char: string;
  key: string;
  kind: 'char';
  marks: MarkRecord;
}>;

type InlineElementToken = Readonly<{
  id: string;
  key: string;
  kind: 'inline';
  node: JsonElementNode;
}>;

type InlineToken = CharToken | InlineElementToken;

type DiffEdit = Readonly<{
  ambEnd: number;
  ambStart: number;
  end: number;
  inserted: readonly InlineToken[];
  start: number;
}>;

type InlineMergeOutcome =
  | Readonly<{ kind: 'merged'; node: JsonElementNode }>
  | Readonly<{ kind: 'conflict'; reason: MergeConflictReason }>;

export type MergeTextResult =
  | Readonly<{ children: readonly JsonNode[]; kind: 'merged' }>
  | Readonly<{ kind: 'conflict'; reason: MergeConflictReason }>;

const tokenizeChildren = (
  children: readonly JsonNode[],
  budget: MergeBudget
): readonly InlineToken[] => {
  const tokens: InlineToken[] = [];

  for (const child of children) {
    budget.consume();
    if (isTextNode(child)) {
      const marks = textMarksOf(child);

      for (const char of child.text) {
        budget.consume();
        tokens.push({
          char,
          key: `c:${char}`,
          kind: 'char',
          marks,
        });
      }
    } else if (isElementNode(child)) {
      const id = storedElementIdOf(child) ?? `anon:${tokens.length}`;

      tokens.push({
        id,
        key: `i:${id}`,
        kind: 'inline',
        node: child,
      });
    }
  }

  return tokens;
};

const tokensEqual = (
  left: readonly InlineToken[],
  right: readonly InlineToken[]
): boolean => {
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];

    if (a.kind !== b.kind) return false;
    if (a.kind === 'char' && b.kind === 'char') {
      if (a.char !== b.char || !jsonEqual(a.marks, b.marks)) return false;
    } else if (
      a.kind === 'inline' &&
      b.kind === 'inline' &&
      !jsonEqual(a.node, b.node)
    ) {
      return false;
    }
  }

  return true;
};

type MyersStep =
  | Readonly<{ kind: 'equal'; baseIndex: number; branchIndex: number }>
  | Readonly<{ kind: 'delete'; baseIndex: number }>
  | Readonly<{ kind: 'insert'; branchIndex: number }>;

const myersDiffTokens = (
  base: readonly InlineToken[],
  branch: readonly InlineToken[],
  budget: MergeBudget
): readonly MyersStep[] => {
  const n = base.length;
  const m = branch.length;
  let prefix = 0;

  while (prefix < n && prefix < m && base[prefix].key === branch[prefix].key) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    base[n - 1 - suffix].key === branch[m - 1 - suffix].key
  ) {
    suffix += 1;
  }

  budget.consume(prefix + suffix + 1);

  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  const steps: MyersStep[] = [];

  for (let i = 0; i < prefix; i += 1) {
    steps.push({ baseIndex: i, branchIndex: i, kind: 'equal' });
  }

  if (midN === 0) {
    for (let j = 0; j < midM; j += 1) {
      steps.push({ branchIndex: prefix + j, kind: 'insert' });
    }
  } else if (midM === 0) {
    for (let i = 0; i < midN; i += 1) {
      steps.push({ baseIndex: prefix + i, kind: 'delete' });
    }
  } else {
    const maxD = midN + midM;
    const offset = maxD;
    const trace: Int32Array[] = [];
    let v = new Int32Array(2 * maxD + 1);
    let foundD = -1;

    for (let d = 0; d <= maxD; d += 1) {
      budget.checkSignal();
      budget.consume(d + 1);
      trace.push(v.slice());
      const next = v.slice();

      for (let k = -d; k <= d; k += 2) {
        let x: number;

        if (k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])) {
          x = v[k + 1 + offset];
        } else {
          x = v[k - 1 + offset] + 1;
        }

        let y = x - k;

        while (
          x < midN &&
          y < midM &&
          base[prefix + x].key === branch[prefix + y].key
        ) {
          x += 1;
          y += 1;
          budget.consume();
        }

        next[k + offset] = x;

        if (x >= midN && y >= midM) {
          foundD = d;
          break;
        }
      }

      v = next;
      if (foundD !== -1) break;
    }

    const midSteps: MyersStep[] = [];
    let x = midN;
    let y = midM;

    for (let d = foundD; d > 0; d -= 1) {
      const prev = trace[d];
      const k = x - y;
      const prevK =
        k === -d || (k !== d && prev[k - 1 + offset] < prev[k + 1 + offset])
          ? k + 1
          : k - 1;
      const prevX = prev[prevK + offset];
      const prevY = prevX - prevK;

      while (x > prevX && y > prevY) {
        x -= 1;
        y -= 1;
        midSteps.push({
          baseIndex: prefix + x,
          branchIndex: prefix + y,
          kind: 'equal',
        });
      }

      if (x === prevX) {
        y -= 1;
        midSteps.push({ branchIndex: prefix + y, kind: 'insert' });
      } else {
        x -= 1;
        midSteps.push({ baseIndex: prefix + x, kind: 'delete' });
      }
    }

    while (x > 0 && y > 0) {
      x -= 1;
      y -= 1;
      midSteps.push({
        baseIndex: prefix + x,
        branchIndex: prefix + y,
        kind: 'equal',
      });
    }

    for (let idx = midSteps.length - 1; idx >= 0; idx -= 1) {
      steps.push(midSteps[idx]);
    }
  }

  for (let i = 0; i < suffix; i += 1) {
    steps.push({
      baseIndex: n - suffix + i,
      branchIndex: m - suffix + i,
      kind: 'equal',
    });
  }

  return steps;
};

const computeAmbiguityWindow = (
  base: readonly InlineToken[],
  start: number,
  end: number,
  inserted: readonly InlineToken[]
): readonly [number, number] => {
  if (inserted.length === 0 && end > start) {
    let leftStart = start;
    let leftEnd = end;

    while (leftStart > 0 && base[leftStart - 1].key === base[leftEnd - 1].key) {
      leftStart -= 1;
      leftEnd -= 1;
    }

    let rightStart = start;
    let rightEnd = end;

    while (
      rightEnd < base.length &&
      base[rightEnd].key === base[rightStart].key
    ) {
      rightStart += 1;
      rightEnd += 1;
    }

    return [leftStart, rightEnd];
  }

  if (start === end && inserted.length > 0) {
    let left = start;

    while (
      left > 0 &&
      base[left - 1].key ===
        inserted[
          (inserted.length -
            1 -
            ((start - left) % inserted.length) +
            inserted.length) %
            inserted.length
        ].key
    ) {
      left -= 1;
    }

    let right = end;

    while (
      right < base.length &&
      base[right].key === inserted[(right - end) % inserted.length].key
    ) {
      right += 1;
    }

    return [left, right];
  }

  return [start, end];
};

const buildEditScript = (
  base: readonly InlineToken[],
  branch: readonly InlineToken[],
  steps: readonly MyersStep[]
): Readonly<{
  edits: readonly DiffEdit[];
  retainedMap: ReadonlyMap<number, number>;
}> => {
  const edits: DiffEdit[] = [];
  const retainedMap = new Map<number, number>();
  let index = 0;

  while (index < steps.length) {
    const step = steps[index];

    if (step.kind === 'equal') {
      retainedMap.set(step.baseIndex, step.branchIndex);
      index += 1;
      continue;
    }

    let start = Number.POSITIVE_INFINITY;
    let end = -1;
    const inserted: InlineToken[] = [];

    while (index < steps.length && steps[index].kind !== 'equal') {
      const currentStep = steps[index];

      if (currentStep.kind === 'delete') {
        start = Math.min(start, currentStep.baseIndex);
        end = Math.max(end, currentStep.baseIndex + 1);
      } else {
        inserted.push(branch[currentStep.branchIndex]);
      }
      index += 1;
    }

    if (!Number.isFinite(start)) {
      let anchor = 0;

      for (let lookback = index - 1; lookback >= 0; lookback -= 1) {
        const prev = steps[lookback];

        if (prev.kind === 'equal') {
          anchor = prev.baseIndex + 1;
          break;
        }
        if (prev.kind === 'delete') {
          anchor = prev.baseIndex + 1;
          break;
        }
      }
      start = anchor;
      end = anchor;
    }

    const [ambStart, ambEnd] = computeAmbiguityWindow(
      base,
      start,
      end,
      inserted
    );

    edits.push({ ambEnd, ambStart, end, inserted, start });
  }

  return { edits, retainedMap };
};

const editsConflict = (left: DiffEdit, right: DiffEdit): boolean => {
  if (
    left.start === right.start &&
    left.end === right.end &&
    tokensEqual(left.inserted, right.inserted)
  ) {
    return false;
  }

  const leftIsInsert = left.start === left.end;
  const rightIsInsert = right.start === right.end;

  if (leftIsInsert || rightIsInsert) {
    return left.ambStart <= right.ambEnd && right.ambStart <= left.ambEnd;
  }

  const leftAmbiguous = left.ambStart < left.start || left.ambEnd > left.end;
  const rightAmbiguous =
    right.ambStart < right.start || right.ambEnd > right.end;

  if (leftAmbiguous || rightAmbiguous) {
    return left.ambStart < right.ambEnd && right.ambStart < left.ambEnd;
  }

  return left.start < right.end && right.start < left.end;
};

const retainedTokenMutated = (
  baseToken: InlineToken,
  branchToken: InlineToken
): boolean => {
  if (baseToken.kind === 'char' && branchToken.kind === 'char') {
    return !jsonEqual(baseToken.marks, branchToken.marks);
  }
  if (baseToken.kind === 'inline' && branchToken.kind === 'inline') {
    return !jsonEqual(baseToken.node, branchToken.node);
  }

  return true;
};

const detokenizeChildren = (
  tokens: readonly InlineToken[]
): readonly JsonNode[] => {
  const nodes: JsonNode[] = [];
  let textBuffer = '';
  let activeMarks: MarkRecord | null = null;

  const flushText = () => {
    if (activeMarks === null) return;
    nodes.push(
      Object.keys(activeMarks).length === 0
        ? { text: textBuffer }
        : { ...activeMarks, text: textBuffer }
    );
    textBuffer = '';
    activeMarks = null;
  };

  for (const token of tokens) {
    if (token.kind === 'char') {
      if (activeMarks !== null && jsonEqual(activeMarks, token.marks)) {
        textBuffer += token.char;
      } else {
        flushText();
        textBuffer = token.char;
        activeMarks = token.marks;
      }
    } else {
      flushText();
      nodes.push(token.node);
    }
  }

  flushText();

  return nodes.length === 0 ? [{ text: '' }] : nodes;
};

export const mergeTextChildren = (
  baseChildren: readonly JsonNode[],
  currentChildren: readonly JsonNode[],
  incomingChildren: readonly JsonNode[],
  budget: MergeBudget,
  mergeInlineElement: (
    base: JsonElementNode,
    current: JsonElementNode,
    incoming: JsonElementNode
  ) => InlineMergeOutcome,
  markPolicy?: TextMarkPolicy
): MergeTextResult => {
  if (jsonEqual(baseChildren, currentChildren)) {
    return { children: incomingChildren, kind: 'merged' };
  }
  if (jsonEqual(baseChildren, incomingChildren)) {
    return { children: currentChildren, kind: 'merged' };
  }
  if (jsonEqual(currentChildren, incomingChildren)) {
    return { children: currentChildren, kind: 'merged' };
  }

  const baseTokens = tokenizeChildren(baseChildren, budget);
  const currentTokens = tokenizeChildren(currentChildren, budget);
  const incomingTokens = tokenizeChildren(incomingChildren, budget);

  const stepsC = myersDiffTokens(baseTokens, currentTokens, budget);
  const stepsI = myersDiffTokens(baseTokens, incomingTokens, budget);
  const { edits: editsC, retainedMap: retainedC } = buildEditScript(
    baseTokens,
    currentTokens,
    stepsC
  );
  const { edits: editsI, retainedMap: retainedI } = buildEditScript(
    baseTokens,
    incomingTokens,
    stepsI
  );

  for (const ec of editsC) {
    for (const ei of editsI) {
      budget.consume();
      if (editsConflict(ec, ei)) {
        return { kind: 'conflict', reason: 'text-overlap' };
      }
    }
  }

  const checkEditedRangeAgainstOtherBranch = (
    edits: readonly DiffEdit[],
    otherRetained: ReadonlyMap<number, number>,
    otherTokens: readonly InlineToken[]
  ): MergeConflictReason | null => {
    for (const edit of edits) {
      for (let bIdx = edit.start; bIdx < edit.end; bIdx += 1) {
        const otherIdx = otherRetained.get(bIdx);

        if (otherIdx === undefined) continue;
        const baseToken = baseTokens[bIdx];
        const otherToken = otherTokens[otherIdx];

        if (retainedTokenMutated(baseToken, otherToken)) {
          return baseToken.kind === 'inline' ? 'delete-edit' : 'text-overlap';
        }
      }
    }

    return null;
  };

  const cVsI = checkEditedRangeAgainstOtherBranch(
    editsC,
    retainedI,
    incomingTokens
  );

  if (cVsI) return { kind: 'conflict', reason: cVsI };

  const iVsC = checkEditedRangeAgainstOtherBranch(
    editsI,
    retainedC,
    currentTokens
  );

  if (iVsC) return { kind: 'conflict', reason: iVsC };

  type TaggedEdit = Readonly<{
    edit: DiffEdit;
    source: 'both' | 'current' | 'incoming';
  }>;

  const combinedEdits: TaggedEdit[] = [];
  const matchedIncoming = new Set<number>();

  for (const ec of editsC) {
    const identicalIndex = editsI.findIndex(
      (ei, idx) =>
        !matchedIncoming.has(idx) &&
        ec.start === ei.start &&
        ec.end === ei.end &&
        tokensEqual(ec.inserted, ei.inserted)
    );

    if (identicalIndex !== -1) {
      matchedIncoming.add(identicalIndex);
      combinedEdits.push({ edit: ec, source: 'both' });
    } else {
      combinedEdits.push({ edit: ec, source: 'current' });
    }
  }

  editsI.forEach((ei, idx) => {
    if (!matchedIncoming.has(idx)) {
      combinedEdits.push({ edit: ei, source: 'incoming' });
    }
  });

  combinedEdits.sort((a, b) => {
    if (a.edit.start !== b.edit.start) return a.edit.start - b.edit.start;
    if (a.edit.end !== b.edit.end) return a.edit.end - b.edit.end;

    return a.source === 'current' ? -1 : 1;
  });

  const mergedTokens: InlineToken[] = [];
  let cursor = 0;

  const emitRetained = (until: number): MergeConflictReason | null => {
    for (let bIdx = cursor; bIdx < until; bIdx += 1) {
      budget.consume();
      const baseToken = baseTokens[bIdx];
      const cIdx = retainedC.get(bIdx);
      const iIdx = retainedI.get(bIdx);

      if (cIdx === undefined || iIdx === undefined) {
        return 'text-overlap';
      }

      const cToken = currentTokens[cIdx];
      const iToken = incomingTokens[iIdx];

      if (
        baseToken.kind === 'char' &&
        cToken.kind === 'char' &&
        iToken.kind === 'char'
      ) {
        const mergedMarks = mergeMarks(
          baseToken.marks,
          cToken.marks,
          iToken.marks,
          markPolicy
        );

        if (mergedMarks === null) return 'text-overlap';
        mergedTokens.push({
          char: baseToken.char,
          key: baseToken.key,
          kind: 'char',
          marks: mergedMarks,
        });
      } else if (
        baseToken.kind === 'inline' &&
        cToken.kind === 'inline' &&
        iToken.kind === 'inline'
      ) {
        const mergedInline = mergeInlineElement(
          baseToken.node,
          cToken.node,
          iToken.node
        );

        if (mergedInline.kind === 'conflict') return mergedInline.reason;
        mergedTokens.push({
          id: baseToken.id,
          key: baseToken.key,
          kind: 'inline',
          node: mergedInline.node,
        });
      } else {
        return 'structure';
      }
    }

    cursor = until;

    return null;
  };

  const policyOf = (key: string): TextMarkPolicyEntry =>
    markPolicy?.(key) ?? DEFAULT_MARK_POLICY_ENTRY;

  const baseCharMarksAt = (bIdx: number): MarkRecord | null => {
    if (bIdx < 0 || bIdx >= baseTokens.length) return null;
    const token = baseTokens[bIdx];

    return token.kind === 'char' ? token.marks : null;
  };

  const otherDeltaAt = (
    bIdx: number,
    otherRetained: ReadonlyMap<number, number>,
    otherTokens: readonly InlineToken[]
  ): Map<string, MarkDeltaOp> | null => {
    if (bIdx < 0 || bIdx >= baseTokens.length) return null;
    const baseToken = baseTokens[bIdx];

    if (baseToken.kind !== 'char') return null;
    const otherIdx = otherRetained.get(bIdx);

    if (otherIdx === undefined) return null;
    const otherToken = otherTokens[otherIdx];

    if (otherToken.kind !== 'char') return null;
    const delta = new Map<string, MarkDeltaOp>();
    const keys = new Set([
      ...Object.keys(baseToken.marks),
      ...Object.keys(otherToken.marks),
    ]);

    for (const key of keys) {
      const bVal = baseToken.marks[key];
      const oVal = otherToken.marks[key];

      if (!jsonEqual(bVal, oVal)) {
        delta.set(
          key,
          Object.hasOwn(otherToken.marks, key)
            ? { kind: 'set', value: oVal }
            : { kind: 'remove' }
        );
      }
    }

    return delta;
  };

  const effectiveDeltaAt = (
    leftIdx: number,
    rightIdx: number,
    otherRetained: ReadonlyMap<number, number>,
    otherTokens: readonly InlineToken[]
  ): Map<string, MarkDeltaOp> | 'conflict' => {
    const leftDelta = otherDeltaAt(leftIdx, otherRetained, otherTokens);
    const rightDelta = otherDeltaAt(rightIdx, otherRetained, otherTokens);
    const out = new Map<string, MarkDeltaOp>();
    const keys = new Set<string>([
      ...(leftDelta?.keys() ?? []),
      ...(rightDelta?.keys() ?? []),
    ]);

    for (const key of keys) {
      const l = leftDelta?.get(key);
      const r = rightDelta?.get(key);
      const { expand } = policyOf(key);

      if (l && r) {
        if (!jsonEqual(l, r)) return 'conflict';
        out.set(key, l);
      } else if (l) {
        if (expandsAtEnd(expand)) out.set(key, l);
      } else if (r && expandsAtStart(expand)) {
        out.set(key, r);
      }
    }

    return out;
  };

  const resolveInsertedTokens = (
    edit: DiffEdit,
    source: 'both' | 'current' | 'incoming'
  ): readonly InlineToken[] | null => {
    if (source === 'both' || edit.inserted.length === 0) {
      return edit.inserted;
    }
    const otherRetained = source === 'current' ? retainedI : retainedC;
    const otherTokens = source === 'current' ? incomingTokens : currentTokens;
    let effective: Map<string, MarkDeltaOp> | 'conflict';

    if (edit.start === edit.end) {
      effective = effectiveDeltaAt(
        edit.ambStart - 1,
        edit.ambStart,
        otherRetained,
        otherTokens
      );
      if (effective === 'conflict') return null;
      for (let pos = edit.ambStart + 1; pos <= edit.ambEnd; pos += 1) {
        budget.consume();
        const candidate = effectiveDeltaAt(
          pos - 1,
          pos,
          otherRetained,
          otherTokens
        );

        if (candidate === 'conflict' || !deltasEqual(effective, candidate)) {
          return null;
        }
      }
    } else {
      effective = effectiveDeltaAt(
        edit.start - 1,
        edit.end,
        otherRetained,
        otherTokens
      );
      if (effective === 'conflict') return null;
      if (edit.ambStart < edit.start || edit.ambEnd > edit.end) {
        const outer = effectiveDeltaAt(
          edit.ambStart - 1,
          edit.ambEnd,
          otherRetained,
          otherTokens
        );

        if (outer === 'conflict' || !deltasEqual(effective, outer)) {
          return null;
        }
      }
    }

    if (effective.size === 0) return edit.inserted;

    const baseLeftMarks = baseCharMarksAt(edit.start - 1);
    const baseRightMarks = baseCharMarksAt(edit.end);
    const adjusted: InlineToken[] = [];

    for (const token of edit.inserted) {
      if (token.kind !== 'char') {
        adjusted.push(token);
        continue;
      }
      const nextMarks: Record<string, unknown> = { ...token.marks };

      for (const [key, op] of effective) {
        const tokenHas = Object.hasOwn(token.marks, key);
        const tokenVal = token.marks[key];
        const matchesLeft =
          baseLeftMarks !== null &&
          Object.hasOwn(baseLeftMarks, key) === tokenHas &&
          (!tokenHas || jsonEqual(baseLeftMarks[key], tokenVal));
        const matchesRight =
          baseRightMarks !== null &&
          Object.hasOwn(baseRightMarks, key) === tokenHas &&
          (!tokenHas || jsonEqual(baseRightMarks[key], tokenVal));

        if (op.kind === 'set') {
          if (tokenHas && jsonEqual(tokenVal, op.value)) continue;
          if (tokenHas && !matchesLeft && !matchesRight) return null;
          nextMarks[key] = op.value;
        } else {
          if (!tokenHas) continue;
          if (!matchesLeft && !matchesRight) return null;
          delete nextMarks[key];
        }
      }

      if (hasExclusiveMarkConflict(nextMarks, markPolicy)) return null;
      adjusted.push({
        char: token.char,
        key: token.key,
        kind: 'char',
        marks: normalizeMarks(nextMarks),
      });
    }

    return adjusted;
  };

  for (const { edit, source } of combinedEdits) {
    const retainedError = emitRetained(edit.start);

    if (retainedError) return { kind: 'conflict', reason: retainedError };
    const resolvedInserted = resolveInsertedTokens(edit, source);

    if (resolvedInserted === null) {
      return { kind: 'conflict', reason: 'text-overlap' };
    }
    for (const token of resolvedInserted) {
      mergedTokens.push(token);
    }
    cursor = edit.end;
  }

  const tailError = emitRetained(baseTokens.length);

  if (tailError) return { kind: 'conflict', reason: tailError };

  return { children: detokenizeChildren(mergedTokens), kind: 'merged' };
};
