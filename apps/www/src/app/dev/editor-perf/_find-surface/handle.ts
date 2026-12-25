import { type Editor, childrenGet } from 'platejs';

import {
  type FindAction,
  type FindArm,
  type FindBurst,
  type FindReadBack,
  type FindRendering,
  type FindSample,
  findStep,
} from '../find-workload';
import {
  checkPaintedHighlights,
  getBlockTextKeys,
  getEditedBlock,
  judgeRefreshedKeys,
  prepareTrustedStep,
  readFindSurfaceState,
  runFindStep,
} from './editor-ops';
import {
  type BurstState,
  type DecorationManagerLike,
  PRESENTATION_LIMIT_MS,
  type Snapshot,
  busyWait,
  counters,
  delay,
  installRefreshProbe,
  nextPresentation,
  probe,
} from './probe';

export type FindSurfaceHandle = Readonly<{
  arm: (options: FindArm) => void;
  between: () => Promise<void>;
  burst: (burst: FindBurst) => Promise<FindSample>;
  finish: (burst: FindBurst) => Promise<FindSample>;
  mountKey: number;
  prepare: (action: FindAction, index: number) => Promise<void>;
  readBack: () => FindReadBack;
}>;

export function createFindSurfaceHandle({
  burstRef,
  containerRef,
  editor,
  firstFrameRef,
  managerRef,
  mountKey,
  plantRef,
  rendering,
}: {
  burstRef: { current: BurstState | null };
  containerRef: { readonly current: HTMLDivElement | null };
  editor: Editor;
  firstFrameRef: { current: (() => void) | null };
  managerRef: { current: DecorationManagerLike | null };
  mountKey: number;
  plantRef: { current: number };
  rendering: FindRendering;
}): FindSurfaceHandle {
  const editable = () =>
    containerRef.current?.querySelector<HTMLElement>(
      '[contenteditable="true"]'
    ) ??
    (() => {
      throw new Error('Find surface has no editable');
    })();

  const manager = () => {
    managerRef.current ??= installRefreshProbe(editable());

    return managerRef.current;
  };

  const snapshot = (): Snapshot => ({
    inputEvents: counters.inputEvents,
    leafCommits: counters.leafCommits,
    probe: { ...probe },
    sourceReads: manager().getMetrics().sourceReadCount,
    storeWrites: counters.storeWrites,
    untrustedInputs: counters.untrustedInputs,
  });

  const checkFirstFrame = (state: BurstState) => () => {
    state.firstFrameChecks += 1;
    state.firstFrameMismatch ??= checkPaintedHighlights(
      editor,
      editable(),
      rendering
    ).mismatch;
  };

  probe.replacement = (mode) => {
    const edited = getBlockTextKeys(editor, 0);

    if (mode === 'oracle') return edited;

    const blocks = childrenGet(editor).length;

    return edited.flatMap((_key, index) =>
      getBlockTextKeys(editor, blocks - 1 - index)
    );
  };

  const begin = (options: FindArm) => {
    probe.mode = options.refresh;
    probe.refreshedKeys = options.inspect ? new Set() : null;
    plantRef.current = options.plantMs;
    counters.keydownAt = 0;

    const state: BurstState = {
      before: snapshot(),
      changedSteps: 0,
      children: childrenGet(editor),
      edited: options.inspect ? getEditedBlock(editor) : null,
      firstFrameChecks: 0,
      firstFrameMismatch: null,
      presentationMs: null,
    };

    firstFrameRef.current = options.inspect ? checkFirstFrame(state) : null;
    burstRef.current = state;

    return state;
  };

  const end = async (burst: FindBurst, state: BurstState) => {
    await delay(burst.drainMs);
    probe.mode = 'pass';
    plantRef.current = 0;
    firstFrameRef.current = null;
    burstRef.current = null;

    const keys = judgeRefreshedKeys(editor, state);

    probe.refreshedKeys = null;

    const { before } = state;
    const after = snapshot();
    const inputEvents = after.inputEvents - before.inputEvents;
    const refreshReads = after.probe.refreshReads - before.probe.refreshReads;
    const sourceReads = after.sourceReads - before.sourceReads;

    if (after.probe.detached) {
      throw new Error('Find refresh probe was detached by a source reload');
    }

    return {
      changedSteps: state.changedSteps,
      droppedRefreshes: after.probe.droppedCalls - before.probe.droppedCalls,
      firstFrameMismatch:
        burst.inspect && state.firstFrameChecks < burst.steps
          ? (state.firstFrameMismatch ?? 'no frame')
          : state.firstFrameMismatch,
      firstIndex: burst.firstIndex,
      inputEvents,
      leafRenders: after.leafCommits - before.leafCommits,
      presentationMs: state.presentationMs,
      refreshAllCalls:
        after.probe.refreshAllCalls - before.probe.refreshAllCalls,
      refreshCalls: after.probe.refreshCalls - before.probe.refreshCalls,
      refreshKeys: after.probe.refreshKeys - before.probe.refreshKeys,
      ...keys,
      refreshReads,
      runtimeReads: sourceReads - refreshReads,
      steps: burst.steps,
      storeWrites: after.storeWrites - before.storeWrites,
      trustedInput:
        inputEvents > 0 && after.untrustedInputs === before.untrustedInputs,
    };
  };

  return {
    mountKey,
    arm: (options) => {
      begin(options);
    },
    between: async () => {
      const state =
        burstRef.current ??
        (() => {
          throw new Error('Trusted step ran before arm');
        })();
      const startedAt = counters.keydownAt;

      if (startedAt === 0) {
        throw new Error('Trusted step dispatched no keydown');
      }
      if (
        counters.keydownKey.length === 1 &&
        counters.insertTextAt < startedAt
      ) {
        throw new Error(
          `Trusted step typed ${counters.keydownKey} with no trusted insertText beforeinput`
        );
      }

      const children = childrenGet(editor);

      if (children !== state.children) state.changedSteps += 1;
      state.children = children;

      const presentedAt = await nextPresentation(PRESENTATION_LIMIT_MS);

      state.presentationMs ??=
        presentedAt === null ? null : presentedAt - startedAt;
      counters.keydownAt = 0;
    },
    burst: async (burst) => {
      const state = begin(burst);

      for (let offset = 0; offset < burst.steps; offset++) {
        const startedAt = performance.now();

        if (offset === 0 && burst.plantMs > 0) busyWait(burst.plantMs);
        state.changedSteps += runFindStep(
          editor,
          findStep(burst.action, burst.firstIndex + offset)
        );

        const presentedAt = await nextPresentation(
          PRESENTATION_LIMIT_MS,
          firstFrameRef.current ?? undefined
        );

        state.presentationMs ??=
          presentedAt === null ? null : presentedAt - startedAt;
      }

      return end(burst, state);
    },
    finish: async (burst) =>
      end(
        burst,
        burstRef.current ??
          (() => {
            throw new Error('Trusted burst finished before arm');
          })()
      ),
    prepare: (action, index) =>
      prepareTrustedStep(editor, editable, action, index),
    readBack: () => {
      manager();

      return readFindSurfaceState(editor, editable(), rendering);
    },
  };
}
