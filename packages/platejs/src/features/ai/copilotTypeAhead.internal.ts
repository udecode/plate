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
    const snap = current.lane.snapshot();
    const snapAnchor = snap.anchor?.kind === 'point' ? snap.anchor : null;
    if (
      snapAnchor &&
      docSteps.length === 1 &&
      docSteps[0]?.kind === 'spliceText' &&
      docSteps[0].removed === '' &&
      pathEquals(docSteps[0].path, snapAnchor.at.path) &&
      docSteps[0].offset === snapAnchor.at.offset &&
      typeof docSteps[0].insert === 'string' &&
      docSteps[0].insert.length > 0
    ) {
      const leafEntry = nodesGet(tx, docSteps[0].path);
      const leafMarks =
        leafEntry &&
        typeof leafEntry[0] === 'object' &&
        leafEntry[0] !== null &&
        'text' in leafEntry[0]
          ? normalizeTextMarks(leafEntry[0])
          : normalizeTextMarks(null);
      const matched = matchCopilotTypeAhead(
        current.nodes,
        docSteps[0].insert,
        leafMarks
      );
      if (matched) {
        pendingTA = {
          consumed: matched.consumed,
          prevAnchor: snapAnchor.at,
          remaining: matched.remaining,
        };
      }
    }
  }
  if (!pendingTA) return current;
  if (rt.activeStream) {
    rt.activeStream.consumedNodes = coalesceInlineNodes([
      ...rt.activeStream.consumedNodes,
      ...pendingTA.consumed,
    ]);
  }
  if (pendingTA.remaining.length === 0) {
    current.lane.abort({ tx });
    setDraftLaneEntry(tx, null);
    return null;
  }
  current.lane.revise({ hypothesisTail: pendingTA.remaining }, { tx });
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
  tx: Transaction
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

  const block = nodesBlock(owner, { at: selection });
  const liveBlockKey = block ? owner.key(block[0]) : null;
  if (String(liveBlockKey) !== String(current.snap.meta.blockKey)) return;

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
