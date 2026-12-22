import type { Commit } from '../../../core';
import {
  createHiddenBoundaryRegistry,
  type PlateViewStage,
} from '../../../react/plate-view-shared';
import { attachViewInteractions } from '../../roots/react/view-interactions';
import { createToroidalSlotView } from '../../virtualized/react/toroidal';
import { attachUnmountedBoundaryEvents } from './unmounted-boundary-events';
import {
  createOmittedChildNominator,
  createSelectionProjection,
} from './unmounted-boundary-projection';
import {
  createUnmountedBoundaryEnv,
  syncPinSet,
  type UnmountedBoundaryController,
  type UnmountedBoundaryControllerContext,
  type UnmountedBoundarySharedState,
} from './unmounted-boundary-types';

export type { UnmountedBoundaryController };

function attachUnmountedBoundaryController(
  ctx: UnmountedBoundaryControllerContext
): UnmountedBoundaryController {
  const {
    el,
    handle,
    hiddenBoundaryRegistry,
    pagedWidgetPinsRef,
    paginationBridgeRef,
  } = ctx;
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

  pagedWidgetPinsRef.current.clear();
  if (ctx.isPagedVirtualized) {
    el.removeAttribute('data-editor-virtualized');
    el.setAttribute('data-editor-paged-virtualized', 'true');
    const plan = paginationBridgeRef.current?.pagedViewportPlan;
    if (plan) {
      syncPinSet(handle, pagedWidgetPinsRef.current, plan.indexes, 'widget');
      paginationBridgeRef.current?.notifyMountedBlocksChanged();
    }
  } else {
    el.removeAttribute('data-editor-paged-virtualized');
  }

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
    cleanup: () => {
      env.ac.abort();
      delete editable.__edShouldGuardProjectedSelection;
      restoreClipboard();
      unsubBoundaryRegistry();
      projection.syncSelectionPins([]);
      projection.clearViewportBackedSelectionState();
    },
    clearViewportBackedSelectionState:
      projection.clearViewportBackedSelectionState,
    handleCommit: (commit: Commit) => {
      nominator.nominateRenderContractSelection();
      if (
        commit.selectionChanged &&
        commit.meta?.origin !== 'dom:boundary-nav' &&
        commit.meta?.origin !== 'dom:selection' &&
        hiddenBoundaryRegistry.entries.size > 0
      ) {
        const sel = env.readSel();
        if (sel) {
          projection.materialize(
            sel.anchor,
            sel.focus,
            env.findBoundary(sel.focus.path)
          );
        }
      }
      queueMicrotask(
        () =>
          !env.isDisposed() && projection.projectVisibleSelectionForUnmounted()
      );
    },
    nominateRenderContractSelection: nominator.nominateRenderContractSelection,
    projectVisibleSelectionForUnmounted:
      projection.projectVisibleSelectionForUnmounted,
    resetOmittedChildren: nominator.resetOmittedChildren,
    resolveMainOwnerBlockIndex: projection.resolveMainOwnerBlockIndex,
    shouldGuardProjectedSelection: projection.shouldGuardProjectedSelection,
    syncSelectionPins: projection.syncSelectionPins,
  };
}

function attachLazyUnmountedBoundaryController(
  ctx: UnmountedBoundaryControllerContext & {
    readonly effectiveVirtualize: boolean;
    readonly onCleanup: (fn: () => void) => void;
  }
) {
  let runtime: UnmountedBoundaryController | null = null;
  const shouldActivate = () =>
    ctx.effectiveVirtualize ||
    ctx.isPagedVirtualized ||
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

/** Track selection across hidden children and supply the toroidal viewport when virtualized. */
export function hiddenBoundaries(): PlateViewStage {
  return {
    view: {
      boundaryController: attachLazyUnmountedBoundaryController,
      createHiddenBoundaryRegistry,
      interactions: attachViewInteractions,
      toroidal: createToroidalSlotView,
    },
  };
}
