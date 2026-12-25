'use client';

import { nodesSet } from 'platejs';
import { readCoreWork } from 'platejs/core';

import {
  createProbeContext,
  type PreparedBoardScale,
} from './board-probe-context';
import { createDragProbe } from './board-probe-drag';
import {
  measureFrameInterval,
  nextFrame,
  type ProbeEditor,
} from './board-probe-geometry';
import { createK2Probe } from './board-probe-k2';
import { createK2Inspector } from './board-probe-k2-setup';
import { createMotionProbe } from './board-probe-motion';
import { createTypingProbe } from './board-probe-typing';
import { createViewportProbe } from './board-probe-viewport';
import { type StoredNode, VIEWPORT } from './stub-board';

export {
  type PreparedBoardScale,
  prepareBoardScale,
} from './board-probe-context';

export const installBoardProbe = (
  editor: ProbeEditor,
  prepared: PreparedBoardScale
) => {
  const ctx = createProbeContext(editor, prepared);
  const { boardStats, isMounted, plantWork, query, renderer, typedRoot } = ctx;

  const boardIndex = prepared.fixture.value.children.findIndex(
    (block) => (block as StoredNode).childRoots?.shapes === typedRoot
  );

  renderer.setCameraWrite(() => {
    editor.update((tx) =>
      nodesSet(
        tx,
        { height: VIEWPORT.height + (plantWork.cameraWrites % 2) },
        { at: [boardIndex] }
      )
    );
  });

  const typing = createTypingProbe(ctx);
  const k2Inspector = createK2Inspector(ctx);
  const k2 = createK2Probe(ctx, k2Inspector);
  const viewport = createViewportProbe(ctx);
  const motion = createMotionProbe(ctx, viewport);
  const drag = createDragProbe(ctx);

  const probe = {
    claimed: prepared.claimed,
    coreWork: () => {
      const { selectorVisits, subscriberVisits } = readCoreWork();

      return { selectorVisits, subscriberVisits };
    },
    dragCount: drag.dragCount,
    finishDrag: drag.finishDrag,
    finishTyping: typing.finishTyping,
    frameGrabPoint: drag.frameGrabPoint,
    frameInterval: measureFrameInterval,
    gesture: motion.gesture,
    holdUntilViewsSettle: async () => {
      while (!renderer.viewsSettled()) await nextFrame();
    },
    isMounted,
    k2Arm: k2.k2Arm,
    k2Count: k2Inspector.k2Count,
    k2HandlePressPoint: k2Inspector.k2HandlePressPoint,
    k2Setup: k2Inspector.k2Setup,
    k2Shape: k2Inspector.k2Shape,
    k2State: k2Inspector.k2State,
    k2Take: k2.k2Take,
    k2Wait: k2.k2Wait,
    misplaced: viewport.misplaced,
    moveIntoView: motion.moveIntoView,
    panBy: viewport.panBy,
    peerEdit: motion.peerEdit,
    pendingCount: typing.pendingCount,
    placeCaret: typing.placeCaret,
    placeSnapTargets: drag.placeSnapTargets,
    plantWork,
    query,
    readback: viewport.readback,
    ready: null as null | {
      mountedNow: number;
      mountMs: number;
      mounts: number;
    },
    reindexMidPan: motion.reindexMidPan,
    scrollToBoard: viewport.scrollToBoard,
    seededCrossings: viewport.seededCrossings,
    selectionState: typing.selectionState,
    shapeText: (shapeId: string) =>
      document.querySelector(`[data-shape-id="${shapeId}"]`)?.textContent ??
      null,
    shapesInView: () => viewport.shapesInView().length,
    startDrag: drag.startDrag,
    startTyping: typing.startTyping,
    stats: boardStats,
    typedText: ctx.typedText,
    waitKey: typing.waitKey,
  };

  Object.assign(window, { __BOARD_SCALE__: probe });

  return probe;
};

export type BoardProbe = ReturnType<typeof installBoardProbe>;
