import {
  type Commit,
  type Descendant,
  type Editor,
  type InsertTextInput,
  isPoint,
  isRange,
  isTextNode,
  marksGet,
  type NodeKey,
  nodesBlock,
  nodesGet,
  pathEquals,
  pointEquals,
  rangeEquals,
  rangeIsCollapsed,
  selectionGet,
  type SpeculativeLane,
  type SpeculativeLaneSnapshot,
  type Step,
  type Transaction,
} from '../../core';
import { getTxDraft } from '../../core/tx-internal';
import { isEditorViewComposing } from '../../core/view-composition';
import {
  coalesceInlineNodes,
  matchCopilotTypeAhead,
  normalizeTextMarks,
} from './copilotInline.internal';
import type {
  CopilotEditorRuntime,
  CopilotLaneMeta,
} from './copilotTypes.internal';

export type CopilotDraftLaneEntry = {
  blockKey: NodeKey;
  lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>;
  nodes: readonly Descendant[];
};

export const getTxRecordedSteps = (tx: Transaction): readonly Step[] =>
  getTxDraft(tx)?.recordedSteps ?? tx.steps;

export const isDirectTextInsertStep = (step: Step | undefined): boolean =>
  (step?.kind === 'spliceText' && step.removed === '') ||
  (step?.kind === 'spliceChildren' &&
    step.removed.length === 0 &&
    step.insert.length > 0 &&
    step.insert.every(isTextNode));

const extractDirectInsertedText = (
  tx: Transaction,
  step: Step
): Readonly<{ marks: Record<string, unknown>; text: string }> | null => {
  if (
    step.kind === 'spliceText' &&
    step.removed === '' &&
    typeof step.insert === 'string' &&
    step.insert.length > 0
  ) {
    const sel = selectionGet(tx);
    const leafEntry =
      (sel && isRange(sel) ? nodesGet(tx, sel.anchor.path) : undefined) ??
      nodesGet(tx, step.path);
    const marks =
      leafEntry && isTextNode(leafEntry[0])
        ? normalizeTextMarks(leafEntry[0])
        : normalizeTextMarks(null);
    return { marks, text: step.insert };
  }
  if (
    step.kind === 'spliceChildren' &&
    step.removed.length === 0 &&
    step.insert.length > 0 &&
    step.insert.every(isTextNode)
  ) {
    const text = step.insert.map((n) => n.text).join('');
    if (!text) return null;
    const first = step.insert[0];
    return { marks: normalizeTextMarks(first), text };
  }
  return null;
};

export const accumulateTxConsumed = (
  rt: CopilotEditorRuntime,
  tx: Transaction,
  delta: readonly Descendant[]
): readonly Descendant[] => {
  const draft = getTxDraft(tx);
  if (!draft) return delta;
  const prev = rt.txConsumed.get(draft);
  const next = prev ? coalesceInlineNodes([...prev, ...delta]) : delta;
  rt.txConsumed.set(draft, next);
  return next;
};

export function applyPendingCopilotTypeAheadInTx(
  rt: CopilotEditorRuntime,
  tx: Transaction,
  current: CopilotDraftLaneEntry,
  hasDraft: boolean,
  setDraftLaneEntry: (tx: object, value: CopilotDraftLaneEntry | null) => void
): CopilotDraftLaneEntry | null {
  let pendingTA = rt.pendingTypeAhead;
  if (pendingTA) {
    rt.pendingTypeAhead = null;
  } else if (!hasDraft) {
    const docSteps = getTxRecordedSteps(tx).filter(
      (s) => s.kind !== 'setSelection'
    );
    const snap = current.lane.snapshot(tx);
    const snapAnchor = snap.anchor?.kind === 'point' ? snap.anchor : null;
    const sel = selectionGet(tx);
    const liveBlock =
      sel && isRange(sel) && rangeIsCollapsed(sel)
        ? nodesBlock(tx, { at: sel })
        : undefined;
    const liveBlockKey = liveBlock ? tx.key(liveBlock[0]) : null;
    if (
      snapAnchor &&
      docSteps.length === 1 &&
      liveBlockKey !== null &&
      String(liveBlockKey) === String(current.blockKey)
    ) {
      const step = docSteps[0];
      const inserted = step ? extractDirectInsertedText(tx, step) : null;
      const snapLeafIdx = snapAnchor.at.path.at(-1);
      const expectedSpliceIndex =
        snapLeafIdx === undefined
          ? -1
          : snapAnchor.at.offset === 0
            ? snapLeafIdx
            : snapLeafIdx + 1;
      const matchesAnchor =
        step?.kind === 'spliceText'
          ? pathEquals(step.path, snapAnchor.at.path) &&
            step.offset === snapAnchor.at.offset &&
            sel !== null &&
            isRange(sel) &&
            sel.anchor.offset === step.offset + (inserted?.text.length ?? 0)
          : step?.kind === 'spliceChildren' &&
            pathEquals(step.path, snapAnchor.at.path.slice(0, -1)) &&
            step.index === expectedSpliceIndex &&
            sel !== null &&
            isRange(sel) &&
            sel.anchor.path.at(-1) === step.index &&
            sel.anchor.offset === (inserted?.text.length ?? 0);

      if (inserted && matchesAnchor) {
        const matched = matchCopilotTypeAhead(
          current.nodes,
          inserted.text,
          inserted.marks
        );
        if (matched && sel && isRange(sel)) {
          pendingTA = {
            consumed: matched.consumed,
            prevAnchor: sel.anchor,
            remaining: matched.remaining,
          };
        }
      }
    }
  }
  if (!pendingTA) return current;
  const accumulated = accumulateTxConsumed(rt, tx, pendingTA.consumed);
  const metaPatch: CopilotLaneMeta = {
    ...current.lane.snapshot(tx).meta,
    blockKey: current.blockKey,
    consumedDelta: accumulated,
  };
  if (pendingTA.remaining.length === 0) {
    current.lane.abort({ meta: metaPatch, tx });
    setDraftLaneEntry(tx, null);
    return null;
  }
  current.lane.revise(
    { hypothesisTail: pendingTA.remaining, meta: metaPatch },
    { tx }
  );
  const revised: CopilotDraftLaneEntry = {
    blockKey: current.blockKey,
    lane: current.lane,
    nodes: pendingTA.remaining,
  };
  setDraftLaneEntry(tx, revised);
  return revised;
}

export function tryApplyCopilotTypeAheadCommit(
  owner: Editor,
  rt: CopilotEditorRuntime,
  commit: Commit,
  live: {
    readonly lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>;
    readonly snap: SpeculativeLaneSnapshot<
      readonly Descendant[],
      CopilotLaneMeta
    >;
  } | null,
  detachLane: () => void
): boolean {
  const pendingTA = rt.pendingTypeAhead;
  rt.pendingTypeAhead = null;
  if (!pendingTA || live === null) return false;

  const { steps } = commit as {
    readonly steps?: ReadonlyArray<{
      readonly insert?: unknown;
      readonly kind?: string;
      readonly offset?: number;
      readonly path?: readonly number[];
      readonly removed?: unknown;
    }>;
  };
  const docSteps = Array.isArray(steps)
    ? steps.filter((s) => s.kind !== 'setSelection')
    : [];
  const selNow = selectionGet(owner);
  const parentPath = pendingTA.prevAnchor.path.slice(0, -1);
  const isDirectTextInsert =
    docSteps.length === 1 &&
    ((docSteps[0]?.kind === 'spliceText' &&
      docSteps[0].removed === '' &&
      Array.isArray(docSteps[0].path) &&
      pathEquals(docSteps[0].path, pendingTA.prevAnchor.path) &&
      docSteps[0].offset === pendingTA.prevAnchor.offset) ||
      (docSteps[0]?.kind === 'spliceChildren' &&
        Array.isArray(docSteps[0].removed) &&
        docSteps[0].removed.length === 0 &&
        Array.isArray(docSteps[0].path) &&
        pathEquals(docSteps[0].path, parentPath) &&
        Array.isArray(docSteps[0].insert) &&
        docSteps[0].insert.length > 0 &&
        docSteps[0].insert.every(
          (n: unknown) =>
            typeof n === 'object' &&
            n !== null &&
            typeof (n as { text?: unknown }).text === 'string' &&
            !('children' in n)
        )));

  if (!isDirectTextInsert || !selNow || !rangeIsCollapsed(selNow)) return false;

  if (rt.activeStream) {
    rt.activeStream.consumedNodes = coalesceInlineNodes([
      ...rt.activeStream.consumedNodes,
      ...pendingTA.consumed,
    ]);
  }
  if (pendingTA.remaining.length > 0) {
    const livePointAnchor =
      live.snap.anchor?.kind === 'point' ? live.snap.anchor : null;
    live.lane.revise({
      anchor: {
        ...livePointAnchor,
        at: selNow.anchor,
        kind: 'point' as const,
      },
      hypothesisTail: pendingTA.remaining,
    });
  } else {
    live.lane.abort();
    detachLane();
  }
  return true;
}

export function captureCopilotTypeAheadOnInsertText(
  owner: Editor,
  rt: CopilotEditorRuntime,
  current: {
    readonly lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>;
    readonly snap: SpeculativeLaneSnapshot<
      readonly Descendant[],
      CopilotLaneMeta
    >;
  } | null,
  input: InsertTextInput,
  tx: Transaction,
  toOwnerPoint?: (
    viewOrTx: Editor | Transaction,
    blockKey: NodeKey,
    point: import('../../core').Point | null
  ) => import('../../core').Point | null
): void {
  const selection = selectionGet(tx);
  const { at } = input as { readonly at?: unknown };

  if (
    !input.text ||
    !selection ||
    !current ||
    isEditorViewComposing(owner) ||
    !isRange(selection) ||
    !rangeIsCollapsed(selection) ||
    (at !== undefined &&
      !(
        (isRange(at) && rangeEquals(at, selection)) ||
        (isPoint(at) && pointEquals(at, selection.anchor))
      ))
  ) {
    return;
  }

  const block = nodesBlock(tx, { at: selection });
  const liveBlockKey = block ? tx.key(block[0]) : null;
  if (String(liveBlockKey) !== String(current.snap.meta.blockKey)) return;

  const snapAnchor =
    current.snap.anchor?.kind === 'point' ? current.snap.anchor : null;
  if (snapAnchor) {
    const ownerSelPoint = toOwnerPoint
      ? toOwnerPoint(tx, current.snap.meta.blockKey, selection.anchor)
      : selection.anchor;
    if (!ownerSelPoint || !pointEquals(ownerSelPoint, snapAnchor.at)) return;
  }

  const rawMarks = (input as { readonly marks?: unknown }).marks;
  const effectiveMarks = normalizeTextMarks(
    rawMarks === false
      ? null
      : rawMarks === true || rawMarks === undefined
        ? marksGet(tx)
        : (rawMarks as Record<string, unknown>)
  );
  const matched = matchCopilotTypeAhead(
    current.snap.hypothesisTail,
    input.text,
    effectiveMarks
  );
  if (!matched) return;

  rt.pendingTypeAhead = {
    consumed: matched.consumed,
    prevAnchor: selection.anchor,
    remaining: matched.remaining,
  };
}
