import {
  blockOf,
  type Editor,
  isCollapsed,
  isTextNode,
  type LaneSnapshot,
  marksAt,
  type NodeJSON,
  rangeOf,
  type Receipt,
  selectionOf,
  type SpeculativeLane,
  type Step,
  type Transaction,
} from '../../core';
import { pointEquals } from './aiTree.internal';
import {
  coalesceInlineNodes,
  matchCopilotTypeAhead,
  normalizeTextMarks,
} from './copilotInline.internal';
import {
  type CopilotEditorRuntime,
  type CopilotLaneMeta,
  isCopilotComposing,
} from './copilotTypes.internal';

const isDirectTextInsertStep = (step: Step | undefined): boolean =>
  step?.kind === 'replace' &&
  step.range.anchor.pos === step.range.focus.pos &&
  step.insert.value.children.length > 0 &&
  step.insert.value.children.every(isTextNode);

export function tryApplyCopilotTypeAheadCommit(
  owner: Editor,
  rt: CopilotEditorRuntime,
  receipt: Receipt,
  live: {
    readonly lane: SpeculativeLane<readonly NodeJSON[], CopilotLaneMeta>;
    readonly snap: LaneSnapshot<readonly NodeJSON[], CopilotLaneMeta>;
  } | null,
  detachLane: () => void
): boolean {
  const pendingTA = rt.pendingTypeAhead;
  rt.pendingTypeAhead = null;
  if (!pendingTA || live === null) return false;

  const docSteps = receipt.change.steps.filter((s) => s.kind !== 'selection');
  const selRange = rangeOf(selectionOf(owner));
  const isDirectInsert =
    docSteps.length === 1 &&
    isDirectTextInsertStep(docSteps[0]) &&
    docSteps[0]?.kind === 'replace' &&
    pointEquals(docSteps[0].range.anchor, pendingTA.prevAnchor);

  if (!isDirectInsert || !selRange || !isCollapsed(selRange)) return false;

  if (rt.activeStream) {
    rt.activeStream.consumedNodes = coalesceInlineNodes([
      ...rt.activeStream.consumedNodes,
      ...pendingTA.consumed,
    ]);
  }
  if (pendingTA.remaining.length > 0) {
    live.lane.revise({
      at: { anchor: selRange.anchor, focus: selRange.anchor },
      tail: pendingTA.remaining,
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
    readonly lane: SpeculativeLane<readonly NodeJSON[], CopilotLaneMeta>;
    readonly snap: LaneSnapshot<readonly NodeJSON[], CopilotLaneMeta>;
  } | null,
  input: string,
  tx: Transaction
): void {
  const range = rangeOf(selectionOf(tx));

  if (
    !input ||
    !range ||
    !current ||
    isCopilotComposing(owner) ||
    !isCollapsed(range)
  ) {
    return;
  }

  const block = blockOf(tx, range.anchor);
  if (!block || String(block.key) !== String(current.snap.meta.blockKey)) {
    return;
  }

  if (!pointEquals(range.anchor, current.snap.at.anchor)) return;

  const effectiveMarks = normalizeTextMarks(marksAt(tx.state, range.anchor));
  const matched = matchCopilotTypeAhead(
    current.snap.tail,
    input,
    effectiveMarks
  );
  if (!matched) return;

  rt.pendingTypeAhead = {
    consumed: matched.consumed,
    prevAnchor: range.anchor,
    remaining: matched.remaining,
  };
}
