import type { Commit } from '../../../core';
import { attachUnmountedBoundaryEvents } from './unmounted-boundary-events';
import {
  createOmittedChildNominator,
  createSelectionProjection,
} from './unmounted-boundary-projection';
import {
  createUnmountedBoundaryEnv,
  type UnmountedBoundaryControllerContext,
  type UnmountedBoundarySharedState,
} from './unmounted-boundary-types';

type UnmountedBoundaryController = ReturnType<
  typeof attachUnmountedBoundaryController
>;

function attachUnmountedBoundaryController(
  ctx: UnmountedBoundaryControllerContext
) {
  const { el, hiddenBoundaryRegistry } = ctx;
  const env = createUnmountedBoundaryEnv(ctx);
  const state: UnmountedBoundarySharedState = {
    activeNonShift: false,
    activeTouch: false,
    drag: null,
    forceViewport: false,
    pendingMat: null,
    preferPinned: false,
    projectedSel: null,
    recentTouchEndUntil: 0,
    shiftPreferredX: null,
  };

  const nominator = createOmittedChildNominator(env);
  const projection = createSelectionProjection(env, state);

  const unsubBoundaryRegistry = hiddenBoundaryRegistry.subscribe(
    () =>
      !env.isDisposed() &&
      queueMicrotask(() => !env.isDisposed() && projection.flushMaterialize())
  );

  const restoreClipboard = attachUnmountedBoundaryEvents(
    env,
    state,
    projection
  );

  const editable = el as HTMLDivElement & {
    __edShouldGuardProjectedSelection?: typeof projection.shouldGuardProjectedSelection;
  };
  editable.__edShouldGuardProjectedSelection =
    projection.shouldGuardProjectedSelection;

  if (hiddenBoundaryRegistry.entries.size || env.isVirtualized()) {
    projection.projectVisibleSelectionForUnmounted();
  }

  return {
    clearViewportBackedSelectionState:
      projection.clearViewportBackedSelectionState,
    nominateRenderContractSelection: nominator.nominateRenderContractSelection,
    projectVisibleSelectionForUnmounted:
      projection.projectVisibleSelectionForUnmounted,
    resetOmittedChildren: nominator.resetOmittedChildren,
    resolveMainOwnerBlockIndex: projection.resolveMainOwnerBlockIndex,
    shouldGuardProjectedSelection: projection.shouldGuardProjectedSelection,
    syncSelectionPins: projection.syncSelectionPins,
    cleanup: () => {
      env.ac.abort();
      delete editable.__edShouldGuardProjectedSelection;
      restoreClipboard();
      unsubBoundaryRegistry();
      projection.syncSelectionPins([]);
      projection.clearViewportBackedSelectionState();
    },
    handleCommit: (commit: Commit) => {
      nominator.nominateRenderContractSelection();
      const sel =
        commit.selectionChanged &&
        commit.meta?.origin !== 'dom:boundary-nav' &&
        commit.meta?.origin !== 'dom:selection' &&
        hiddenBoundaryRegistry.entries.size > 0
          ? env.readSel()
          : null;
      if (sel) {
        projection.materialize(
          sel.anchor,
          sel.focus,
          env.findBoundary(sel.focus.path)
        );
      }
      queueMicrotask(
        () =>
          !env.isDisposed() && projection.projectVisibleSelectionForUnmounted()
      );
    },
  };
}

/** Lazily attaches the unmounted-boundary controller without pulling virtualization code. */
export function attachLazyUnmountedBoundaryController(
  ctx: UnmountedBoundaryControllerContext & {
    readonly effectiveVirtualize: boolean;
    readonly onCleanup: (fn: () => void) => void;
  }
) {
  let runtime: UnmountedBoundaryController | null = null;
  const shouldActivate = () =>
    ctx.effectiveVirtualize ||
    Boolean(ctx.propsRef.current.virtualize) ||
    ctx.el.getAttribute('data-editor-virtualized') === 'true' ||
    ctx.propsRef.current.viewport !== undefined ||
    ctx.hiddenBoundaryRegistry.entries.size > 0 ||
    Boolean(ctx.propsRef.current.components);
  const ensure = () => {
    if (!runtime && !ctx.getContractDisposed()) {
      runtime = attachUnmountedBoundaryController(ctx);
    }
  };
  if (shouldActivate()) ensure();
  ctx.onCleanup(
    ctx.hiddenBoundaryRegistry.subscribe(() => {
      if (!runtime && ctx.hiddenBoundaryRegistry.entries.size > 0) ensure();
    })
  );
  return {
    cleanup: () => {
      runtime?.cleanup();
      runtime = null;
    },
    getCtrl: () => runtime,
    handleCommit: (commit: Commit) => {
      if (runtime) runtime.handleCommit(commit);
      else if (shouldActivate()) ensure();
    },
    resetOmittedChildren: () => runtime?.resetOmittedChildren(),
  };
}
