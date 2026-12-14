'use client';

import { cn } from 'cn';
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
} from 'platejs/board/react';
import { type EditorElementProps, useEditor } from 'platejs/react';
import * as React from 'react';

import {
  BoardArrowElement,
  BoardFrameElement,
  BoardGeoElement,
  BoardNoteElement,
  BoardStrokeElement,
  BoardTextElement,
} from '@/registry/components/editor/board';
import { BOARD_COLORS } from '@/registry/components/editor/board-styles';

import {
  BoardFairiesContext,
  type BoardFairiesContextValue,
  type BoardFairyBurst,
  type BoardFairyDragState,
  createInitialPoses,
  DEFAULT_LAUNCH_POINTS,
  FAIRY_BY_ID,
  LANE_SEATS,
  RESTING_PERCHES,
} from './board-fairies-context';
import {
  BoardFairiesDock,
  BoardFairiesMiniTools,
  BoardFairiesSummaryBar,
} from './board-fairies-controls';
import {
  type BoardFairyArrowPreview,
  type BoardFairyBrief,
  type BoardFairyId,
  type BoardFairyPose,
  FAIRY_SUMMARY_BLOCK_ID,
} from './board-fairies-engine';
import {
  type FairyFlightRuntime,
  runMiloFairy,
  runPipFairy,
  runSeraFairy,
} from './board-fairies-flights';
import { BoardFairiesCanvasOverlay } from './board-fairies-overlay';
import {
  DraggedFairyGhost,
  FAIRY_KEYFRAMES,
  FairySpriteIcon,
} from './board-fairies-sprites';

export { BoardFairiesSummaryBar, FairySpriteIcon };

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

  const flightRuntime = React.useMemo<FairyFlightRuntime>(
    () => ({
      boardId,
      brief,
      editor,
      perches,
      setArrowPreview,
      setIsSummaryStreaming,
      setShapeHighlight,
      spawnBurst,
      summaryBlockId,
      updatePose,
    }),
    [
      boardId,
      brief,
      editor,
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
      const isCancelled = () =>
        !mountedRef.current || runTokenRef.current[fairyId] !== token;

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
        void runPipFairy(flightRuntime, startPoint, isCancelled);
      } else if (fairyId === 'milo') {
        void runMiloFairy(flightRuntime, startPoint, isCancelled);
      } else {
        void runSeraFairy(flightRuntime, startPoint, isCancelled);
      }
    },
    [flightRuntime, spawnBurst, updatePose]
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
