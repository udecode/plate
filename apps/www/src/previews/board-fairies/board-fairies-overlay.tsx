'use client';

import type { NodeKey } from 'platejs';
import type { BoardPlace } from 'platejs/board';
import {
  BoardPlugin,
  useBoardActions,
  useBoardView,
} from 'platejs/board/react';
import { useEditorSelector } from 'platejs/react';
import * as React from 'react';

import {
  BADGE_GAP,
  LANE_END,
  LANE_SEATS,
  MIN_SPRITE_SCALE,
  SEAT_GAP,
  SPRITE_SIZE,
  useBoardFairiesContext,
} from './board-fairies-context';
import { BOARD_FAIRIES } from './board-fairies-engine';
import { FairyBadge, FairySpriteIcon } from './board-fairies-sprites';

export function BoardFairiesCanvasOverlay({ boardKey }: { boardKey: NodeKey }) {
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
