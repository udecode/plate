'use client';

import type { Editor } from 'platejs';
import type { BoardPlace } from 'platejs/board';
import { BoardPlugin } from 'platejs/board/react';

import { paint } from '@/registry/components/editor/board-styles';

import { FAIRY_BY_ID, NOTE_GRIP } from './board-fairies-context';
import {
  appendSummaryDraftToken,
  type BoardFairyArrowPreview,
  type BoardFairyBrief,
  type BoardFairyId,
  type BoardFairyPose,
  commitFairyArrow,
  ensureBoardClusterFrame,
  findBoardBlockKey,
  interpolateFairyFlight,
  moveBoardNoteTo,
  planFairyArrows,
  planFairyCluster,
  planFairySummary,
  readBoardNotes,
  resetSummaryBlockForDraft,
} from './board-fairies-engine';

export type FairyFlightRuntime = Readonly<{
  boardId?: string;
  brief?: BoardFairyBrief;
  editor: Editor;
  perches: Readonly<Record<BoardFairyId, BoardPlace>>;
  setArrowPreview: (preview: BoardFairyArrowPreview | null) => void;
  setIsSummaryStreaming: (streaming: boolean) => void;
  setShapeHighlight: (shapeId: string | null, accent: string | null) => void;
  spawnBurst: (point: BoardPlace, accent: string) => void;
  summaryBlockId: string;
  updatePose: (
    fairyId: BoardFairyId,
    updater: (current: BoardFairyPose) => BoardFairyPose
  ) => void;
}>;

const waitFrame = (ms: number, isCancelled: () => boolean): Promise<boolean> =>
  new Promise((resolve) => {
    const start = performance.now();
    const tick = (now: number) => {
      if (isCancelled()) {
        resolve(false);

        return;
      }
      if (now - start >= ms) {
        resolve(true);

        return;
      }
      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  });

const flyFairy = (
  updatePose: FairyFlightRuntime['updatePose'],
  {
    arcLift = 32,
    durationMs,
    fairyId,
    from,
    isCancelled,
    onStep,
    status,
    task = status,
    to,
    wingSpeed = 2.6,
  }: Readonly<{
    arcLift?: number;
    durationMs: number;
    fairyId: BoardFairyId;
    from: BoardPlace;
    isCancelled: () => boolean;
    onStep?: (point: BoardPlace, progress: number) => void;
    status: string;
    /** The status in a word: the status itself when it is one. */
    task?: string;
    to: BoardPlace;
    wingSpeed?: number;
  }>
): Promise<boolean> =>
  new Promise((resolve) => {
    const start = performance.now();
    let lastTrailTime = 0;

    const frame = (now: number) => {
      if (isCancelled()) {
        resolve(false);

        return;
      }

      const progress = Math.min(1, (now - start) / Math.max(16, durationMs));
      const { angle, point } = interpolateFairyFlight(
        from,
        to,
        progress,
        arcLift
      );
      const lookX = Math.cos(angle) * 2.2;
      const lookY = Math.sin(angle) * 1.6;
      const appendTrail = now - lastTrailTime >= 36 || progress >= 1;

      if (appendTrail) lastTrailTime = now;

      updatePose(fairyId, (current) => ({
        ...current,
        angle,
        lookX,
        lookY,
        phase: 'flying',
        status,
        task,
        trail: appendTrail
          ? [...current.trail.slice(-6), point]
          : current.trail,
        wingSpeed,
        x: point.x,
        y: point.y,
      }));

      onStep?.(point, progress);

      if (progress >= 1) {
        resolve(true);

        return;
      }

      requestAnimationFrame(frame);
    };

    requestAnimationFrame(frame);
  });

export async function runPipFairy(
  runtime: FairyFlightRuntime,
  startPoint: BoardPlace,
  isCancelled: () => boolean
): Promise<void> {
  const {
    boardId,
    editor,
    perches,
    setShapeHighlight,
    spawnBurst,
    updatePose,
  } = runtime;
  const boardKey = findBoardBlockKey(editor, boardId);

  if (!boardKey) return;

  const notes = readBoardNotes(editor, boardKey);
  const plan = planFairyCluster(notes, startPoint);
  const { accent } = FAIRY_BY_ID.pip;

  let cursor = startPoint;
  let startedHistoryBatch = false;

  for (let i = 0; i < plan.moves.length; i += 1) {
    if (isCancelled()) return;

    const move = plan.moves[i];
    const liveNote = readBoardNotes(editor, boardKey).find(
      (item) => item.id === move.noteId
    );

    if (!liveNote) continue;

    // Under the note's words, so a fairy's badge never covers them.
    const grabDrop = liveNote.height * NOTE_GRIP;
    const noteGrabPoint = {
      x: liveNote.place.x + liveNote.width * 0.5,
      y: liveNote.place.y + grabDrop,
    };
    const movedAlready =
      Math.hypot(liveNote.place.x - move.to.x, liveNote.place.y - move.to.y) <
      3;

    if (
      !(await flyFairy(updatePose, {
        durationMs: movedAlready ? 140 : 210,
        fairyId: 'pip',
        from: cursor,
        isCancelled,
        status: `sorting ${i + 1}/${plan.moves.length}`,
        task: 'sorting',
        to: noteGrabPoint,
      }))
    ) {
      return;
    }
    cursor = noteGrabPoint;

    if (!movedAlready) {
      setShapeHighlight(liveNote.id, accent);
      const originPlace = liveNote.place;
      const targetGrab = {
        x: move.to.x + liveNote.width * 0.5,
        y: move.to.y + grabDrop,
      };
      let lastCommitProgress = 0;

      if (
        !(await flyFairy(updatePose, {
          arcLift: 14,
          durationMs: 250,
          fairyId: 'pip',
          from: noteGrabPoint,
          isCancelled,
          onStep: (_pt, progress) => {
            if (progress - lastCommitProgress < 0.16 && progress < 1) {
              return;
            }
            lastCommitProgress = progress;
            const eased =
              progress < 0.5
                ? 4 * progress * progress * progress
                : 1 - (-2 * progress + 2) ** 3 / 2;
            const nextPlace = {
              x: originPlace.x + (move.to.x - originPlace.x) * eased,
              y: originPlace.y + (move.to.y - originPlace.y) * eased,
            };

            moveBoardNoteTo(
              editor,
              liveNote.id,
              nextPlace,
              startedHistoryBatch ? 'merge' : 'newBatch'
            );
            startedHistoryBatch = true;
          },
          status: move.column === 'ship' ? 'lane: Ship Now' : 'lane: Unblock',
          task: 'sorting',
          to: targetGrab,
          wingSpeed: 3.2,
        }))
      ) {
        setShapeHighlight(liveNote.id, null);

        return;
      }

      moveBoardNoteTo(
        editor,
        liveNote.id,
        move.to,
        startedHistoryBatch ? 'merge' : 'newBatch'
      );
      startedHistoryBatch = true;
      cursor = targetGrab;
      setShapeHighlight(liveNote.id, null);
    }
  }

  for (const frame of plan.frames) {
    if (isCancelled()) return;

    const corner = { x: frame.x + frame.width - 14, y: frame.y + 8 };

    if (
      !(await flyFairy(updatePose, {
        durationMs: 220,
        fairyId: 'pip',
        from: cursor,
        isCancelled,
        status: `framing ${frame.name}`,
        task: 'framing',
        to: corner,
      }))
    ) {
      return;
    }
    cursor = corner;
    ensureBoardClusterFrame(editor, boardKey, frame);
    spawnBurst(corner, accent);
  }

  if (
    !(await flyFairy(updatePose, {
      arcLift: 20,
      durationMs: 240,
      fairyId: 'pip',
      from: cursor,
      isCancelled,
      status: 'grouped',
      to: perches.pip,
      wingSpeed: 1.6,
    }))
  ) {
    return;
  }

  updatePose('pip', (current) => ({
    ...current,
    angle: 0,
    lookX: 0,
    lookY: 0.4,
    phase: 'done',
    status: 'grouped',
    task: 'grouped',
    trail: [],
    wingSpeed: 1,
    x: perches.pip.x,
    y: perches.pip.y,
  }));
}

export async function runMiloFairy(
  runtime: FairyFlightRuntime,
  startPoint: BoardPlace,
  isCancelled: () => boolean
): Promise<void> {
  const {
    boardId,
    brief,
    editor,
    perches,
    setArrowPreview,
    setShapeHighlight,
    spawnBurst,
    updatePose,
  } = runtime;
  const boardKey = findBoardBlockKey(editor, boardId);

  if (!boardKey) return;

  const { accent } = FAIRY_BY_ID.milo;
  let cursor = startPoint;
  let drawnCount = 0;

  const initialNotes = readBoardNotes(editor, boardKey);
  const initialMembers = editor.plugin(BoardPlugin).read.shapes(boardKey);
  const arrowPlans = planFairyArrows(
    initialNotes,
    initialMembers,
    startPoint,
    brief?.relations
  );

  for (let i = 0; i < arrowPlans.length; i += 1) {
    if (isCancelled()) {
      setArrowPreview(null);

      return;
    }

    const plan = arrowPlans[i];
    const liveNotes = readBoardNotes(editor, boardKey);
    const startNote = liveNotes.find((item) => item.id === plan.startNoteId);
    const endNote = liveNotes.find((item) => item.id === plan.endNoteId);

    if (!startNote || !endNote) continue;

    const startEdge = {
      x: startNote.place.x + startNote.width * plan.startAnchor[0],
      y: startNote.place.y + startNote.height * plan.startAnchor[1],
    };
    const endEdge = {
      x: endNote.place.x + endNote.width * plan.endAnchor[0],
      y: endNote.place.y + endNote.height * plan.endAnchor[1],
    };

    if (
      !(await flyFairy(updatePose, {
        durationMs: 230,
        fairyId: 'milo',
        from: cursor,
        isCancelled,
        status: `linking ${i + 1}/${arrowPlans.length}`,
        task: 'wiring',
        to: startEdge,
      }))
    ) {
      setArrowPreview(null);

      return;
    }

    cursor = startEdge;
    setShapeHighlight(startNote.id, accent);

    const strokeColor = paint(plan.strokeColor);

    if (
      !(await flyFairy(updatePose, {
        arcLift: 12,
        durationMs: 360,
        fairyId: 'milo',
        from: startEdge,
        isCancelled,
        onStep: (pt) => {
          setArrowPreview({
            color: strokeColor,
            from: startEdge,
            label: plan.label,
            to: pt,
          });
        },
        status: `arrow: "${plan.label}"`,
        task: 'wiring',
        to: endEdge,
        wingSpeed: 3.1,
      }))
    ) {
      setArrowPreview(null);
      setShapeHighlight(startNote.id, null);

      return;
    }

    setArrowPreview(null);
    setShapeHighlight(startNote.id, null);

    // Recompute anchors from latest note positions in case Pip moved them.
    const freshNotes = readBoardNotes(editor, boardKey);
    const freshStart = freshNotes.find((item) => item.id === plan.startNoteId);
    const freshEnd = freshNotes.find((item) => item.id === plan.endNoteId);
    const finalPlan =
      freshStart && freshEnd
        ? {
            ...plan,
            endAnchor:
              freshEnd.center.x >= freshStart.center.x
                ? ([0, 0.5] as const)
                : ([1, 0.5] as const),
            startAnchor:
              freshEnd.center.x >= freshStart.center.x
                ? ([1, 0.5] as const)
                : ([0, 0.5] as const),
          }
        : plan;

    if (commitFairyArrow(editor, boardKey, finalPlan)) {
      drawnCount += 1;
    }
    spawnBurst(endEdge, accent);
    cursor = endEdge;
  }

  if (
    !(await flyFairy(updatePose, {
      arcLift: 22,
      durationMs: 240,
      fairyId: 'milo',
      from: cursor,
      isCancelled,
      status: drawnCount > 0 ? `${drawnCount} arrows` : 'linked',
      to: perches.milo,
      wingSpeed: 1.6,
    }))
  ) {
    return;
  }

  updatePose('milo', (current) => ({
    ...current,
    angle: 0,
    lookX: 0,
    lookY: 0,
    phase: 'done',
    status: drawnCount > 0 ? `${drawnCount} arrows` : 'linked',
    task: drawnCount > 0 ? `${drawnCount} arrows` : 'linked',
    trail: [],
    wingSpeed: 1,
    x: perches.milo.x,
    y: perches.milo.y,
  }));
}

export async function runSeraFairy(
  runtime: FairyFlightRuntime,
  startPoint: BoardPlace,
  isCancelled: () => boolean
): Promise<void> {
  const {
    boardId,
    brief,
    editor,
    perches,
    setIsSummaryStreaming,
    setShapeHighlight,
    spawnBurst,
    summaryBlockId,
    updatePose,
  } = runtime;
  const boardKey = findBoardBlockKey(editor, boardId);

  if (!boardKey) return;

  const { accent } = FAIRY_BY_ID.sera;
  const notes = readBoardNotes(editor, boardKey);
  const summaryPlan = planFairySummary(notes, startPoint, brief?.summarize);
  let cursor = startPoint;

  for (let i = 0; i < summaryPlan.noteIds.length; i += 1) {
    if (isCancelled()) return;

    const liveNote = readBoardNotes(editor, boardKey).find(
      (item) => item.id === summaryPlan.noteIds[i]
    );

    if (!liveNote) continue;

    // Sera reads from a note's top edge: her badge sits over the gap
    // above it, clear of the words and of a fairy holding the note.
    const target = {
      x: liveNote.place.x + liveNote.width * 0.5,
      y: liveNote.place.y - 4,
    };

    if (
      !(await flyFairy(updatePose, {
        arcLift: 24,
        durationMs: 185,
        fairyId: 'sera',
        from: cursor,
        isCancelled,
        status: `reading ${i + 1}/${summaryPlan.noteIds.length}`,
        task: 'reading',
        to: target,
        wingSpeed: 2.8,
      }))
    ) {
      return;
    }
    cursor = target;
    setShapeHighlight(liveNote.id, accent);
    if (!(await waitFrame(90, isCancelled))) {
      setShapeHighlight(liveNote.id, null);

      return;
    }
    setShapeHighlight(liveNote.id, null);
  }

  const freshNotes = readBoardNotes(editor, boardKey);
  const finalSummary = planFairySummary(
    freshNotes,
    startPoint,
    brief?.summarize
  );

  if (
    !(await flyFairy(updatePose, {
      arcLift: 24,
      durationMs: 260,
      fairyId: 'sera',
      from: cursor,
      isCancelled,
      status: 'drafting summary…',
      task: 'drafting',
      to: perches.sera,
      wingSpeed: 2.4,
    }))
  ) {
    return;
  }

  spawnBurst(perches.sera, accent);
  setIsSummaryStreaming(true);
  resetSummaryBlockForDraft(editor, summaryBlockId);

  for (let i = 0; i < finalSummary.tokens.length; i += 1) {
    if (isCancelled()) {
      setIsSummaryStreaming(false);

      return;
    }

    appendSummaryDraftToken(editor, finalSummary.tokens[i], {
      authorId: FAIRY_BY_ID.sera.authorId,
      blockId: summaryBlockId,
      changeId: finalSummary.changeId,
      mergeHistory: i > 0,
      noteCount: freshNotes.length,
    });

    updatePose('sera', (current) => ({
      ...current,
      lookX: -0.6,
      lookY: 1.8,
      phase: 'flying',
      status: 'drafting summary…',
      task: 'drafting',
      wingSpeed: 2.2,
      x: perches.sera.x - (i % 2 === 0 ? 4 : -4),
      y: perches.sera.y + (i % 2 === 0 ? 2 : -2),
    }));

    if (!(await waitFrame(58, isCancelled))) {
      setIsSummaryStreaming(false);

      return;
    }
  }

  setIsSummaryStreaming(false);
  spawnBurst(perches.sera, accent);

  updatePose('sera', (current) => ({
    ...current,
    angle: 0,
    lookX: -0.4,
    lookY: 1.4,
    phase: 'done',
    status: 'drafted',
    task: 'drafted',
    trail: [],
    wingSpeed: 1,
    x: perches.sera.x,
    y: perches.sera.y,
  }));
}
