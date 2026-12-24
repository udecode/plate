import {
  BaseParagraphPlugin,
  childrenGet,
  createEditor,
  HistoryPlugin,
  selectionSet,
  setEditorReadOnly,
  setEditorViewing,
  textDeleteBackward,
  textInsert,
  textString,
  undo,
} from 'platejs';
import {
  authored,
  authoredChanges,
  authoredDecide,
  authoredSetView,
  authoredView,
  setEditorViewComposing,
} from 'platejs/authored';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import {
  createEditorInteractionFsmSpec,
  type EditorInteractionFsmAction,
  type EditorInteractionFsmState,
  runBoundedStateMachineBfs,
} from '../../test/src/laws/state-machine-bfs';

const light = process.argv.includes('--light');

type RuntimeModeAction =
  | 'clearReadOnly'
  | 'clearViewing'
  | 'compositionEnd'
  | 'compositionStart'
  | 'insertText'
  | 'setEditIntent'
  | 'setProposeIntent'
  | 'setReadOnly'
  | 'setViewing';

type RuntimeModeState = Readonly<{
  composing: boolean;
  intent: 'edit' | 'propose';
  pendingIntent: 'edit' | 'propose' | null;
  readOnly: boolean;
  viewing: boolean;
}>;

const RUNTIME_ACTIONS: readonly RuntimeModeAction[] = [
  'setReadOnly',
  'clearReadOnly',
  'setViewing',
  'clearViewing',
  'setProposeIntent',
  'setEditIntent',
  'compositionStart',
  'compositionEnd',
  'insertText',
];

const INITIAL_TEXT = 'seed';

function applyRuntimeActionToModel(
  state: RuntimeModeState,
  action: RuntimeModeAction
): RuntimeModeState {
  switch (action) {
    case 'setReadOnly': {
      return { ...state, readOnly: true };
    }
    case 'clearReadOnly': {
      return { ...state, readOnly: false };
    }
    case 'setViewing': {
      return { ...state, viewing: true };
    }
    case 'clearViewing': {
      return { ...state, viewing: false };
    }
    case 'setProposeIntent': {
      return state.composing
        ? { ...state, pendingIntent: 'propose' }
        : { ...state, intent: 'propose', pendingIntent: null };
    }
    case 'setEditIntent': {
      return state.composing
        ? { ...state, pendingIntent: 'edit' }
        : { ...state, intent: 'edit', pendingIntent: null };
    }
    case 'compositionStart': {
      return { ...state, composing: true };
    }
    case 'compositionEnd': {
      return {
        ...state,
        composing: false,
        intent: state.pendingIntent ?? state.intent,
        pendingIntent: null,
      };
    }
    case 'insertText': {
      return state;
    }
    default: {
      return state;
    }
  }
}

function replayRuntimeTrace(
  trace: readonly RuntimeModeAction[],
  opts?: Readonly<{ bypassReadOnlyGuard?: boolean }>
): Readonly<{
  reachedComposingDefer: boolean;
  reachedProposeTrack: boolean;
  reachedReadOnlyRefusal: boolean;
  reachedViewingRefusal: boolean;
}> {
  const editor = createEditor({
    initialValue: [{ children: [{ text: INITIAL_TEXT }], type: 'paragraph' }],
    plugins: [
      BaseParagraphPlugin,
      HistoryPlugin,
      authored({ authorId: 'bfs', mode: 'editing' }),
    ],
  });

  let model: RuntimeModeState = {
    composing: false,
    intent: 'edit',
    pendingIntent: null,
    readOnly: false,
    viewing: false,
  };
  let reachedReadOnlyRefusal = false;
  let reachedViewingRefusal = false;
  let reachedComposingDefer = false;
  let reachedProposeTrack = false;

  for (const action of trace) {
    const beforeText = textString(editor);
    const beforeJson = JSON.stringify(childrenGet(editor));
    const prevModel = model;
    model = applyRuntimeActionToModel(model, action);

    switch (action) {
      case 'setReadOnly': {
        if (!opts?.bypassReadOnlyGuard) setEditorReadOnly(editor, true);
        break;
      }
      case 'clearReadOnly': {
        setEditorReadOnly(editor, false);
        break;
      }
      case 'setViewing': {
        setEditorViewing(editor, true);
        break;
      }
      case 'clearViewing': {
        setEditorViewing(editor, false);
        break;
      }
      case 'setProposeIntent': {
        authoredSetView(editor, { intent: 'propose' });
        if (prevModel.composing) {
          const live = authoredView(editor);
          if (live.intent !== prevModel.intent) {
            throw new Error(
              `BFS-RT-COMPOSING-DEFER: authoredSetView(propose) applied during active composition (got ${live.intent}, expected ${prevModel.intent}).`
            );
          }
          reachedComposingDefer = true;
        }
        break;
      }
      case 'setEditIntent': {
        authoredSetView(editor, { intent: 'edit' });
        if (prevModel.composing) {
          const live = authoredView(editor);
          if (live.intent !== prevModel.intent) {
            throw new Error(
              `BFS-RT-COMPOSING-DEFER: authoredSetView(edit) applied during active composition (got ${live.intent}, expected ${prevModel.intent}).`
            );
          }
          reachedComposingDefer = true;
        }
        break;
      }
      case 'compositionStart': {
        setEditorViewComposing(editor, true);
        break;
      }
      case 'compositionEnd': {
        setEditorViewComposing(editor, false);
        break;
      }
      case 'insertText': {
        editor.tx((tx) => {
          selectionSet(tx, {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 0, path: [0, 0] },
            kind: 'text',
          });
          textInsert(tx, 'x');
        });
        const afterText = textString(editor);
        const afterJson = JSON.stringify(childrenGet(editor));

        if (model.readOnly) {
          if (afterJson !== beforeJson) {
            throw new Error(
              `BFS-RT-READONLY-REFUSAL: readOnly editor mutated on insertText (${beforeText} -> ${afterText}) along trace [${trace.join(' -> ')}].`
            );
          }
          reachedReadOnlyRefusal = true;
        } else if (model.viewing) {
          if (afterJson !== beforeJson) {
            throw new Error(
              `BFS-RT-VIEWING-REFUSAL: viewing editor mutated on insertText (${beforeText} -> ${afterText}) along trace [${trace.join(' -> ')}].`
            );
          }
          reachedViewingRefusal = true;
        } else if (model.intent === 'propose') {
          const pending = authoredChanges(editor).items;
          if (pending.length === 0) {
            throw new Error(
              `BFS-RT-PROPOSE-CONFINEMENT: propose-mode insertText leaked without authored change mark along trace [${trace.join(' -> ')}].`
            );
          }
          reachedProposeTrack = true;
          authoredDecide(editor, { action: 'reject', changes: pending });
          if (textString(editor) !== beforeText) {
            throw new Error(
              `BFS-RT-PROPOSE-CONFINEMENT: rejecting proposed insertText failed to restore "${beforeText}" (got "${textString(editor)}").`
            );
          }
        } else {
          if (afterText === beforeText) {
            throw new Error(
              `BFS-RT-EDIT-LIVENESS: writable edit-mode insertText was dropped along trace [${trace.join(' -> ')}].`
            );
          }
          undo(editor);
          if (textString(editor) !== beforeText) {
            throw new Error(
              `BFS-RT-UNDO-REVERSIBLE: undo failed to restore "${beforeText}" after insertText (got "${textString(editor)}").`
            );
          }
          editor.tx((tx) => {
            selectionSet(tx, {
              anchor: { offset: 1, path: [0, 0] },
              focus: { offset: 1, path: [0, 0] },
              kind: 'text',
            });
            textDeleteBackward(tx);
          });
          undo(editor);
          if (textString(editor) !== beforeText) {
            throw new Error(
              `BFS-RT-UNDO-REVERSIBLE: undo failed to restore "${beforeText}" after deleteBackward (got "${textString(editor)}").`
            );
          }
        }
        break;
      }
    }
  }

  return {
    reachedComposingDefer,
    reachedProposeTrack,
    reachedReadOnlyRefusal,
    reachedViewingRefusal,
  };
}

function collectRuntimeTraces(
  maxDepth: number
): ReadonlyArray<readonly RuntimeModeAction[]> {
  const initial: RuntimeModeState = {
    composing: false,
    intent: 'edit',
    pendingIntent: null,
    readOnly: false,
    viewing: false,
  };
  const visited = new Set<string>([JSON.stringify(initial)]);
  const queue: Array<{
    readonly depth: number;
    readonly state: RuntimeModeState;
    readonly trace: readonly RuntimeModeAction[];
  }> = [{ depth: 0, state: initial, trace: [] }];
  const traces: Array<readonly RuntimeModeAction[]> = [];

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur.depth >= maxDepth) continue;
    for (const action of RUNTIME_ACTIONS) {
      const next = applyRuntimeActionToModel(cur.state, action);
      const nextTrace = [...cur.trace, action];
      if (action === 'insertText') {
        traces.push(nextTrace);
        continue;
      }
      const key = JSON.stringify(next);
      if (visited.has(key)) continue;
      visited.add(key);
      traces.push(nextTrace);
      queue.push({ depth: cur.depth + 1, state: next, trace: nextTrace });
    }
  }
  return traces;
}

function assertFsmClean(
  label: string,
  customStep?: (
    state: EditorInteractionFsmState,
    action: EditorInteractionFsmAction
  ) => EditorInteractionFsmState | null
) {
  const baseSpec = createEditorInteractionFsmSpec(customStep);
  const report = runBoundedStateMachineBfs({
    ...baseSpec,
    maxDepth: light ? 5 : 7,
    maxStates: light ? 2000 : 4000,
  });
  if (!report.ok) {
    const first = report.counterexamples[0];
    throw new Error(
      `${label}: ${first?.invariant ?? 'FSM-DEADLOCK'} (${first?.detail ?? `deadlocks=${report.deadlockStates}`}) trace=[${(first?.trace ?? []).join(' -> ')}]`
    );
  }
  return report;
}

const startedAt = Date.now();

// 1. Exhaustive bounded BFS over editor focus/overlay/IME/pointer-resize FSM
const baseSpec = createEditorInteractionFsmSpec();
const seenFocus = new Set<string>();
const seenOverlay = new Set<string>();
let sawComposing = false;
let sawPointerResize = false;

const trackedStep = (
  state: EditorInteractionFsmState,
  action: EditorInteractionFsmAction
) => {
  const next = baseSpec.step(state, action);
  if (next) {
    seenFocus.add(next.focusOwner);
    seenOverlay.add(next.overlayKind);
    if (next.imeState === 'composing') sawComposing = true;
    if (action === 'resizeObserver' && state.pointerActive) {
      sawPointerResize = true;
    }
  }
  return next;
};

const fsmReport = assertFsmClean('editor-interaction-fsm', trackedStep);

assertReached(
  'fsm-all-focus-owners',
  seenFocus.has('editor') &&
    seenFocus.has('overlay') &&
    seenFocus.has('outside')
);
assertReached(
  'fsm-all-overlay-kinds',
  seenOverlay.has('closed') &&
    seenOverlay.has('menu') &&
    seenOverlay.has('popover')
);
assertReached('fsm-ime-composing', sawComposing);
assertReached('fsm-pointer-resize', sawPointerResize);

// 2. Real Plate kernel/authored/scope BFS trace replay
const runtimeTraces = collectRuntimeTraces(light ? 3 : 4);
let reachedReadOnly = false;
let reachedViewing = false;
let reachedComposingDefer = false;
let reachedPropose = false;

for (const trace of runtimeTraces) {
  const cov = replayRuntimeTrace(trace);
  if (cov.reachedReadOnlyRefusal) reachedReadOnly = true;
  if (cov.reachedViewingRefusal) reachedViewing = true;
  if (cov.reachedComposingDefer) reachedComposingDefer = true;
  if (cov.reachedProposeTrack) reachedPropose = true;
}

assertReached('runtime-readOnly-refusal', reachedReadOnly);
assertReached('runtime-viewing-refusal', reachedViewing);
assertReached('runtime-composing-defer', reachedComposingDefer);
assertReached('runtime-propose-track', reachedPropose);

// 3. 6-for-6 mutant calibration proving every invariant catches real bug classes
assertCalibration('M1-multi-overlay-920eeb81d5', 'FSM-NO-MULTI-OVERLAY', () => {
  assertFsmClean('M1', (state, action) => {
    const next = baseSpec.step(state, action);
    if (!next) return null;
    if (action === 'openPopover' && state.overlayCount >= 1) {
      return { ...next, overlayCount: state.overlayCount + 1 };
    }
    return next;
  });
});

assertCalibration('M2-stuck-composition', 'FSM-NO-STUCK-COMPOSITION', () => {
  assertFsmClean('M2', (state, action) => {
    if (action === 'blurEditor') {
      return { ...state, focusOwner: 'outside', pointerActive: false };
    }
    return baseSpec.step(state, action);
  });
});

assertCalibration('M3-escape-focus-drop', 'FSM-ESCAPE-RESTORES-FOCUS', () => {
  assertFsmClean('M3', (state, action) => {
    if (action === 'dismissEscape' && state.overlayCount > 0) {
      return {
        ...state,
        focusOwner: 'outside',
        overlayCount: 0,
        overlayKind: 'closed',
      };
    }
    return baseSpec.step(state, action);
  });
});

assertCalibration(
  'M4-resize-selection-wipe-77c7666971',
  'FSM-RESIZE-PRESERVES-SELECTION',
  () => {
    assertFsmClean('M4', (state, action) => {
      if (action === 'resizeObserver' && state.pointerActive) {
        return { ...state, selectionMode: 'none' };
      }
      return baseSpec.step(state, action);
    });
  }
);

assertCalibration(
  'M5-undo-reopens-overlay',
  'FSM-UNDO-NO-OVERLAY-REOPEN',
  () => {
    assertFsmClean('M5', (state, action) => {
      if (action === 'undo' && state.overlayCount === 0) {
        return { ...state, overlayCount: 1, overlayKind: 'popover' };
      }
      return baseSpec.step(state, action);
    });
  }
);

assertCalibration('M6-runtime-readonly-leak', 'BFS-RT-READONLY-REFUSAL', () => {
  replayRuntimeTrace(['setReadOnly', 'insertText'], {
    bypassReadOnlyGuard: true,
  });
});

const elapsedMs = Date.now() - startedAt;
console.info(
  `editor-fsm-bfs: ok (mode=${light ? 'light' : 'full'}, fsmStates=${fsmReport.statesExplored}, fsmTransitions=${fsmReport.transitionsEvaluated}, runtimeTraces=${runtimeTraces.length}, mutantsKilled=6/6, ${elapsedMs}ms)`
);
