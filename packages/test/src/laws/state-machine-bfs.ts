export type StateMachineInvariant<TState, TAction> = Readonly<{
  check: (
    state: TState,
    prevState: TState | null,
    action: TAction | null
  ) => string | null;
  name: string;
}>;

export type StateMachineSpec<TState, TAction> = Readonly<{
  actions: readonly TAction[];
  /** Optional predicate identifying safe home states for deadlock/recovery verification. */
  canReachHome?: (state: TState) => boolean;
  initialStates: readonly TState[];
  invariants: ReadonlyArray<StateMachineInvariant<TState, TAction>>;
  keyOf?: (state: TState) => string;
  maxDepth?: number;
  maxStates?: number;
  step: (state: TState, action: TAction) => TState | null;
}>;

export type StateMachineCounterexample<TState, TAction> = Readonly<{
  detail: string;
  finalState: TState;
  initialState: TState;
  invariant: string;
  trace: readonly TAction[];
}>;

export type StateMachineBfsReport<TState, TAction> = Readonly<{
  counterexamples: ReadonlyArray<StateMachineCounterexample<TState, TAction>>;
  deadlockStates: number;
  durationMs: number;
  maxDepthReached: number;
  ok: boolean;
  statesExplored: number;
  transitionsEvaluated: number;
}>;

/**
 * Speed 0 bounded BFS state-space model checker (zero external runtime, <1s).
 * Exhaustively explores reachable states up to `maxDepth`/`maxStates` and
 * returns the guaranteed shortest counterexample trace for every invariant break.
 */
export function runBoundedStateMachineBfs<TState, TAction>(
  spec: StateMachineSpec<TState, TAction>
): StateMachineBfsReport<TState, TAction> {
  const startedAt = Date.now();
  const maxDepth = spec.maxDepth ?? 8;
  const maxStates = spec.maxStates ?? 10_000;
  const keyOf = spec.keyOf ?? ((s: TState) => JSON.stringify(s));

  interface QueueItem {
    readonly depth: number;
    readonly initialState: TState;
    readonly state: TState;
    readonly trace: readonly TAction[];
  }

  const visited = new Set<string>();
  const queue: QueueItem[] = [];
  const counterexamples: Array<StateMachineCounterexample<TState, TAction>> =
    [];
  const brokenInvariants = new Set<string>();
  let transitionsEvaluated = 0;
  let maxDepthReached = 0;
  let deadlockStates = 0;

  for (const init of spec.initialStates) {
    const k = keyOf(init);
    if (visited.has(k)) continue;
    visited.add(k);
    for (const inv of spec.invariants) {
      const err = inv.check(init, null, null);
      if (err && !brokenInvariants.has(inv.name)) {
        brokenInvariants.add(inv.name);
        counterexamples.push({
          detail: err,
          finalState: init,
          initialState: init,
          invariant: inv.name,
          trace: [],
        });
      }
    }
    queue.push({ depth: 0, initialState: init, state: init, trace: [] });
  }

  let head = 0;
  while (head < queue.length && visited.size <= maxStates) {
    const cur = queue[head];
    head += 1;
    if (cur.depth > maxDepthReached) maxDepthReached = cur.depth;
    if (cur.depth >= maxDepth) continue;

    let outgoing = 0;
    for (const action of spec.actions) {
      transitionsEvaluated += 1;
      const next = spec.step(cur.state, action);
      if (next === null) continue;
      outgoing += 1;
      const nextTrace = [...cur.trace, action];

      for (const inv of spec.invariants) {
        if (brokenInvariants.has(inv.name)) continue;
        const err = inv.check(next, cur.state, action);
        if (err) {
          brokenInvariants.add(inv.name);
          counterexamples.push({
            detail: err,
            finalState: next,
            initialState: cur.initialState,
            invariant: inv.name,
            trace: nextTrace,
          });
        }
      }

      const nextKey = keyOf(next);
      if (!visited.has(nextKey) && visited.size < maxStates) {
        visited.add(nextKey);
        queue.push({
          depth: cur.depth + 1,
          initialState: cur.initialState,
          state: next,
          trace: nextTrace,
        });
      }
    }
    if (outgoing === 0) {
      deadlockStates += 1;
    }
  }

  return {
    counterexamples,
    deadlockStates,
    durationMs: Date.now() - startedAt,
    maxDepthReached,
    ok: counterexamples.length === 0 && deadlockStates === 0,
    statesExplored: visited.size,
    transitionsEvaluated,
  };
}

export type EditorInteractionFsmState = Readonly<{
  focusOwner: 'editor' | 'outside' | 'overlay';
  imeState: 'composing' | 'idle';
  overlayCount: number;
  overlayKind: 'closed' | 'dialog' | 'menu' | 'popover';
  pointerActive: boolean;
  selectionMode: 'collapsed' | 'expanded' | 'node' | 'none';
}>;

export type EditorInteractionFsmAction =
  | 'blurEditor'
  | 'compositionEnd'
  | 'compositionStart'
  | 'dismissEscape'
  | 'dismissOutside'
  | 'focusEditor'
  | 'openMenu'
  | 'openPopover'
  | 'pointerDown'
  | 'pointerUp'
  | 'reactCommit'
  | 'resizeObserver'
  | 'undo';

/**
 * Built-in Speed 0 reference specification for Plate editor focus/overlay/IME/
 * pointer-resize interaction state machines. Callers can inject custom reducers
 * (or faulty mutants) to verify invariants in <100ms.
 */
export function createEditorInteractionFsmSpec(
  customStep?: (
    state: EditorInteractionFsmState,
    action: EditorInteractionFsmAction
  ) => EditorInteractionFsmState | null
): StateMachineSpec<EditorInteractionFsmState, EditorInteractionFsmAction> {
  const defaultStep = (
    state: EditorInteractionFsmState,
    action: EditorInteractionFsmAction
  ): EditorInteractionFsmState => {
    switch (action) {
      case 'focusEditor': {
        return {
          ...state,
          focusOwner: 'editor',
          selectionMode:
            state.selectionMode === 'none' ? 'collapsed' : state.selectionMode,
        };
      }
      case 'blurEditor': {
        return {
          ...state,
          focusOwner: 'outside',
          imeState: 'idle',
          pointerActive: false,
        };
      }
      case 'openMenu': {
        return {
          ...state,
          focusOwner: 'overlay',
          imeState: 'idle',
          overlayCount: 1,
          overlayKind: 'menu',
        };
      }
      case 'openPopover': {
        return {
          ...state,
          focusOwner: 'overlay',
          imeState: 'idle',
          overlayCount: 1,
          overlayKind: 'popover',
        };
      }
      case 'dismissEscape': {
        return state.overlayCount > 0
          ? {
              ...state,
              focusOwner: 'editor',
              overlayCount: 0,
              overlayKind: 'closed',
            }
          : state;
      }
      case 'dismissOutside': {
        return state.overlayCount > 0
          ? {
              ...state,
              focusOwner: 'outside',
              imeState: 'idle',
              overlayCount: 0,
              overlayKind: 'closed',
              pointerActive: false,
            }
          : state;
      }
      case 'compositionStart': {
        return state.focusOwner === 'editor'
          ? { ...state, imeState: 'composing' }
          : state;
      }
      case 'compositionEnd': {
        return { ...state, imeState: 'idle' };
      }
      case 'pointerDown': {
        return {
          ...state,
          focusOwner: 'editor',
          pointerActive: true,
          selectionMode: 'collapsed',
        };
      }
      case 'pointerUp': {
        return { ...state, pointerActive: false };
      }
      case 'resizeObserver': {
        // Must preserve editor selection & focus across layout resize mid-gesture
        return state;
      }
      case 'reactCommit': {
        return state;
      }
      case 'undo': {
        // Undo must never reopen a closed overlay
        return state;
      }
      default: {
        return state;
      }
    }
  };

  return {
    actions: [
      'focusEditor',
      'blurEditor',
      'openMenu',
      'openPopover',
      'dismissEscape',
      'dismissOutside',
      'compositionStart',
      'compositionEnd',
      'pointerDown',
      'resizeObserver',
      'reactCommit',
      'pointerUp',
      'undo',
    ],
    initialStates: [
      {
        focusOwner: 'editor',
        imeState: 'idle',
        overlayCount: 0,
        overlayKind: 'closed',
        pointerActive: false,
        selectionMode: 'collapsed',
      },
    ],
    invariants: [
      {
        check: (s) =>
          s.overlayCount > 1
            ? `Multiple simultaneous overlays (${s.overlayCount})`
            : null,
        name: 'FSM-NO-MULTI-OVERLAY',
      },
      {
        check: (s) =>
          s.imeState === 'composing' && s.focusOwner !== 'editor'
            ? `IME composition stayed open with focusOwner=${s.focusOwner}`
            : null,
        name: 'FSM-NO-STUCK-COMPOSITION',
      },
      {
        check: (s, prev, action) =>
          action === 'dismissEscape' &&
          prev &&
          prev.overlayCount > 0 &&
          (s.overlayCount > 0 || s.focusOwner !== 'editor')
            ? `Escape dismiss failed to close overlay and restore editor focus (overlayCount=${s.overlayCount}, focusOwner=${s.focusOwner})`
            : null,
        name: 'FSM-ESCAPE-RESTORES-FOCUS',
      },
      {
        check: (s, prev, action) =>
          action === 'resizeObserver' &&
          prev &&
          prev.pointerActive &&
          prev.selectionMode !== 'none' &&
          s.selectionMode === 'none'
            ? 'ResizeObserver mid-gesture wiped active pointer selection'
            : null,
        name: 'FSM-RESIZE-PRESERVES-SELECTION',
      },
      {
        check: (s, prev, action) =>
          action === 'undo' &&
          prev &&
          prev.overlayCount === 0 &&
          s.overlayCount > 0
            ? `Undo reopened closed overlay (${s.overlayKind})`
            : null,
        name: 'FSM-UNDO-NO-OVERLAY-REOPEN',
      },
    ],
    maxDepth: 7,
    maxStates: 4000,
    step: customStep ?? defaultStep,
  };
}
