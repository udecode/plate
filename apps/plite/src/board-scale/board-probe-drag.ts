'use client';

import { resolveBoardArrow } from './board-arrow';
import type { ProbeContext } from './board-probe-context';
import {
  createArrowCorruptor,
  createDragSetup,
} from './board-probe-drag-setup';
import {
  arrowScreenEnds,
  arrowScreenRect,
  boxesMeet,
  type DragMove,
  endsOff,
  lined,
  QUARTER_FRAME_SLACK,
  rectOff,
  screenPoint,
  type ScreenRect,
  screenRect,
  shapesById,
  snapOracle,
  spanOf,
  targetsOf,
} from './board-probe-geometry';
import { shapeBox } from './board-renderer';
import type { StoredNode } from './stub-board';

export const createDragProbe = (ctx: ProbeContext) => {
  const {
    boardStats,
    plant,
    query,
    readCamera,
    renderer,
    shapeElements,
    storedBoard,
    surfaceRect,
  } = ctx;
  const { busyWait } = renderer;
  const arrows = createArrowCorruptor(ctx);
  const setup = createDragSetup(ctx);

  let drag: {
    count: () => number;
    finish: () => {
      boundArrowsInView: number;
      boundArrowsRedrawn: number;
      members: number;
      membersInView: number;
      moves: DragMove[];
      nonMemberRenders: number;
      nonMembersChecked: number;
      nonMembersMoved: string[];
      releaseWrites: number;
      writes: number;
    };
  } | null = null;

  return {
    ...setup,

    startDrag: (frameId: string, interval: number, snap: boolean) => {
      const surface = surfaceRect();

      if (!surface) throw new Error('no board surface to drag on');
      const meets = (rect: ScreenRect) =>
        rect.right > surface.left &&
        rect.left < surface.right &&
        rect.bottom > surface.top &&
        rect.top < surface.bottom;
      const shapes = storedBoard() ?? [];
      const byId = shapesById(shapes);
      const camera = readCamera();
      const { zoom } = camera;
      const carried = new Set(
        shapes.flatMap((shape) =>
          shape.shapeId === frameId || shape.frame === frameId
            ? [shape.shapeId ?? '']
            : []
        )
      );
      const bound = shapes.filter(
        (
          shape
        ): shape is StoredNode & {
          end: NonNullable<StoredNode['end']>;
          start: NonNullable<StoredNode['start']>;
        } =>
          Boolean(
            shape.start &&
            shape.end &&
            (carried.has(shape.start.shape) || carried.has(shape.end.shape))
          )
      );
      const dragged = shapes.flatMap((shape) =>
        carried.has(shape.shapeId ?? '')
          ? [
              {
                id: shape.shapeId ?? '',
                origin: screenRect(shapeBox(shape), surface, camera),
              },
            ]
          : []
      );
      const own = dragged.find(({ id }) => id === frameId);

      if (!own) throw new Error(`no frame ${frameId}`);
      const frame = byId.get(frameId);

      if (!frame) throw new Error(`no frame ${frameId}`);
      const held = shapeBox(frame);
      const view = {
        height: surface.height / zoom,
        width: surface.width / zoom,
        x: camera.x,
        y: camera.y,
      };
      const targets = shapes.flatMap((shape) => {
        const box = shapeBox(shape);

        return !carried.has(shape.shapeId ?? '') &&
          lined(shape) &&
          boxesMeet(box, view)
          ? [box]
          : [];
      });
      const members = dragged.filter((each) => each !== own);
      const membersInView = members.filter(({ origin }) =>
        meets(origin)
      ).length;
      const boundIds = new Set(bound.map((arrow) => arrow.shapeId ?? ''));
      const inDrag = new Set([...carried, ...boundIds]);
      const elementsInView = (keep: (id: string) => boolean) =>
        shapeElements().filter((element) => {
          const id = element.dataset.shapeId ?? '';

          if (!keep(id)) return false;
          const rect =
            byId.get(id)?.type === 'boardArrow'
              ? arrowScreenRect(element, query.renderer)
              : element.getBoundingClientRect();

          return rect !== null && meets(rect);
        });
      const nonMemberIds = new Set(
        shapeElements().flatMap((element) => {
          const id = element.dataset.shapeId ?? '';

          return inDrag.has(id) ? [] : [id];
        })
      );
      const rendersBefore = new Map(boardStats.renderedIds);
      const changesBefore = boardStats.valueChanges;
      const inView = elementsInView((id) => nonMemberIds.has(id));
      const boundInView = elementsInView((id) => boundIds.has(id)).map(
        (element) => element.dataset.shapeId ?? ''
      );
      if (plant === 'freeze-arrow') arrows.freezeArrows(boundInView);
      else if (plant === 'reverse-arrow') {
        arrows.corruptArrows('reverse', boundInView);
      } else if (plant === 'diagonal-arrow') {
        arrows.corruptArrows('diagonal', boundInView);
      }
      const fixedRects = inView.map((element) =>
        element.getBoundingClientRect()
      );
      const moves: DragMove[] = [];
      let down: { x: number; y: number } | null = null;
      const port = new MessageChannel();
      let pending: {
        after: number;
        stamp: number;
        x: number;
        y: number;
      } | null = null;
      let lastFrame = Number.NEGATIVE_INFINITY;
      let looping = true;
      const loop = (stamp: number) => {
        if (!looping) return;
        lastFrame = stamp;
        port.port2.postMessage({ stamp, started: performance.now() });
        requestAnimationFrame(loop);
      };

      // The message lands after the frame's rendering, so a renderer that
      // moves the preview in its own rAF callback has moved it by then.
      port.port1.addEventListener(
        'message',
        (event: MessageEvent<{ stamp: number; started: number }>) => {
          if (!pending || !down || event.data.stamp <= pending.after) return;
          const raw = {
            x: (pending.x - down.x) / zoom,
            y: (pending.y - down.y) / zoom,
          };
          const step = snap ? snapOracle(held, raw, targets, view, zoom) : raw;
          const dx = step.x * zoom;
          const dy = step.y * zoom;
          const shifted = ({ origin }: (typeof dragged)[number]) => ({
            bottom: origin.bottom + dy,
            left: origin.left + dx,
            right: origin.right + dx,
            top: origin.top + dy,
          });
          const placed = (each: (typeof dragged)[number]) => {
            const rect = document
              .querySelector(`[data-shape-id="${each.id}"]`)
              ?.getBoundingClientRect();
            const want = shifted(each);

            return rect
              ? Math.abs(rect.left - want.left) <= 1 &&
                  Math.abs(rect.top - want.top) <= 1
              : null;
          };
          let membersMissing = 0;
          let membersOff = 0;

          for (const member of members) {
            if (!meets(shifted(member))) continue;
            const at = placed(member);

            if (at === null) membersMissing += 1;
            else if (!at) membersOff += 1;
          }

          const movedTargets = targetsOf(byId, carried, {
            x: dx / zoom,
            y: dy / zoom,
          });
          const currentCamera = readCamera();
          let arrowsBehind = 0;
          let arrowsChecked = 0;

          for (const arrow of bound) {
            const ends = resolveBoardArrow(
              { end: arrow.end, start: arrow.start },
              movedTargets
            );
            const wantBox = screenRect(spanOf(ends), surface, currentCamera);

            if (!meets(wantBox)) continue;
            arrowsChecked += 1;
            const node = document.querySelector(
              `[data-shape-id="${arrow.shapeId}"]`
            );

            if (query.renderer === 'stub') {
              const rect = node?.getBoundingClientRect();

              if (!rect || rectOff(rect, wantBox, 1)) arrowsBehind += 1;
            } else {
              const got = node ? arrowScreenEnds(node) : null;
              const want = {
                end: screenPoint(ends.end, surface, currentCamera),
                start: screenPoint(ends.start, surface, currentCamera),
              };

              if (!got || endsOff(got, want, 1)) arrowsBehind += 1;
            }
          }

          moves.push({
            arrowsBehind,
            arrowsChecked,
            atPointer: placed(own) === true,
            // A frame's own stamp can name a vsync it started after, so the
            // count reads when its callbacks ran. The quarter frame absorbs a
            // measured interval that rounds the display's down.
            frames: Math.floor(
              (event.data.started - pending.after) / interval +
                QUARTER_FRAME_SLACK
            ),
            membersMissing,
            membersOff,
            ms: performance.now() - pending.stamp,
            snapped: step.x !== raw.x || step.y !== raw.y,
          });
          pending = null;
        }
      );
      port.port1.start();
      requestAnimationFrame(loop);
      const onDown = (event: PointerEvent) => {
        down = { x: event.clientX, y: event.clientY };
      };
      const onMove = (event: PointerEvent) => {
        if (!down) return;
        pending = {
          after: lastFrame,
          stamp: event.timeStamp,
          x: event.clientX,
          y: event.clientY,
        };
        if (plant === 'drag-busy') {
          busyWait(Math.max(0, lastFrame + 2 * interval - performance.now()));
        }
      };

      let changesBeforeRelease: number | null = null;
      const snapshotBeforeRelease = () => {
        changesBeforeRelease ??= boardStats.valueChanges;
      };

      window.addEventListener('pointerdown', onDown, true);
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', snapshotBeforeRelease, true);

      drag = {
        count: () => moves.length,
        finish: () => {
          looping = false;
          window.removeEventListener('pointerdown', onDown, true);
          window.removeEventListener('pointermove', onMove, true);
          window.removeEventListener('pointerup', snapshotBeforeRelease, true);
          arrows.disconnect();
          const ended = changesBeforeRelease ?? boardStats.valueChanges;
          const moved = inView.flatMap((element, index) => {
            const rect = element.getBoundingClientRect();
            const dx = rect.left - fixedRects[index].left;
            const dy = rect.top - fixedRects[index].top;

            return Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5
              ? [
                  `${element.dataset.shapeId ?? ''} by ${dx.toFixed(1)},${dy.toFixed(1)}${element.isConnected ? '' : ' detached'}`,
                ]
              : [];
          });
          const rendersOf = (id: string) =>
            (boardStats.renderedIds.get(id) ?? 0) -
            (rendersBefore.get(id) ?? 0);
          let nonMemberRenders = 0;

          for (const id of nonMemberIds) nonMemberRenders += rendersOf(id);

          return {
            boundArrowsInView: boundInView.length,
            boundArrowsRedrawn: boundInView.filter((id) => rendersOf(id) > 0)
              .length,
            members: shapeElements().filter((element) =>
              carried.has(element.dataset.shapeId ?? '')
            ).length,
            membersInView,
            moves,
            nonMemberRenders,
            nonMembersChecked: inView.length,
            nonMembersMoved: moved,
            releaseWrites: boardStats.valueChanges - ended,
            writes: ended - changesBefore,
          };
        },
      };
    },

    dragCount: () => drag?.count() ?? 0,

    finishDrag: () => {
      if (!drag) throw new Error('no drag was started');
      const result = drag.finish();
      drag = null;

      return result;
    },
  };
};
