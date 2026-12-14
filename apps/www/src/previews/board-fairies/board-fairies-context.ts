'use client';

import type { BoardPlace } from 'platejs/board';
import * as React from 'react';

import {
  BOARD_FAIRIES,
  type BoardFairyArrowPreview,
  type BoardFairyId,
  type BoardFairyPose,
  type BoardFairyProfile,
} from './board-fairies-engine';

export type BoardFairyBurst = Readonly<{
  accent: string;
  id: number;
  x: number;
  y: number;
}>;

export type BoardFairyDragState = Readonly<{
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

export type BoardFairiesContextValue = Readonly<{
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

export const BoardFairiesContext =
  React.createContext<BoardFairiesContextValue | null>(null);

export const FAIRY_BY_ID: Readonly<Record<BoardFairyId, BoardFairyProfile>> = {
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

export const createInitialPoses = (): Readonly<
  Record<BoardFairyId, BoardFairyPose>
> => ({
  milo: createInitialPose(FAIRY_BY_ID.milo),
  pip: createInitialPose(FAIRY_BY_ID.pip),
  sera: createInitialPose(FAIRY_BY_ID.sera),
});

export const DEFAULT_LAUNCH_POINTS: Readonly<Record<BoardFairyId, BoardPlace>> =
  {
    milo: { x: 245, y: 318 },
    pip: { x: 132, y: 318 },
    sera: { x: 356, y: 318 },
  };

/** One status row under the two lanes, clear of the frames and their titles. */
export const RESTING_PERCHES: Readonly<Record<BoardFairyId, BoardPlace>> = {
  milo: { x: 245, y: 342 },
  pip: { x: 96, y: 342 },
  sera: { x: 394, y: 342 },
};

/**
 * The status lane: the same row, with each fairy's seat at the head of its
 * third and its badge after the seat. The lane ends where the last badge must.
 */
export const LANE_SEATS: Readonly<Record<BoardFairyId, BoardPlace>> = {
  milo: { x: 187, y: 348 },
  pip: { x: 34, y: 348 },
  sera: { x: 350, y: 348 },
};

export const LANE_END = 490;
/** A fairy's sprite, and the gap its badge and its neighbour keep from it. */
export const SPRITE_SIZE = 36;
export const BADGE_GAP = 2;
export const SEAT_GAP = 6;

/**
 * A fairy is on the board, so it shrinks with it: its badge keeps its size
 * against the lanes down to this much of its own.
 */
export const MIN_SPRITE_SCALE = 0.6;
/** How far down a note a fairy holds it or reads it: below its words. */
export const NOTE_GRIP = 0.74;

export function useBoardFairiesContext(): BoardFairiesContextValue {
  const value = React.useContext(BoardFairiesContext);

  if (!value) {
    throw new Error(
      'BoardFairies components must render inside <BoardFairiesProvider>.'
    );
  }

  return value;
}
