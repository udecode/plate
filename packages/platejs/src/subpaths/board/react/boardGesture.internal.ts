import type { NodeKey } from '../../../core';
import {
  boardArrowInsert,
  boardStrokeInsert,
  type BoardArrowEndInput,
  type BoardPlace,
} from '../../../features/board';
import {
  CORNERS_CLOCKWISE,
  type BoardBox,
  type BoardBoxModifiers,
  type BoardCorner,
  type BoardShapeLayout,
  draggedBox,
  resized,
  sameBox,
  spanOf,
} from '../../../features/board/boardIndex.internal';
import {
  type BoardInkPoint,
  boardStrokePen,
} from '../../../features/board/boardStroke.internal';
import type { BoardStyleSize } from '../../../features/board/boardStyle.internal';
import { boardTypesOf } from '../../../features/board/boardTypes.internal';
import {
  simulatedPressure,
  strokeOutline,
} from '../../../features/board/penStroke.internal';
import { arrowEndOn, BOARD_PLACE_SIZE, holds } from './boardPick.internal';
import {
  applyResizePreview,
  drawGuides,
  drawnNoteHeight,
  elementOf,
  hostOf,
  placeElement,
  placeShape,
  placedAndDrawn,
  previewArrowLine,
  previewCopy,
  previewGuides,
  previewPlaceOutline,
  previewSelectBox,
  previewStroke,
  restoreResizeElement,
  setResizeTextWrap,
} from './boardPreview.internal';
import { type BoardGuide, snapMove, snapResize } from './boardSnap.internal';
import {
  type BoardPlaceTool,
  type BoardStyle,
  type BoardViewCore,
  SHAPES_EDITABLE,
} from './boardView.internal';
import { activeElementOf } from './boardVoice.internal';
import { isDOMElement, isDOMNode } from './boardWindow.internal';

type Gesture = Readonly<{ pointerId: number }> &
  (
    | {
        kind: 'arrow';
        from: BoardPlace;
        line: SVGLineElement;
        pointer: BoardPlace;
        press: BoardPlace;
        start: BoardArrowEndInput;
        style: BoardStyle;
      }
    | {
        kind: 'box';
        base: readonly NodeKey[];
        from: BoardPlace;
        outline: HTMLElement;
        pointer: BoardPlace;
      }
    | {
        kind: 'erase';
        pointer: BoardPlace;
      }
    | {
        kind: 'place';
        from: BoardPlace;
        modifiers: BoardBoxModifiers;
        outline: HTMLElement;
        pointer: BoardPlace;
        press: BoardPlace;
        style: BoardStyle;
        tool: BoardPlaceTool;
      }
    | {
        kind: 'move';
        carried: ReadonlySet<string>;
        copied: BoardBox | null;
        copy: boolean;
        delta: BoardPlace;
        elements: readonly HTMLElement[];
        free: boolean;
        grab: BoardPlace;
        guides: SVGSVGElement;
        ids: readonly string[];
        left: boolean;
        pointer: BoardPlace;
        press: BoardPlace;
      }
    | {
        kind: 'pen';
        path: SVGPathElement;
        points: BoardInkPoint[];
        pointer: BoardPlace;
        straight?: {
          anchor: BoardInkPoint;
          base: readonly BoardInkPoint[];
          heading: number | null;
        };
        strokeWidth: BoardStyleSize;
        style: BoardStyle;
      }
    | {
        kind: 'pan';
        pointer: BoardPlace;
      }
    | {
        kind: 'resize';
        corner: BoardCorner;
        element: HTMLElement;
        free: boolean;
        grab: BoardPlace;
        guides: SVGSVGElement;
        id: string;
        keepsRatio: boolean;
        lastAt: BoardPlace;
        left: boolean;
        modifiers: BoardBoxModifiers;
        textFit: boolean;
        placed: BoardBox;
        pointer: BoardPlace;
        press: BoardPlace;
        start: BoardBox;
      }
  );

const CLICK_SLOP_PX = 8;
const MOVED_EPS = 1e-6;

const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'Alt',
  'Control',
  'Meta',
  'Shift',
]);

const dragged = (press: BoardPlace, pointer: BoardPlace) =>
  Math.hypot(pointer.x - press.x, pointer.y - press.y) >= CLICK_SLOP_PX;

const NOTHING: ReadonlySet<string> = new Set();

const unionOf = (boxes: readonly BoardBox[]): BoardBox | null => {
  if (boxes.length === 0) return null;

  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));

  return {
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    x,
    y,
  };
};

const modifiersOf = (
  event: KeyboardEvent | PointerEvent
): BoardBoxModifiers => ({ center: event.altKey, keepRatio: event.shiftKey });

const placedBox = (
  {
    from,
    modifiers,
    pointer,
    press,
    tool,
  }: Extract<Gesture, { kind: 'place' }>,
  at: BoardPlace
): BoardBox => {
  if (dragged(press, pointer)) return draggedBox(from, at, modifiers);

  const { height, width } = BOARD_PLACE_SIZE[tool];

  return {
    height,
    width,
    x: tool === 'text' ? at.x : at.x - width / 2,
    y: at.y - height / 2,
  };
};

const PRESS_PRESSURE = 0.5;
const STRAIGHT_LOCK_PX = 16;
const STRAIGHT_STEP_MIN = 3;

const addPenPoint = (
  points: BoardInkPoint[],
  at: BoardPlace,
  event: PointerEvent,
  size: number
) => {
  const last = points.at(-1);
  const distance = last ? Math.hypot(at.x - last[0], at.y - last[1]) : 0;

  if (last && distance === 0) return;

  let pressure = PRESS_PRESSURE;

  if (event.pointerType === 'pen') {
    pressure = Math.min(1, Math.max(0, event.pressure));
  } else if (last) {
    pressure = simulatedPressure(last[2], distance, size);
  }
  points.push([at.x, at.y, pressure]);
};

const straightRun = (
  anchor: BoardInkPoint,
  tip: BoardPlace,
  pressure: number,
  step: number
): BoardInkPoint[] => {
  const dx = tip.x - anchor[0];
  const dy = tip.y - anchor[1];
  const length = Math.hypot(dx, dy);

  if (length === 0) return [];

  const count = Math.max(1, Math.ceil(length / step));
  const out: BoardInkPoint[] = [];

  for (let i = 1; i <= count; i++) {
    const t = i / count;

    out.push([anchor[0] + dx * t, anchor[1] + dy * t, pressure]);
  }

  return out;
};

/**
 * The board's pointer gestures on `host`: pan, the selection box, move, copy
 * drag, resize, the pen's line, the eraser and the other tools' drags, each
 * previewed with no write and committed once on release.
 */
export const attachBoardGestures = (
  host: HTMLElement,
  core: BoardViewCore,
  spaceHeld: () => boolean
) => {
  const { index } = core;
  const previewRank = () => index.entries().length + 1;

  let gesture: Gesture | null = null;
  let free: (() => void) | null = null;
  let swallowClick = false;
  let clicker: number | undefined;
  let pressed: BoardShapeLayout | undefined;
  let lastPress: 'blocked' | 'empty' | 'shape' | undefined;

  const drawPen = ({
    path,
    points,
    strokeWidth,
  }: Extract<Gesture, { kind: 'pen' }>) => {
    path.setAttribute(
      'd',
      strokeOutline(points, boardStrokePen(strokeWidth), false)
    );
  };

  const extendPen = (
    active: Extract<Gesture, { kind: 'pen' }>,
    event: PointerEvent
  ) => {
    const pen = boardStrokePen(active.strokeWidth);

    if (event.shiftKey) {
      if (!active.straight) {
        const anchor = active.points.at(-1);

        if (!anchor) return;
        active.straight = {
          anchor,
          base: active.points.slice(),
          heading: null,
        };
      }

      const at = core.boardPointAt({ x: event.clientX, y: event.clientY });
      const { anchor, base } = active.straight;
      const dx = at.x - anchor[0];
      const dy = at.y - anchor[1];
      const distance = Math.hypot(dx, dy);
      const lockDistance = STRAIGHT_LOCK_PX / core.state().camera.zoom;

      if (active.straight.heading === null && distance >= lockDistance) {
        active.straight.heading =
          Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      }

      const { heading } = active.straight;

      if (heading === null) return;

      const cos = Math.cos(heading);
      const sin = Math.sin(heading);
      const projected = Math.max(0, dx * cos + dy * sin);
      const tip = {
        x: anchor[0] + cos * projected,
        y: anchor[1] + sin * projected,
      };
      const pressure =
        event.pointerType === 'pen'
          ? Math.min(1, Math.max(0, event.pressure))
          : anchor[2];

      active.points = [
        ...base,
        ...straightRun(
          anchor,
          tip,
          pressure,
          Math.max(STRAIGHT_STEP_MIN, pen.size * 0.5)
        ),
      ];

      return;
    }

    active.straight = undefined;
    const coalesced = event.getCoalescedEvents?.();
    const samples = coalesced && coalesced.length > 0 ? coalesced : [event];

    for (const sample of samples) {
      addPenPoint(
        active.points,
        core.boardPointAt({ x: sample.clientX, y: sample.clientY }),
        sample,
        pen.size
      );
    }
  };

  // Both client points go through the current camera, so a pan mid-drag
  // cannot stretch the segment across the board.
  const erase = (from: BoardPlace, to: BoardPlace) => {
    core.markErasing(
      core
        .shapesAlong(core.boardPointAt(from), core.boardPointAt(to))
        .filter((id) => {
          const layout = index.byId(id);

          return !!layout && core.shapeWritable(layout.key);
        })
    );
  };

  const pan = (pointer: BoardPlace, pointerId: number): Gesture => ({
    kind: 'pan',
    pointer,
    pointerId,
  });

  const placeAtModel = (element: HTMLElement, id: string) => {
    const box = index.storedBoxOf(id);

    if (box) placeShape(element, box);
  };

  const heldBox = (ids: Iterable<string>) =>
    unionOf(
      [...ids].flatMap((id) => {
        const layout = index.byId(id);

        return layout && layout.kind !== 'arrow' ? [layout.box] : [];
      })
    );

  const pick = (keys: readonly NodeKey[]) => {
    if (keys.length > 0) core.select(keys);
    else core.deselectOnBoard();
    core.voice.hold(true);
  };

  const follow = () => {
    if (
      !gesture ||
      gesture.kind === 'erase' ||
      gesture.kind === 'pan' ||
      gesture.kind === 'pen'
    ) {
      return;
    }

    const at = core.boardPointAt(gesture.pointer);

    if (gesture.kind === 'box') {
      const span = spanOf({ end: at, start: gesture.from });
      const keys = new Set(gesture.base.filter((key) => index.layout(key)));

      placeElement(gesture.outline, span);
      for (const { key } of index.search({
        maxX: span.x + span.width,
        maxY: span.y + span.height,
        minX: span.x,
        minY: span.y,
      })) {
        const layout = index.layout(key);

        if (layout && holds(span, layout.box)) keys.add(key);
      }

      const selected = core.selectedShapes();

      if (
        keys.size !== selected.length ||
        selected.some(({ key }) => !keys.has(key))
      ) {
        pick([...keys]);
      }

      return;
    }

    if (gesture.kind === 'arrow') {
      gesture.line.setAttribute('x2', String(at.x));
      gesture.line.setAttribute('y2', String(at.y));

      return;
    }

    if (gesture.kind === 'place') {
      placeElement(
        gesture.outline,
        dragged(gesture.press, gesture.pointer)
          ? placedBox(gesture, at)
          : { ...gesture.from, height: 0, width: 0 }
      );

      return;
    }

    const dx = at.x - gesture.grab.x;
    const dy = at.y - gesture.grab.y;

    if (gesture.kind === 'move') {
      const { carried, copied, copy } = gesture;

      gesture.left ||= dragged(gesture.press, gesture.pointer);

      const raw = gesture.left ? { x: dx, y: dy } : { x: 0, y: 0 };
      const held = copy ? copied : heldBox(gesture.ids);
      const { zoom } = core.state().camera;
      const { delta, guides } =
        gesture.left && !gesture.free && held
          ? snapMove(held, raw, {
              boxesIn: (area) =>
                index.snapTargets(area, copy ? NOTHING : carried),
              view: core.viewBox(),
              zoom,
            })
          : { delta: raw, guides: [] };

      gesture.delta = delta;
      drawGuides(gesture.guides, guides, zoom);
      for (const shape of gesture.elements) {
        shape.style.translate = `${delta.x}px ${delta.y}px`;
      }
      if (!copy) {
        index.previewArrows(
          [...carried],
          (id) => {
            const box = carried.has(id) ? index.byId(id)?.box : undefined;

            return box && { ...box, x: box.x + delta.x, y: box.y + delta.y };
          },
          delta
        );
      }
    } else {
      const { corner, element, id, keepsRatio, start, textFit } = gesture;
      const autoWidth = index.placementOf(id)?.grow === 'both';
      const modifiers = keepsRatio
        ? { ...gesture.modifiers, keepRatio: true }
        : gesture.modifiers;

      gesture.left ||= dragged(gesture.press, gesture.pointer);

      const { zoom } = core.state().camera;
      const moved =
        gesture.left && (Math.abs(dx) > MOVED_EPS || Math.abs(dy) > MOVED_EPS);

      gesture.lastAt = at;
      if (!moved) {
        gesture.placed = start;
        drawGuides(gesture.guides, [], zoom);
        setResizeTextWrap(element, false, autoWidth);
        placeAtModel(element, id);
        index.clearPreview();

        return;
      }

      const field = {
        boxesIn: (area: BoardBox) => index.snapTargets(area, new Set([id])),
        view: core.viewBox(),
        zoom,
      };
      let placed: BoardBox;
      let drawn: BoardBox;
      let guides: readonly BoardGuide[] = [];

      if (textFit) {
        setResizeTextWrap(element, true, autoWidth);
        const anchor = {
          bottom: start.y + start.height,
          centerY: start.y + start.height / 2,
        };
        let lastRect: BoardBox | null = null;
        let lastBoxes: Readonly<{ drawn: BoardBox; placed: BoardBox }> | null =
          null;
        const measureNote = (box: BoardBox) => {
          if (lastRect && lastBoxes && sameBox(box, lastRect)) {
            return lastBoxes;
          }
          placeShape(element, box);
          lastRect = box;
          lastBoxes = placedAndDrawn(
            box,
            anchor,
            corner,
            modifiers.center,
            drawnNoteHeight(element, box.height, zoom)
          );

          return lastBoxes;
        };
        let boxes = measureNote(resized(start, corner, dx, dy, modifiers));

        if (!gesture.free) {
          const drawnBox = (rect: BoardBox) => measureNote(rect).drawn;
          const snap = (lockY: boolean) => {
            const result = snapResize(
              start,
              corner,
              { x: dx, y: dy },
              modifiers,
              field,
              { drawnBox, lockY }
            );

            return { boxes: measureNote(result.rect), guides: result.guides };
          };
          const locked = boxes.drawn.height > boxes.placed.height;
          const first = snap(locked);
          const firstLocked =
            first.boxes.drawn.height > first.boxes.placed.height;

          if (firstLocked === locked) {
            ({ boxes, guides } = first);
          } else if (firstLocked) {
            ({ boxes, guides } = snap(true));
          } else {
            const unlocked = snap(false);

            ({ boxes, guides } =
              unlocked.boxes.drawn.height > unlocked.boxes.placed.height
                ? first
                : unlocked);
          }
        }
        ({ drawn, placed } = boxes);
      } else {
        const snapped = gesture.free
          ? null
          : snapResize(start, corner, { x: dx, y: dy }, modifiers, field);

        placed = snapped?.rect ?? resized(start, corner, dx, dy, modifiers);
        drawn = placed;
        guides = snapped?.guides ?? [];
      }

      gesture.placed = placed;
      drawGuides(gesture.guides, guides, zoom);
      if (sameBox(placed, start)) {
        restoreResizeElement(index, id, element);
        index.clearPreview();

        return;
      }
      applyResizePreview(index, id, placed, drawn, element);
    }
  };

  const cancel = () => {
    const done = gesture;

    if (!done) return false;
    gesture = null;
    free?.();
    core.voice.release();
    if (done.kind === 'move') {
      done.guides.remove();
      for (const shape of done.elements) {
        if (done.copy) shape.remove();
        else shape.style.translate = '';
      }
    } else if (done.kind === 'resize') {
      done.guides.remove();
      restoreResizeElement(index, done.id, done.element);
    } else if (done.kind === 'arrow') {
      done.line.ownerSVGElement?.remove();
    } else if (done.kind === 'box' || done.kind === 'place') {
      done.outline.remove();
    } else if (done.kind === 'pen') {
      done.path.ownerSVGElement?.remove();
    } else if (done.kind === 'erase') {
      core.clearErasing();
    }
    index.clearPreview();

    return true;
  };

  const arrowEndAt = (at: BoardPlace) => arrowEndOn(at, core.shapeAt(at));

  const release = () => {
    const done = gesture;

    if (!done || done.kind === 'pan') {
      gesture = null;
      free?.();
      core.voice.release();

      return;
    }

    if (done.kind === 'resize' && !sameBox(done.placed, done.start)) {
      gesture = null;
      free?.();
      core.voice.release();
      done.guides.remove();
      core.commit({ id: done.id, kind: 'resize', rect: done.placed });
      restoreResizeElement(index, done.id, done.element);
      index.clearPreview();

      return;
    }

    const erased = done.kind === 'erase' ? core.clearErasing() : [];

    cancel();
    if (done.kind === 'box') return;
    if (done.kind === 'erase') {
      index.update();

      // Since the drag marked them, a shape may be gone, locked, or retyped into a frame.
      const ids = erased.filter((id) => {
        const layout = index.byId(id);

        return (
          !!layout &&
          (layout.kind === 'arrow' || layout.kind === 'shape') &&
          core.shapeWritable(layout.key)
        );
      });

      if (ids.length > 0) core.commit({ ids, kind: 'remove' });

      return;
    }
    if (done.kind === 'pen') {
      core.write((tx) =>
        boardStrokeInsert(
          tx,
          {
            ...core.styleFor(boardTypesOf(core.editor).stroke(), done.style),
            points: done.points,
          },
          { board: core.board }
        )
      );
    } else if (done.kind === 'arrow') {
      if (dragged(done.press, done.pointer)) {
        const end = arrowEndAt(core.boardPointAt(done.pointer));

        core.insertAndSelect((tx) =>
          boardArrowInsert(
            tx,
            {
              ...core.styleFor(boardTypesOf(core.editor).arrow(), done.style),
              end,
              start: done.start,
            },
            { board: core.board }
          )
        );
      }
    } else if (done.kind === 'place') {
      const wasDragged = dragged(done.press, done.pointer);

      core.place(done.tool, placedBox(done, core.boardPointAt(done.pointer)), {
        ...(done.tool === 'text'
          ? { autoSize: !wasDragged, ephemeral: !wasDragged }
          : {}),
        style: done.style,
      });
    } else if (done.kind === 'move') {
      const { carried, copy, delta, ids, left } = done;

      if (!left) return;
      if (!copy) {
        if (delta.x === 0 && delta.y === 0) return;
        core.commit({ delta, ids, kind: 'move' });

        return;
      }

      const boxes = [...carried].flatMap((id) => {
        const layout = index.byId(id);

        return layout ? [layout.box] : [];
      });
      const slice = core.slice(ids);

      if (slice && boxes.length > 0) {
        core.land(slice, {
          x: Math.min(...boxes.map(({ x }) => x)) + delta.x,
          y: Math.min(...boxes.map(({ y }) => y)) + delta.y,
        });
      }
    }
  };

  const pressTargetAt = (
    target: globalThis.Element,
    at: BoardPlace,
    onHandle: boolean
  ) => {
    const hit = target.closest<HTMLElement>('[data-board-shape]');
    const shape = hit ? index.byId(hit.dataset.boardShape ?? '') : undefined;

    if (onHandle || target.closest('[data-board-frame-name]')) {
      return { element: hit, shape };
    }

    const under = core.shapeAt(at);

    // A line reaches past its element, so it can take a press on the shape
    // under it.
    if (shape?.takesText && !(under?.ink && under.rank > shape.rank)) {
      return { element: hit, shape };
    }

    return {
      element: under === shape ? hit : under && elementOf(host, under.id),
      shape: under,
    };
  };

  const inOwnText = (element: Element | null) =>
    !!element && element === host.querySelector(SHAPES_EDITABLE);
  const nonTextEdgeInEditedShape = (
    shapeElement: HTMLElement,
    event: PointerEvent
  ): 'end' | 'start' | null => {
    const target = event.target as Element;

    if (target.closest('a, button, input, select, textarea, [role="button"]')) {
      return null;
    }

    const closestBlock = target.closest('[data-editor-node="element"]');

    if (
      closestBlock &&
      closestBlock !== shapeElement &&
      shapeElement.contains(closestBlock)
    ) {
      return null;
    }

    const blocks = [
      ...shapeElement.querySelectorAll<HTMLElement>(
        '[data-editor-node="element"]'
      ),
    ];
    const firstRect = blocks[0]?.getBoundingClientRect();
    const lastRect = blocks.at(-1)?.getBoundingClientRect();
    const nonEditable = target.closest('[contenteditable="false"]');
    const onNonEditable = !!nonEditable && shapeElement.contains(nonEditable);

    if (firstRect && event.clientY < firstRect.top) return 'start';
    if (lastRect && event.clientY > lastRect.bottom) return 'end';
    if (!onNonEditable) return null;

    return firstRect && event.clientX < firstRect.left ? 'start' : 'end';
  };
  const buttonOwnsPress = (target: Element) => {
    const owner = target
      .closest('button')
      ?.closest<HTMLElement>('[data-board-shape]');

    return (
      !!owner && index.byId(owner.dataset.boardShape ?? '')?.takesText === false
    );
  };
  const onPointerDown = (event: PointerEvent) => {
    if (gesture) return;
    pressed = undefined;
    lastPress = 'blocked';
    swallowClick = false;
    if (
      (event.button !== 0 && event.button !== 1) ||
      !isDOMElement(event.target)
    ) {
      return;
    }
    if (
      event.target.closest(
        '[data-board-toolbar], [data-editor-root-chrome-ignore]'
      )
    ) {
      return;
    }

    core.measure();

    const { pointerId } = event;
    const { tool } = core.state();
    const pointer = { x: event.clientX, y: event.clientY };
    const at = core.boardPointAt(pointer);
    const handleName = event.target.closest<HTMLElement>('[data-board-handle]')
      ?.dataset.boardHandle;
    const handle = CORNERS_CLOCKWISE.find((corner) => corner === handleName);
    const { element: shapeElement, shape } = pressTargetAt(
      event.target,
      at,
      !!handle
    );
    const selecting = tool === 'select';
    const typing = core.writable() && !!core.editedShape();
    const spacePan = !typing && spaceHeld();

    if (
      selecting &&
      event.button === 0 &&
      !spacePan &&
      buttonOwnsPress(event.target)
    ) {
      return;
    }
    if (
      event.button === 0 &&
      !spacePan &&
      !handle &&
      (selecting || tool === 'text') &&
      shape &&
      core.editedShape()?.key === shape.key
    ) {
      pressed = shape;
      lastPress = 'shape';

      const edge =
        shapeElement && nonTextEdgeInEditedShape(shapeElement, event);

      if (edge) {
        // native-override: keep text editing active and place the caret at the shape edge when clicking non-text padding
        event.preventDefault();
        event.stopPropagation();
        core.edit(shape.key, edge);
      }

      return;
    }
    if (event.button === 1 || tool === 'hand' || spacePan) {
      if (tool === 'hand' && !inOwnText(activeElementOf(host))) {
        core.focusBoard();
      }
      gesture = pan(pointer, pointerId);
    } else if (selecting && shapeElement && shape && handle) {
      if (!core.shapeWritable(shape.key)) return;
      core.focusBoard();

      const grow = index.placementOf(shape.id)?.grow ?? 'none';
      const textFit = grow !== 'none';

      if (textFit) core.syncTextSize(shape.id);

      const start = index.byId(shape.id)?.box ?? shape.box;

      gesture = {
        corner: handle,
        element: shapeElement,
        free: event.ctrlKey || event.metaKey,
        grab: at,
        guides: previewGuides(core.zoomLayer(), previewRank()),
        id: shape.id,
        keepsRatio: shape.keepsRatio,
        kind: 'resize',
        lastAt: at,
        left: false,
        modifiers: modifiersOf(event),
        placed: start,
        pointer,
        pointerId,
        press: pointer,
        start,
        textFit,
      };
    } else if (selecting && shapeElement && shape) {
      pressed = shape;
      lastPress = 'shape';
      if (core.editedShape()?.key === shape.key) return;

      const selected = core.selectedShapes();
      const held = selected.some(({ key }) => key === shape.key);
      let moving = held ? selected : [shape];

      if (event.shiftKey) {
        moving = held ? [] : [...selected, shape];
        core.toggleSelected(shape.key);
      } else if (held) {
        core.focusBoard();
      } else {
        core.select([shape.key]);
      }

      const ids = new Set(moving.map(({ id }) => id));
      const carried = new Set(ids);

      for (const id of ids) {
        for (const member of index.membersOf(id) ?? []) carried.add(member);
      }

      const copying = event.altKey;
      const canMove =
        ids.size > 0 &&
        core.writable() &&
        (copying ||
          !core.hasLocks() ||
          [...carried].every((id) => {
            const layout = index.byId(id);

            return !layout || core.shapeWritable(layout.key);
          }));

      if (canMove) {
        const elements = [
          ...host.querySelectorAll<HTMLElement>('[data-board-shape]'),
        ].filter((candidate) =>
          carried.has(candidate.dataset.boardShape ?? '')
        );
        const boxesOnly = (candidate: HTMLElement) =>
          index.byId(candidate.dataset.boardShape ?? '')?.kind !== 'arrow';

        gesture = {
          carried,
          copied: copying ? heldBox(ids) : null,
          copy: copying,
          delta: { x: 0, y: 0 },
          elements: copying
            ? elements.map((element) =>
                previewCopy(element, core.zoomLayer(), previewRank())
              )
            : elements.filter(boxesOnly).map(hostOf),
          free: event.ctrlKey || event.metaKey,
          grab: at,
          guides: previewGuides(core.zoomLayer(), previewRank()),
          ids: [...ids],
          kind: 'move',
          left: false,
          pointer,
          pointerId,
          press: pointer,
        };
      }
    } else {
      switch (tool) {
        case 'arrow': {
          if (!core.writable()) return;
          gesture = {
            from: at,
            kind: 'arrow',
            line: previewArrowLine(core.zoomLayer(), at, previewRank()),
            pointer,
            pointerId,
            press: pointer,
            start: arrowEndAt(at),
            style: core.state().nextStyle,
          };
          break;
        }
        case 'eraser': {
          if (!core.writable()) return;
          core.deselectOnBoard();
          gesture = { kind: 'erase', pointer, pointerId };
          erase(pointer, pointer);
          break;
        }
        case 'frame':
        case 'geo':
        case 'note':
        case 'text': {
          if (!core.writable()) return;

          const style = core.state().nextStyle;

          gesture = {
            from: at,
            kind: 'place',
            modifiers: modifiersOf(event),
            outline: previewPlaceOutline(
              core.zoomLayer(),
              at,
              previewRank(),
              tool,
              style.geo
            ),
            pointer,
            pointerId,
            press: pointer,
            style,
            tool,
          };
          break;
        }
        case 'pen': {
          if (!core.writable()) return;
          core.deselectOnBoard();

          const style = core.penStyle();
          const strokeWidth = style.strokeWidth ?? 'm';
          const pen = boardStrokePen(strokeWidth);
          const points: BoardInkPoint[] = [];

          addPenPoint(points, at, event, pen.size);
          gesture = {
            kind: 'pen',
            path: previewStroke(core.zoomLayer(), previewRank(), {
              opacity: style.opacity,
              strokeColor: style.strokeColor,
            }),
            pointerId,
            points,
            pointer,
            strokeWidth,
            style,
          };
          drawPen(gesture);
          break;
        }
        case 'select': {
          if (!handle) lastPress = 'empty';
          if (event.pointerType === 'touch') {
            core.deselectOnBoard();
            gesture = pan(pointer, pointerId);
            break;
          }

          const base = event.shiftKey
            ? core.selectedShapes().map(({ key }) => key)
            : [];

          pick(base);
          gesture = {
            base,
            from: at,
            kind: 'box',
            outline: previewSelectBox(core.zoomLayer(), at, previewRank()),
            pointer,
            pointerId,
          };
          break;
        }
      }
    }

    if (gesture) {
      const { kind } = gesture;

      free = core.replaceInteraction({
        cancel,
        kind:
          kind === 'arrow' ||
          kind === 'erase' ||
          kind === 'pen' ||
          kind === 'place'
            ? 'draw'
            : 'drag',
      });
      core.voice.hold(kind === 'box');
    }
    // native-override: board canvas gestures own pointerdown to block native text selection, focus steal, and middle-click autoscroll
    event.preventDefault();
    event.stopPropagation();
    host.setPointerCapture(pointerId);
    // A middle press ends in auxclick, not click.
    clicker = event.button === 0 ? pointerId : undefined;
  };
  const takeModifiers = (event: KeyboardEvent | PointerEvent) => {
    if (gesture?.kind === 'move' || gesture?.kind === 'resize') {
      gesture.free = event.ctrlKey || event.metaKey;
    }
    if (gesture?.kind === 'move') return true;
    if (gesture?.kind !== 'place' && gesture?.kind !== 'resize') return false;
    gesture.modifiers = modifiersOf(event);

    return true;
  };
  const owns = (event: PointerEvent) => gesture?.pointerId === event.pointerId;
  const onPointerMove = (event: PointerEvent) => {
    if (!gesture || !owns(event)) return;

    const previous = gesture.pointer;

    takeModifiers(event);

    gesture.pointer = { x: event.clientX, y: event.clientY };
    if (gesture.kind === 'pen') {
      extendPen(gesture, event);
      drawPen(gesture);
    } else if (gesture.kind === 'erase') {
      erase(previous, gesture.pointer);
    } else if (gesture.kind === 'pan') {
      const { camera } = core.state();
      const { pointer } = gesture;

      core.setCamera({
        ...camera,
        x: camera.x - (pointer.x - previous.x) / camera.zoom,
        y: camera.y - (pointer.y - previous.y) / camera.zoom,
      });
    } else {
      follow();
    }
  };
  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerId === clicker) {
      clicker = undefined;
      swallowClick = true;
    }
    if (!owns(event)) return;
    if (gesture?.kind === 'erase') {
      const previous = gesture.pointer;

      gesture.pointer = { x: event.clientX, y: event.clientY };
      erase(previous, gesture.pointer);
    } else if (gesture?.kind === 'place') {
      takeModifiers(event);
      gesture.pointer = { x: event.clientX, y: event.clientY };
      follow();
    } else if (gesture?.kind === 'resize') {
      const nextPointer = { x: event.clientX, y: event.clientY };

      core.measure();

      const after = core.boardPointAt(nextPointer);
      const modifiersChanged =
        gesture.free !== (event.ctrlKey || event.metaKey) ||
        gesture.modifiers.center !== event.altKey ||
        gesture.modifiers.keepRatio !== event.shiftKey;

      if (
        modifiersChanged ||
        after.x !== gesture.lastAt.x ||
        after.y !== gesture.lastAt.y ||
        (gesture.textFit && gesture.left)
      ) {
        takeModifiers(event);
        gesture.pointer = nextPointer;
        follow();
      }
    }
    release();
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (event.pointerId === clicker) clicker = undefined;
    if (owns(event)) cancel();
  };
  const onLostPointerCapture = (event: PointerEvent) => {
    if (event.pointerId === clicker) clicker = undefined;
  };
  const onClick = (event: MouseEvent, rawTarget: EventTarget | null) => {
    const swallow = swallowClick;

    swallowClick = false;
    if (
      !swallow ||
      !event.detail ||
      !isDOMNode(rawTarget) ||
      !host.contains(rawTarget)
    ) {
      return;
    }
    // native-override: suppress the synthesized pointer click after a board-captured press so links inside shapes do not activate
    event.preventDefault();
    event.stopPropagation();
  };
  // Pointer capture sends the double click to the board, not the shape the
  // pointer is over, so it edits the shape the last press went down on.
  const onDoubleClick = (event: MouseEvent, rawTarget: EventTarget | null) => {
    if (
      event.button !== 0 ||
      !isDOMElement(rawTarget) ||
      !host.contains(rawTarget)
    ) {
      return;
    }
    if (
      rawTarget.closest(
        '[data-board-toolbar], [data-board-handle], [data-editor-root-chrome-ignore]'
      )
    ) {
      return;
    }

    const shape = pressed;

    if (shape) {
      if (
        !shape.takesText ||
        core.shapeLocked(shape.key) ||
        core.editedShape()?.key === shape.key
      ) {
        return;
      }
      // native-override: double-clicking an unedited text shape enters edit mode without native word selection clobbering the caret
      event.preventDefault();
      event.stopPropagation();
      core.edit(shape.key);

      return;
    }

    if (
      !core.writable() ||
      lastPress === 'blocked' ||
      spaceHeld() ||
      core.state().tool !== 'select' ||
      core.editedShape() !== null ||
      boardTypesOf(core.editor).text() === undefined
    ) {
      return;
    }

    core.measure();

    const at = core.boardPointAt({ x: event.clientX, y: event.clientY });

    if (
      buttonOwnsPress(rawTarget) ||
      pressTargetAt(rawTarget, at, false).shape
    ) {
      return;
    }
    // native-override: double-clicking empty canvas creates and focuses free text without native word selection in nearby DOM
    event.preventDefault();
    event.stopPropagation();

    const { height, width } = BOARD_PLACE_SIZE.text;

    core.place(
      'text',
      { height, width, x: at.x, y: at.y - height / 2 },
      { autoSize: true, ephemeral: true, style: core.state().nextStyle }
    );
  };
  const onModifierKey = (event: KeyboardEvent) => {
    if (MODIFIER_KEYS.has(event.key) && takeModifiers(event)) follow();
  };

  host.addEventListener('pointerdown', onPointerDown, true);
  host.addEventListener('pointermove', onPointerMove);
  host.addEventListener('pointerup', onPointerUp);
  host.addEventListener('pointercancel', onPointerCancel);
  host.addEventListener('lostpointercapture', onLostPointerCapture);

  return {
    detach: () => {
      cancel();
      host.removeEventListener('pointerdown', onPointerDown, true);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerup', onPointerUp);
      host.removeEventListener('pointercancel', onPointerCancel);
      host.removeEventListener('lostpointercapture', onLostPointerCapture);
    },
    /** Redraw the gesture's preview after the camera or the shapes moved. */
    follow,
    onClick,
    onDoubleClick,
    onModifierKey,
    /** End a gesture that would write once the view or target can no longer write. */
    refuseWrites: () => {
      if (!gesture || gesture.kind === 'pan' || gesture.kind === 'box') return;
      if (!core.writable()) {
        cancel();
        return;
      }
      if (gesture.kind === 'resize') {
        const layout = index.byId(gesture.id);

        if (!layout || !core.shapeWritable(layout.key)) cancel();
      } else if (gesture.kind === 'move' && !gesture.copy) {
        const blocked = [...gesture.carried].some((id) => {
          const layout = index.byId(id);

          return !!layout && !core.shapeWritable(layout.key);
        });

        if (blocked) cancel();
      } else if (gesture.kind === 'erase') {
        core.pruneErasing((id) => {
          const layout = index.byId(id);

          return !!layout && core.shapeWritable(layout.key);
        });
      }
    },
  };
};
