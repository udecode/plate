'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  MousePointer2Icon,
  ScanIcon,
  StickyNoteIcon,
  XIcon,
} from 'lucide-react';
import { NodeApi, type NodeKey } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import type { BoardPlace } from 'platejs/board';
import {
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardGeoPlugin,
  type BoardMessages,
  BoardNotePlugin,
  BoardPlugin,
  BoardStrokePlugin,
  BoardSurface,
  BoardTextPlugin,
  useBoardActions,
  useBoardView,
} from 'platejs/board/react';
import {
  type EditorElementProps,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  appendSummaryDraftToken,
  BOARD_FAIRIES,
  type BoardFairyArrowPreview,
  type BoardFairyBrief,
  type BoardFairyId,
  type BoardFairyPose,
  type BoardFairyProfile,
  commitFairyArrow,
  decideFairySummary,
  ensureBoardClusterFrame,
  FAIRY_SUMMARY_BLOCK_ID,
  FAIRY_SUMMARY_CHANGE_ID,
  FAIRY_SUMMARY_PLACEHOLDER,
  findBoardBlockKey,
  interpolateFairyFlight,
  moveBoardNoteTo,
  planFairyArrows,
  planFairyCluster,
  planFairySummary,
  readBoardNotes,
  resetSummaryBlockForDraft,
} from '@/previews/board-fairies/board-fairies-engine';
import {
  BoardArrowElement,
  BoardFrameElement,
  BoardGeoElement,
  BoardNoteElement,
  BoardStrokeElement,
  BoardTextElement,
} from '@/registry/components/editor/board';
import { BOARD_COLORS, paint } from '@/registry/components/editor/board-styles';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';

type BoardFairyBurst = Readonly<{
  accent: string;
  id: number;
  x: number;
  y: number;
}>;

type BoardFairyDragState = Readonly<{
  accent: string;
  boardPoint: BoardPlace | null;
  clientX: number;
  clientY: number;
  fairyId: BoardFairyId;
  moved: boolean;
  startX: number;
  startY: number;
  tilt: number;
}>;

type BoardFairiesContextValue = Readonly<{
  arrowPreview: BoardFairyArrowPreview | null;
  bursts: readonly BoardFairyBurst[];
  dragState: BoardFairyDragState | null;
  dropAllFairies: () => void;
  dropFairy: (fairyId: BoardFairyId, dropPoint?: BoardPlace | null) => void;
  highlights: Readonly<Partial<Record<string, string>>>;
  isSummaryStreaming: boolean;
  poses: Readonly<Record<BoardFairyId, BoardFairyPose>>;
  recallFairies: () => void;
  registerSurface: (
    surface: HTMLElement | null,
    getCamera: () => Readonly<{ x: number; y: number; zoom: number }>
  ) => void;
  setDragState: React.Dispatch<
    React.SetStateAction<BoardFairyDragState | null>
  >;
  statusLane: boolean;
  summaryBlockId: string;
  surfaceClientToBoard: (clientX: number, clientY: number) => BoardPlace | null;
}>;

const BoardFairiesContext =
  React.createContext<BoardFairiesContextValue | null>(null);

const FAIRY_BY_ID: Readonly<Record<BoardFairyId, BoardFairyProfile>> = {
  milo: BOARD_FAIRIES[1],
  pip: BOARD_FAIRIES[0],
  sera: BOARD_FAIRIES[2],
};

const createInitialPose = (profile: BoardFairyProfile): BoardFairyPose => ({
  accent: profile.accent,
  activeShapeId: null,
  angle: 0,
  id: profile.id,
  lookX: 0,
  lookY: 0,
  phase: 'idle',
  status: profile.role,
  task: profile.role,
  trail: [],
  wingSpeed: 1,
  x: 240,
  y: 320,
});

const createInitialPoses = (): Readonly<
  Record<BoardFairyId, BoardFairyPose>
> => ({
  milo: createInitialPose(FAIRY_BY_ID.milo),
  pip: createInitialPose(FAIRY_BY_ID.pip),
  sera: createInitialPose(FAIRY_BY_ID.sera),
});

const DEFAULT_LAUNCH_POINTS: Readonly<Record<BoardFairyId, BoardPlace>> = {
  milo: { x: 245, y: 318 },
  pip: { x: 132, y: 318 },
  sera: { x: 356, y: 318 },
};

/** One status row under the two lanes, clear of the frames and their titles. */
const RESTING_PERCHES: Readonly<Record<BoardFairyId, BoardPlace>> = {
  milo: { x: 245, y: 342 },
  pip: { x: 96, y: 342 },
  sera: { x: 394, y: 342 },
};

/**
 * The status lane: the same row, with each fairy's seat at the head of its
 * third and its badge after the seat. The lane ends where the last badge must.
 */
const LANE_SEATS: Readonly<Record<BoardFairyId, BoardPlace>> = {
  milo: { x: 187, y: 348 },
  pip: { x: 34, y: 348 },
  sera: { x: 350, y: 348 },
};
const LANE_END = 490;
/** A fairy's sprite, and the gap its badge and its neighbour keep from it. */
const SPRITE_SIZE = 36;
const BADGE_GAP = 2;
const SEAT_GAP = 6;

/**
 * A fairy is on the board, so it shrinks with it: its badge keeps its size
 * against the lanes down to this much of its own.
 */
const MIN_SPRITE_SCALE = 0.6;
/** How far down a note a fairy holds it or reads it: below its words. */
const NOTE_GRIP = 0.74;

const BOARD_SURFACE_CLASS = cn(
  '@container relative rounded-xl border bg-muted/30 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
  BOARD_COLORS
);

const FAIRY_BOARD_MESSAGES: BoardMessages = {
  aim: () => 'Aiming arrow',
  connecting: () => 'Connecting shapes',
  free: ({ x, y }) => `Point ${x}, ${y}`,
  instructions: 'Board with interactive sticky notes and agent fairies.',
  label: 'Board Fairies Canvas',
  pick: () => 'Picking shape',
  picking: () => 'Picking shapes',
  removed: (count) =>
    count === 1 ? 'Shape deleted' : `${count} shapes deleted`,
  resize: ({ height, width }) => `${width} by ${height}`,
  resizing: () => 'Resizing shape',
  shape: (shape) => shape.text || shape.kind,
  shapes: (count) => `${count} shapes selected`,
  starting: () => 'Starting arrow',
  tool: (tool) => `${tool} tool`,
  toolLock: (locked) => (locked ? 'Tool lock on' : 'Tool lock off'),
  zoom: (percent) => `Zoom ${percent}%`,
};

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

/** Coordinate fairy flights, board edits, and live summary streaming for a Plate editor. */
export function BoardFairiesProvider({
  boardId,
  brief,
  children,
  statusLane = false,
  summaryBlockId = FAIRY_SUMMARY_BLOCK_ID,
}: {
  boardId?: string;
  /** The host's answers for Milo's relations and Sera's summary. */
  brief?: BoardFairyBrief;
  children: React.ReactNode;
  /**
   * Keeps each fairy's badge in one row under the lanes and lets the fairy
   * fly bare, so a badge never crosses a note. For a board too small to read
   * a note through a badge.
   */
  statusLane?: boolean;
  summaryBlockId?: string;
}) {
  const editor = useEditor();
  const perches = statusLane ? LANE_SEATS : RESTING_PERCHES;
  const [poses, setPoses] = React.useState(createInitialPoses);
  const [arrowPreview, setArrowPreview] =
    React.useState<BoardFairyArrowPreview | null>(null);
  const [bursts, setBursts] = React.useState<readonly BoardFairyBurst[]>([]);
  const [highlights, setHighlights] = React.useState<
    Readonly<Partial<Record<string, string>>>
  >({});
  const [dragState, setDragState] = React.useState<BoardFairyDragState | null>(
    null
  );
  const [isSummaryStreaming, setIsSummaryStreaming] = React.useState(false);

  const surfaceRef = React.useRef<HTMLElement | null>(null);
  const cameraGetterRef = React.useRef<
    () => Readonly<{ x: number; y: number; zoom: number }>
  >(() => ({ x: 0, y: 0, zoom: 1 }));
  const runTokenRef = React.useRef<Record<BoardFairyId, number>>({
    milo: 0,
    pip: 0,
    sera: 0,
  });
  const burstCounterRef = React.useRef(0);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    const tokens = runTokenRef.current;

    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      tokens.pip += 1;
      tokens.milo += 1;
      tokens.sera += 1;
    };
  }, []);

  const registerSurface = React.useCallback(
    (
      surface: HTMLElement | null,
      getCamera: () => Readonly<{ x: number; y: number; zoom: number }>
    ) => {
      surfaceRef.current = surface;
      cameraGetterRef.current = getCamera;
    },
    []
  );

  const surfaceClientToBoard = React.useCallback(
    (clientX: number, clientY: number): BoardPlace | null => {
      const surface = surfaceRef.current;

      if (!surface) return null;

      const rect = surface.getBoundingClientRect();

      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }

      const camera = cameraGetterRef.current();

      return {
        x:
          camera.x + (clientX - (rect.left + surface.clientLeft)) / camera.zoom,
        y: camera.y + (clientY - (rect.top + surface.clientTop)) / camera.zoom,
      };
    },
    []
  );

  const spawnBurst = React.useCallback((point: BoardPlace, accent: string) => {
    burstCounterRef.current += 1;
    const id = burstCounterRef.current;

    setBursts((prev) => [
      ...prev.slice(-6),
      { accent, id, x: point.x, y: point.y },
    ]);
    window.setTimeout(() => {
      if (!mountedRef.current) return;
      setBursts((prev) => prev.filter((item) => item.id !== id));
    }, 520);
  }, []);

  const updatePose = React.useCallback(
    (
      fairyId: BoardFairyId,
      updater: (current: BoardFairyPose) => BoardFairyPose
    ) => {
      if (!mountedRef.current) return;
      setPoses((prev) => ({
        ...prev,
        [fairyId]: updater(prev[fairyId]),
      }));
    },
    []
  );

  const setShapeHighlight = React.useCallback(
    (shapeId: string | null, accent: string | null) => {
      if (!mountedRef.current || !shapeId) return;
      setHighlights((prev) => {
        if (!accent) {
          if (!(shapeId in prev)) return prev;
          const next = { ...prev };

          delete next[shapeId];

          return next;
        }

        return { ...prev, [shapeId]: accent };
      });
    },
    []
  );

  const flyFairy = React.useCallback(
    async ({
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
    }>): Promise<boolean> =>
      new Promise((resolve) => {
        const start = performance.now();
        let lastTrailTime = 0;

        const frame = (now: number) => {
          if (isCancelled()) {
            resolve(false);

            return;
          }

          const progress = Math.min(
            1,
            (now - start) / Math.max(16, durationMs)
          );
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
      }),
    [updatePose]
  );

  const runPip = React.useCallback(
    async (startPoint: BoardPlace, token: number) => {
      const isCancelled = () =>
        !mountedRef.current || runTokenRef.current.pip !== token;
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
          Math.hypot(
            liveNote.place.x - move.to.x,
            liveNote.place.y - move.to.y
          ) < 3;

        if (
          !(await flyFairy({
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
            !(await flyFairy({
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
              status:
                move.column === 'ship' ? 'lane: Ship Now' : 'lane: Unblock',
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
          !(await flyFairy({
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
        !(await flyFairy({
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
    },
    [
      boardId,
      editor,
      flyFairy,
      perches,
      setShapeHighlight,
      spawnBurst,
      updatePose,
    ]
  );

  const runMilo = React.useCallback(
    async (startPoint: BoardPlace, token: number) => {
      const isCancelled = () =>
        !mountedRef.current || runTokenRef.current.milo !== token;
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
        const startNote = liveNotes.find(
          (item) => item.id === plan.startNoteId
        );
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
          !(await flyFairy({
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
          !(await flyFairy({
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
        const freshStart = freshNotes.find(
          (item) => item.id === plan.startNoteId
        );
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
        !(await flyFairy({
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
    },
    [
      boardId,
      brief,
      editor,
      flyFairy,
      perches,
      setShapeHighlight,
      spawnBurst,
      updatePose,
    ]
  );

  const runSera = React.useCallback(
    async (startPoint: BoardPlace, token: number) => {
      const isCancelled = () =>
        !mountedRef.current || runTokenRef.current.sera !== token;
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
          !(await flyFairy({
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
        !(await flyFairy({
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
    },
    [
      boardId,
      brief,
      editor,
      flyFairy,
      perches,
      setShapeHighlight,
      spawnBurst,
      summaryBlockId,
      updatePose,
    ]
  );

  const dropFairy = React.useCallback(
    (fairyId: BoardFairyId, dropPoint?: BoardPlace | null) => {
      runTokenRef.current[fairyId] += 1;
      const token = runTokenRef.current[fairyId];
      const startPoint = dropPoint ?? DEFAULT_LAUNCH_POINTS[fairyId];
      const profile = FAIRY_BY_ID[fairyId];

      spawnBurst(startPoint, profile.accent);
      updatePose(fairyId, (current) => ({
        ...current,
        phase: 'flying',
        status: 'launching…',
        task: 'launching',
        trail: [startPoint],
        wingSpeed: 2.8,
        x: startPoint.x,
        y: startPoint.y,
      }));

      if (fairyId === 'pip') {
        void runPip(startPoint, token);
      } else if (fairyId === 'milo') {
        void runMilo(startPoint, token);
      } else {
        void runSera(startPoint, token);
      }
    },
    [runMilo, runPip, runSera, spawnBurst, updatePose]
  );

  const dropAllFairies = React.useCallback(() => {
    dropFairy('pip', { x: 140, y: 290 });
    window.setTimeout(() => {
      if (!mountedRef.current) return;
      dropFairy('milo', { x: 245, y: 290 });
    }, 380);
    window.setTimeout(() => {
      if (!mountedRef.current) return;
      dropFairy('sera', { x: 350, y: 290 });
    }, 640);
  }, [dropFairy]);

  const recallFairies = React.useCallback(() => {
    runTokenRef.current.pip += 1;
    runTokenRef.current.milo += 1;
    runTokenRef.current.sera += 1;
    setArrowPreview(null);
    setHighlights({});
    setIsSummaryStreaming(false);
    setPoses(createInitialPoses());
  }, []);

  const value = React.useMemo<BoardFairiesContextValue>(
    () => ({
      arrowPreview,
      bursts,
      dragState,
      dropAllFairies,
      dropFairy,
      highlights,
      isSummaryStreaming,
      poses,
      recallFairies,
      registerSurface,
      setDragState,
      statusLane,
      summaryBlockId,
      surfaceClientToBoard,
    }),
    [
      arrowPreview,
      bursts,
      dragState,
      dropAllFairies,
      dropFairy,
      highlights,
      isSummaryStreaming,
      poses,
      recallFairies,
      registerSurface,
      statusLane,
      summaryBlockId,
      surfaceClientToBoard,
    ]
  );

  return (
    <BoardFairiesContext.Provider value={value}>
      <style>{FAIRY_KEYFRAMES}</style>
      {children}
      {dragState?.moved && <DraggedFairyGhost dragState={dragState} />}
    </BoardFairiesContext.Provider>
  );
}

const FAIRY_KEYFRAMES = `
@keyframes board-fairy-wing-left {
  0%, 100% { transform: rotate(-16deg) scaleY(1); }
  50% { transform: rotate(22deg) scaleY(0.84); }
}
@keyframes board-fairy-wing-right {
  0%, 100% { transform: rotate(16deg) scaleY(1); }
  50% { transform: rotate(-22deg) scaleY(0.84); }
}
@keyframes board-fairy-hover {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-4px); }
}
@keyframes board-fairy-burst {
  0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.95; }
  100% { transform: translate(-50%, -50%) scale(1.9); opacity: 0; }
}
`;

function useBoardFairiesContext(): BoardFairiesContextValue {
  const value = React.useContext(BoardFairiesContext);

  if (!value) {
    throw new Error(
      'BoardFairies components must render inside <BoardFairiesProvider>.'
    );
  }

  return value;
}

/** Animated expressive SVG sprite representing one board agent fairy. */
export function FairySpriteIcon({
  accent,
  className,
  lookX = 0,
  lookY = 0,
  size = 34,
  wingSpeed = 1,
}: {
  accent: string;
  className?: string;
  lookX?: number;
  lookY?: number;
  size?: number;
  wingSpeed?: number;
}) {
  const flapDuration = `${Math.max(0.11, 0.42 / Math.max(0.6, wingSpeed)).toFixed(2)}s`;

  return (
    <svg
      aria-hidden
      className={cn('overflow-visible select-none', className)}
      height={size}
      viewBox="0 0 40 40"
      width={size}
    >
      <ellipse
        cx="11"
        cy="17"
        fill={accent}
        fillOpacity="0.34"
        rx="8.5"
        ry="5"
        stroke={accent}
        strokeOpacity="0.65"
        strokeWidth="1"
        style={{
          animation: `board-fairy-wing-left ${flapDuration} ease-in-out infinite`,
          transformOrigin: '17px 19px',
        }}
      />
      <ellipse
        cx="29"
        cy="17"
        fill={accent}
        fillOpacity="0.34"
        rx="8.5"
        ry="5"
        stroke={accent}
        strokeOpacity="0.65"
        strokeWidth="1"
        style={{
          animation: `board-fairy-wing-right ${flapDuration} ease-in-out infinite`,
          transformOrigin: '23px 19px',
        }}
      />
      <circle cx="20" cy="21" fill={accent} fillOpacity="0.18" r="13.5" />
      <circle
        cx="20"
        cy="21"
        fill={accent}
        r="9.2"
        stroke="#ffffff"
        strokeWidth="2"
      />
      <circle cx="17" cy="17.5" fill="#ffffff" fillOpacity="0.35" r="2.6" />
      <g transform={`translate(${lookX.toFixed(2)}, ${lookY.toFixed(2)})`}>
        <circle cx="17.2" cy="21.2" fill="#ffffff" r="1.8" />
        <circle cx="22.8" cy="21.2" fill="#ffffff" r="1.8" />
        <circle cx="17.5" cy="21.2" fill="#0f172a" r="0.95" />
        <circle cx="23.1" cy="21.2" fill="#0f172a" r="0.95" />
      </g>
      <path
        d="M20 7.5 L21.4 10.6 L24.5 12 L21.4 13.4 L20 16.5 L18.6 13.4 L15.5 12 L18.6 10.6 Z"
        fill="#ffffff"
        fillOpacity="0.92"
        stroke={accent}
        strokeWidth="0.9"
      />
    </svg>
  );
}

function DraggedFairyGhost({ dragState }: { dragState: BoardFairyDragState }) {
  const profile = FAIRY_BY_ID[dragState.fairyId];

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-1/2"
      data-slot="board-fairy-drag-ghost"
      style={{
        left: dragState.clientX,
        top: dragState.clientY,
      }}
    >
      <div
        className="flex flex-col items-center gap-1"
        style={{
          transform: `rotate(${dragState.tilt.toFixed(1)}deg) scale(1.14)`,
        }}
      >
        <div
          className="rounded-full p-1 shadow-lg"
          style={{
            backgroundColor: profile.accentSoft,
            boxShadow: `0 0 24px ${profile.accent}55`,
          }}
        >
          <FairySpriteIcon accent={profile.accent} size={40} wingSpeed={3.4} />
        </div>
        <span
          className="rounded-full border border-white/60 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white shadow-sm"
          style={{ backgroundColor: profile.accent }}
        >
          {dragState.boardPoint ? `Drop ${profile.name}` : profile.name}
        </span>
      </div>
    </div>
  );
}

function BoardFairiesMiniTools() {
  const tool = useBoardView((view) => view.tool);
  const { fit, setTool } = useBoardActions();

  return (
    <Toolbar
      aria-label="Board tools"
      className="absolute top-2.5 right-2.5 z-20 flex items-center gap-0.5 rounded-full border bg-background/95 px-1.5 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.08)] backdrop-blur-md dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.35),0_8px_20px_rgba(0,0,0,0.28)]"
    >
      <ToolbarButton
        aria-label="Select tool"
        className="size-7 rounded-full p-0"
        pressed={tool === 'select'}
        tooltip="Select (V)"
        onClick={() => setTool('select')}
      >
        <MousePointer2Icon className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton
        aria-label="Add sticky note"
        className="size-7 rounded-full p-0"
        pressed={tool === 'note'}
        tooltip="Sticky Note (N)"
        onClick={() => setTool('note')}
      >
        <StickyNoteIcon className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton
        aria-label="Fit board in view"
        className="size-7 rounded-full p-0"
        tooltip="Fit all (Shift+1)"
        onClick={fit}
      >
        <ScanIcon className="size-3.5" />
      </ToolbarButton>
    </Toolbar>
  );
}

function BoardFairiesDock() {
  const {
    dragState,
    dropAllFairies,
    dropFairy,
    poses,
    recallFairies,
    setDragState,
    surfaceClientToBoard,
  } = useBoardFairiesContext();

  const anyFlying = BOARD_FAIRIES.some(
    (fairy) => poses[fairy.id].phase === 'flying'
  );
  const allDone = BOARD_FAIRIES.every(
    (fairy) => poses[fairy.id].phase === 'done'
  );

  const handleFairyPointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
    profile: BoardFairyProfile
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;

    event.preventDefault();
    event.stopPropagation();

    const target = event.currentTarget;

    target.setPointerCapture(event.pointerId);

    const startX = event.clientX;
    const startY = event.clientY;

    setDragState({
      accent: profile.accent,
      boardPoint: surfaceClientToBoard(startX, startY),
      clientX: startX,
      clientY: startY,
      fairyId: profile.id,
      moved: false,
      startX,
      startY,
      tilt: 0,
    });
  };

  const handleFairyPointerMove = (
    event: React.PointerEvent<HTMLButtonElement>,
    profile: BoardFairyProfile
  ) => {
    if (!dragState || dragState.fairyId !== profile.id) return;

    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    const moved = dragState.moved || Math.hypot(dx, dy) > 6;
    const vx = event.clientX - dragState.clientX;

    setDragState({
      ...dragState,
      boardPoint: surfaceClientToBoard(event.clientX, event.clientY),
      clientX: event.clientX,
      clientY: event.clientY,
      moved,
      tilt: Math.max(-18, Math.min(18, vx * 1.3)),
    });
  };

  const handleFairyPointerUp = (
    event: React.PointerEvent<HTMLButtonElement>,
    profile: BoardFairyProfile
  ) => {
    if (!dragState || dragState.fairyId !== profile.id) return;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const finalBoardPoint = surfaceClientToBoard(event.clientX, event.clientY);
    const wasDrag = dragState.moved;

    setDragState(null);

    if (wasDrag) {
      if (finalBoardPoint) {
        dropFairy(profile.id, finalBoardPoint);
      }
    } else {
      dropFairy(profile.id, null);
    }
  };

  return (
    <div
      aria-label="Agent fairies dock"
      className="absolute inset-x-0 bottom-2.5 z-20 mx-auto flex w-max max-w-[calc(100%-1rem)] items-center gap-1 rounded-full border bg-background/95 px-1.5 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.08)] backdrop-blur-md sm:gap-1.5 sm:px-2 sm:py-1.5 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.35),0_8px_20px_rgba(0,0,0,0.28)]"
      data-slot="board-fairies-dock"
      role="group"
    >
      {BOARD_FAIRIES.map((profile) => {
        const pose = poses[profile.id];
        const isOnBoard = pose.phase === 'flying' || pose.phase === 'done';
        const isBeingDragged =
          dragState?.fairyId === profile.id && dragState.moved;

        return (
          <button
            key={profile.id}
            aria-label={`Drop ${profile.name} (${profile.role}) onto board`}
            className={cn(
              'group relative flex min-w-0 touch-none items-center gap-1 rounded-full border px-1.5 py-1 text-left transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] select-none active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:gap-1.5 sm:px-2.5',
              isBeingDragged
                ? 'scale-95 border-dashed opacity-40'
                : isOnBoard
                  ? 'border-border/80 bg-muted/60 hover:bg-muted'
                  : 'cursor-grab border-border bg-background shadow-xs active:cursor-grabbing [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-sm'
            )}
            data-fairy={profile.id}
            data-slot="board-fairy-token"
            data-state={pose.phase}
            title={`Drag or click ${profile.name}: ${profile.tagline}`}
            type="button"
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                dropFairy(profile.id, null);
              }
            }}
            onPointerCancel={() => setDragState(null)}
            onPointerDown={(event) => handleFairyPointerDown(event, profile)}
            onPointerMove={(event) => handleFairyPointerMove(event, profile)}
            onPointerUp={(event) => handleFairyPointerUp(event, profile)}
          >
            <span
              className="flex size-6 shrink-0 items-center justify-center rounded-full sm:size-7"
              style={{ backgroundColor: profile.accentSoft }}
            >
              <FairySpriteIcon
                accent={profile.accent}
                className="size-5 sm:size-6.5"
                size={26}
                wingSpeed={pose.phase === 'flying' ? 2.6 : 1}
              />
            </span>
            <span className="flex flex-col leading-none">
              <span className="text-xs font-semibold text-foreground">
                {profile.name}
              </span>
              <span className="mt-0.5 hidden text-xs font-normal text-muted-foreground sm:block">
                {pose.phase === 'flying'
                  ? 'flying'
                  : pose.phase === 'done'
                    ? 'done'
                    : profile.role}
              </span>
            </span>
          </button>
        );
      })}

      <div className="mx-0.5 h-5 w-px shrink-0 bg-border sm:h-6" />

      {anyFlying ? (
        <Button
          className="h-7 shrink-0 rounded-full px-2.5 text-xs font-medium sm:h-8 sm:px-3"
          data-slot="board-fairies-recall"
          size="xs"
          type="button"
          variant="outline"
          onClick={recallFairies}
        >
          Recall
        </Button>
      ) : (
        <Button
          className="h-7 shrink-0 gap-1 rounded-full px-2.5 text-xs font-medium sm:h-8 sm:gap-1.5 sm:px-3"
          data-slot="board-fairies-drop-all"
          size="xs"
          type="button"
          onClick={dropAllFairies}
        >
          <PlateAiIcon className="size-3.5" />
          {allDone ? 'Run again' : 'Drop all 3'}
        </Button>
      )}
    </div>
  );
}

function BoardFairiesCanvasOverlay({ boardKey }: { boardKey: NodeKey }) {
  const camera = useBoardView((view) => view.camera);
  const { fit } = useBoardActions();
  const {
    arrowPreview,
    bursts,
    dragState,
    dropFairy,
    highlights,
    poses,
    registerSurface,
    statusLane,
  } = useBoardFairiesContext();

  const overlayRef = React.useRef<HTMLDivElement | null>(null);
  const cameraRef = React.useRef(camera);

  React.useLayoutEffect(() => {
    cameraRef.current = camera;
  }, [camera]);

  React.useLayoutEffect(() => {
    const surface = overlayRef.current?.closest<HTMLElement>('[data-board]');

    registerSurface(surface ?? null, () => cameraRef.current);

    return () => {
      registerSurface(null, () => ({ x: 0, y: 0, zoom: 1 }));
    };
  }, [registerSurface]);

  // Frame the sticky cluster automatically on mount so X 2:3 and desktop fit cleanly.
  const fittedRef = React.useRef(false);

  React.useEffect(() => {
    if (fittedRef.current) return undefined;

    const frameId = requestAnimationFrame(() => {
      fittedRef.current = true;
      fit();
    });

    return () => cancelAnimationFrame(frameId);
  }, [fit]);

  const shapeBoxes = useEditorSelector(
    (current) => {
      const entries = current.plugin(BoardPlugin).read.shapes(boardKey);

      return entries.flatMap((entry) =>
        entry.kind === 'shape'
          ? [
              {
                height: entry.size.height,
                id: entry.id,
                width: entry.size.width,
                x: entry.place.x,
                y: entry.place.y,
              },
            ]
          : []
      );
    },
    {
      dependsOn: ['structure', 'properties'],
      equalityFn: (left, right) =>
        left.length === right.length &&
        left.every(
          (item, index) =>
            item.id === right[index]?.id &&
            item.x === right[index]?.x &&
            item.y === right[index]?.y &&
            item.width === right[index]?.width &&
            item.height === right[index]?.height
        ),
    }
  );

  const toScreen = (point: BoardPlace) => ({
    x: (point.x - camera.x) * camera.zoom,
    y: (point.y - camera.y) * camera.zoom,
  });

  const activeFairies = BOARD_FAIRIES.filter(
    (profile) => poses[profile.id].phase !== 'idle'
  );
  const spriteScale = Math.min(1, Math.max(MIN_SPRITE_SCALE, camera.zoom));

  return (
    <div
      ref={overlayRef}
      className="pointer-events-none absolute inset-0 z-15 overflow-hidden"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
      data-slot="board-fairies-overlay"
    >
      {/* Active sticky-note aura rings while Pip carries or Sera scans */}
      {shapeBoxes.map((box) => {
        const accent = highlights[box.id];

        if (!accent) return null;

        const topLeft = toScreen({ x: box.x, y: box.y });

        return (
          <div
            key={box.id}
            className="absolute rounded-md transition-opacity duration-150"
            data-slot="board-fairy-note-highlight"
            style={{
              border: `2px solid ${accent}`,
              boxShadow: `0 0 0 4px ${accent}26, 0 8px 20px ${accent}22`,
              height: box.height * camera.zoom + 8,
              left: topLeft.x - 4,
              top: topLeft.y - 4,
              width: box.width * camera.zoom + 8,
            }}
          />
        );
      })}

      {/* Drop target ring when dragging a fairy over the board */}
      {dragState?.moved && dragState.boardPoint && (
        <div
          className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed transition-transform"
          data-slot="board-fairy-drop-halo"
          style={{
            backgroundColor: `${dragState.accent}18`,
            borderColor: dragState.accent,
            height: 76,
            left: toScreen(dragState.boardPoint).x,
            top: toScreen(dragState.boardPoint).y,
            width: 76,
          }}
        />
      )}

      {/* Sparkle rings on drop / frame / arrow commits */}
      {bursts.map((burst) => {
        const pos = toScreen(burst);

        return (
          <div
            key={burst.id}
            className="absolute rounded-full border-2"
            data-slot="board-fairy-burst"
            style={{
              animation: 'board-fairy-burst 0.48s ease-out forwards',
              borderColor: burst.accent,
              height: 44,
              left: pos.x,
              top: pos.y,
              width: 44,
            }}
          />
        );
      })}

      {/* Milo's live in-flight arrow preview */}
      {arrowPreview &&
        (() => {
          const from = toScreen(arrowPreview.from);
          const to = toScreen(arrowPreview.to);
          const midX = (from.x + to.x) / 2;
          const midY = (from.y + to.y) / 2;

          return (
            <svg
              aria-hidden
              className="absolute inset-0 size-full overflow-visible"
              data-slot="board-fairy-arrow-preview"
            >
              <line
                stroke={arrowPreview.color}
                strokeDasharray="6 4"
                strokeLinecap="round"
                strokeWidth={2.5}
                x1={from.x}
                x2={to.x}
                y1={from.y}
                y2={to.y}
              />
              <circle
                cx={from.x}
                cy={from.y}
                fill={arrowPreview.color}
                r={3.5}
              />
              <circle cx={to.x} cy={to.y} fill={arrowPreview.color} r={4} />
              {/* On the status lane the arrow's own label says it, once drawn. */}
              {!statusLane && (
                <g transform={`translate(${midX}, ${midY - 12})`}>
                  <rect
                    fill="var(--background)"
                    fillOpacity="0.92"
                    height="18"
                    rx="9"
                    stroke={arrowPreview.color}
                    strokeWidth="1"
                    width={Math.max(48, arrowPreview.label.length * 7 + 16)}
                    x={-Math.max(48, arrowPreview.label.length * 7 + 16) / 2}
                    y="-9"
                  />
                  <text
                    dominantBaseline="central"
                    fill={arrowPreview.color}
                    fontSize="10"
                    fontWeight="600"
                    textAnchor="middle"
                    x="0"
                    y="0"
                  >
                    {arrowPreview.label}
                  </text>
                </g>
              )}
            </svg>
          );
        })()}

      {/* Sparkle trails + expressive animated fairy sprites */}
      {activeFairies.map((profile) => {
        const pose = poses[profile.id];
        const screen = toScreen({ x: pose.x, y: pose.y });

        return (
          <React.Fragment key={profile.id}>
            {pose.trail.map((pt, index) => {
              const trailScreen = toScreen(pt);
              const ratio = (index + 1) / (pose.trail.length + 1);

              return (
                <div
                  key={`${profile.id}-trail-${index}`}
                  className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
                  style={{
                    backgroundColor: profile.accent,
                    height: 3 + ratio * 5,
                    left: trailScreen.x,
                    opacity: ratio * 0.55,
                    top: trailScreen.y,
                    width: 3 + ratio * 5,
                  }}
                />
              );
            })}

            <button
              aria-label={`${profile.name}: ${pose.status}. Click to run again.`}
              className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer focus-visible:outline-none"
              data-fairy-sprite={profile.id}
              data-slot="board-fairy-sprite"
              data-state={pose.phase}
              style={{
                left: screen.x,
                top: screen.y,
              }}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                dropFairy(profile.id, { x: pose.x, y: pose.y });
              }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              <div
                className="relative flex items-center"
                style={{
                  animation:
                    pose.phase === 'done'
                      ? 'board-fairy-hover 2.4s ease-in-out infinite'
                      : undefined,
                  scale: spriteScale,
                }}
              >
                <FairySpriteIcon
                  accent={profile.accent}
                  lookX={pose.lookX}
                  lookY={pose.lookY}
                  size={SPRITE_SIZE}
                  wingSpeed={pose.wingSpeed}
                />
                {!statusLane && (
                  <FairyBadge
                    accent={profile.accent}
                    name={profile.name}
                    status={pose.status}
                  />
                )}
              </div>
            </button>
          </React.Fragment>
        );
      })}

      {/* The status lane: each fairy's badge after its seat, in its third */}
      {statusLane &&
        activeFairies.map((profile) => {
          const pose = poses[profile.id];
          const seat = LANE_SEATS[profile.id];
          const next = BOARD_FAIRIES[BOARD_FAIRIES.indexOf(profile) + 1];
          const at = toScreen(seat);
          // The badge ends short of the next seat, or where the lane does.
          const end = next
            ? toScreen(LANE_SEATS[next.id]).x -
              (SPRITE_SIZE / 2 + SEAT_GAP) * spriteScale
            : toScreen({ x: LANE_END, y: seat.y }).x;
          const home = Math.hypot(pose.x - seat.x, pose.y - seat.y) < 14;

          return (
            <div
              key={profile.id}
              className="absolute flex items-center"
              data-fairy-status={profile.id}
              data-slot="board-fairy-status"
              style={{
                left: at.x,
                scale: spriteScale,
                top: at.y,
                transformOrigin: `${SPRITE_SIZE / 2}px 50%`,
                translate: `${-SPRITE_SIZE / 2}px -50%`,
              }}
            >
              <span
                className="flex shrink-0 items-center justify-center"
                style={{ height: SPRITE_SIZE, width: SPRITE_SIZE }}
              >
                {!home && (
                  <span
                    className="size-3.5 rounded-full border-[1.5px] opacity-50"
                    style={{
                      backgroundColor: `${profile.accent}33`,
                      borderColor: profile.accent,
                    }}
                  />
                )}
              </span>
              <FairyBadge
                accent={profile.accent}
                maxWidth={
                  (end - at.x) / spriteScale - SPRITE_SIZE / 2 - BADGE_GAP
                }
                name={profile.name}
                status={pose.task}
              />
            </div>
          );
        })}
    </div>
  );
}

/** A fairy's name and what it is doing, in its colour. */
function FairyBadge({
  accent,
  maxWidth,
  name,
  status,
}: {
  accent: string;
  /** The room it has: a status too long for it is cut with an ellipsis. */
  maxWidth?: number;
  name: string;
  status: string;
}) {
  return (
    <div
      className={cn(
        'ml-0.5 flex items-center gap-1 rounded-full border border-white/75 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white shadow-md',
        maxWidth !== undefined && 'min-w-0'
      )}
      style={{ backgroundColor: accent, maxWidth }}
    >
      <span className="shrink-0">{name}</span>
      <span aria-hidden="true" className="shrink-0 font-normal opacity-90">
        ·
      </span>
      <span
        className={cn(
          'font-normal opacity-90',
          maxWidth !== undefined && 'truncate'
        )}
      >
        {status}
      </span>
    </div>
  );
}

const FAIRY_BOARD_TOOLBAR = (
  <>
    <BoardFairiesMiniTools />
    <BoardFairiesDock />
  </>
);

/** Board element hosting Plate's native BoardSurface plus live animated agent fairies. */
export function BoardFairiesElement(
  props: EditorElementProps<typeof BoardPlugin>
) {
  const editor = useEditor();
  const boardKey = editor.key(props.element);

  return (
    <BoardSurface
      {...props}
      attributes={{
        ...props.attributes,
        className: BOARD_SURFACE_CLASS,
      }}
      height="clamp(360px, 66dvh, 620px)"
      messages={FAIRY_BOARD_MESSAGES}
      toolbar={FAIRY_BOARD_TOOLBAR}
    >
      {boardKey && <BoardFairiesCanvasOverlay boardKey={boardKey} />}
    </BoardSurface>
  );
}

/** Compact status bar paired with the live Plate summary block drafted by Sera. */
export function BoardFairiesSummaryBar() {
  const editor = useEditor();
  const { dropFairy, isSummaryStreaming, summaryBlockId } =
    useBoardFairiesContext();
  const summaryState = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      if (authored.installed && authored.read.change(FAIRY_SUMMARY_CHANGE_ID)) {
        return 'pending' as const;
      }

      const block = current.read.nodes.byId(summaryBlockId)?.node;
      const text = block ? NodeApi.string(block).trim() : '';

      if (!text) return 'dismissed' as const;
      if (text === FAIRY_SUMMARY_PLACEHOLDER) return 'idle' as const;

      return 'accepted' as const;
    },
    { dependsOn: ['document', 'authored'] }
  );

  const { sera } = FAIRY_BY_ID;
  const hasPendingProposal = summaryState === 'pending';

  return (
    <div
      className="flex w-full items-center justify-between gap-2 rounded-xl border bg-muted/25 px-3 py-2 sm:px-3.5"
      data-slot="board-fairies-summary-bar"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className="flex size-5 shrink-0 items-center justify-center rounded-full"
          style={{ backgroundColor: sera.accentSoft }}
        >
          <span
            className={cn(
              'size-2 rounded-full',
              isSummaryStreaming && 'animate-pulse'
            )}
            style={{ backgroundColor: sera.accent }}
          />
        </span>
        <span
          className="truncate rounded-full bg-background/90 px-2.5 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-border/70"
          data-slot="board-fairies-summary-status"
        >
          {isSummaryStreaming
            ? 'Sera is drafting…'
            : hasPendingProposal
              ? 'Tracked suggestion'
              : summaryState === 'accepted'
                ? 'Accepted into doc'
                : summaryState === 'dismissed'
                  ? 'Dismissed'
                  : 'Live Plate block'}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {hasPendingProposal ? (
          <>
            <Button
              aria-label="Accept Sera's summary"
              className="h-6 gap-1 rounded-full px-2.5 text-xs"
              data-slot="board-fairies-accept-summary"
              size="xs"
              type="button"
              onClick={() => decideFairySummary(editor, 'accept')}
            >
              <CheckIcon className="size-3" />
              Accept
            </Button>
            <Button
              aria-label="Dismiss Sera's summary"
              className="h-6 gap-1 rounded-full px-2 text-xs text-muted-foreground"
              data-slot="board-fairies-dismiss-summary"
              size="xs"
              type="button"
              variant="ghost"
              onClick={() => decideFairySummary(editor, 'reject')}
            >
              <XIcon className="size-3" />
              Dismiss
            </Button>
          </>
        ) : (
          <Button
            className="h-6 rounded-full px-2.5 text-xs text-muted-foreground"
            disabled={isSummaryStreaming}
            size="xs"
            type="button"
            variant="ghost"
            onClick={() => dropFairy('sera', null)}
          >
            {summaryState === 'accepted' ? 'Redraft' : 'Draft with Sera'}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Board plugin kit configured with animated agent fairies over native Plate shapes. */
export const BoardFairiesKit = [
  BoardPlugin.configure({ component: BoardFairiesElement }),
  BoardNotePlugin.configure({ component: BoardNoteElement }),
  BoardTextPlugin.configure({ component: BoardTextElement }),
  BoardGeoPlugin.configure({ component: BoardGeoElement }),
  BoardArrowPlugin.configure({ component: BoardArrowElement }),
  BoardFramePlugin.configure({ component: BoardFrameElement }),
  BoardStrokePlugin.configure({ component: BoardStrokeElement }),
];
