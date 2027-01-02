import type { BoardPlace } from '..';
import type { NodeKey } from '../../core';
import { type SnapGuide, PenTrack, simulatedPressure } from '../../spatial';
import type { BoardShapeLayout } from '../boardIndex.internal';
import { boardStrokePen, drawStroke } from '../boardStroke.internal';
import { boardTypesOf } from '../boardTypes.internal';
import {
  type BoardBox,
  CORNERS_CLOCKWISE,
  draggedBox,
  snapMove,
  snapResize,
  holds,
  resized,
  sameBox,
  spanOf,
  unionOf,
} from '../lib/boardBounds.internal';
import { arrowEndOn, BOARD_PLACE_SIZE } from '../lib/boardPick.internal';
import {
  applyResizePreview,
  drawGuides,
  elementOf,
  hostOf,
  placeElement,
  previewArrowLine,
  previewCopy,
  previewGuides,
  previewPlaceOutline,
  previewSelectBox,
  previewStroke,
  resizeBoxes,
  restoreResizeElement,
} from './boardPreview.internal';
import type { BoardViewCore } from './boardViewTypes.internal';
import { activeElementOf } from './boardVoice.internal';
import {
  isDOMElement,
  listen,
  isDOMNode,
  SHAPES_EDITABLE,
} from './boardWindow.internal';

type StateNode = {
  kind: 'box' | 'move' | 'resize' | 'pan' | 'pen' | 'erase' | 'arrow' | 'place';
  move?: (event: PointerEvent, previous: BoardPlace) => void;
  follow?: () => void;
  finish?: () => void;
  exit?: () => void;
  writable?: () => boolean;
};

const client = ({ clientX: x, clientY: y }: PointerEvent) => ({ x, y });
const dragged = (a: BoardPlace, b: BoardPlace) =>
  Math.hypot(a.x - b.x, a.y - b.y) >= 8;
const modifiersOf = (e: PointerEvent | KeyboardEvent) => ({
  center: e.altKey,
  keepRatio: e.shiftKey,
});
const pressure = (e: PointerEvent, fallback: number) =>
  e.pointerType === 'pen' ? Math.max(0, Math.min(1, e.pressure)) : fallback;
function penStroke(
  core: BoardViewCore,
  event: PointerEvent,
  start: BoardPlace,
  path: SVGPathElement
): StateNode {
  const style = core.penStyle();
  const width = style.strokeWidth ?? 'm';
  const { size } = boardStrokePen(width);
  const track = new PenTrack();
  track.push([start.x, start.y, pressure(event, 0.5)]);
  const paint = () =>
    path.setAttribute('d', drawStroke(track.points(), width, false));
  paint();
  let straight: ReturnType<typeof track.mark> | undefined;
  let heading: number | undefined;
  function extend(e: PointerEvent) {
    if (!e.shiftKey) {
      straight = undefined;
      heading = undefined;
      const batch = e.getCoalescedEvents?.();
      for (const sample of batch?.length ? batch : [e]) {
        const { last } = track;
        if (!last) continue;
        const { x, y } = core.boardPointAt(client(sample));
        const distance = Math.hypot(x - last[0], y - last[1]);
        if (!distance) continue;
        track.push([
          x,
          y,
          pressure(sample, simulatedPressure(last[2], distance, size)),
        ]);
      }
      return;
    }
    straight ??= track.mark();
    const anchor = straight.last;
    if (!anchor) return;
    const at = core.boardPointAt(client(e));
    const dx = at.x - anchor[0];
    const dy = at.y - anchor[1];
    if (heading === undefined) {
      if (Math.hypot(dx, dy) * core.state().camera.zoom < 16) return;
      const step = Math.PI / 4;
      heading = Math.round(Math.atan2(dy, dx) / step) * step;
    }
    const x = Math.cos(heading);
    const y = Math.sin(heading);
    const length = Math.max(0, dx * x + dy * y);
    const steps = Math.ceil(length / Math.max(3, size / 2));
    track.rewind(straight);
    for (let i = 1; i <= steps; i++) {
      const d = (length * i) / steps;
      track.push([
        anchor[0] + x * d,
        anchor[1] + y * d,
        pressure(e, anchor[2]),
      ]);
    }
  }
  return {
    kind: 'pen',
    move(e) {
      extend(e);
      paint();
    },
    exit: () => path.ownerSVGElement?.remove(),
    finish: () => core.stroke(track.points(), style),
  };
}
const NOTHING = new Set<string>();
export const attachBoardGestures = (
  host: HTMLElement,
  core: BoardViewCore,
  spaceHeld: () => boolean
) => {
  const { index } = core;
  const previewRank = () => index.entries().length + 1;

  let active: StateNode | null = null;
  let pointerId: number | undefined;
  let pointer: BoardPlace;
  let modifiers = { center: false, keepRatio: false };
  let free = false;
  let leave: (() => void) | undefined;
  let clicker: number | undefined;
  let swallow: number | undefined;
  let pressed: BoardShapeLayout | undefined;
  let lastPress: 'blocked' | 'empty' | 'shape' | undefined;
  const writable = (id: string) => {
    const shape = index.byId(id);
    return !!shape && core.shapeWritable(shape.key);
  };
  function exit(commit = false, releaseCapture = true) {
    const state = active;
    if (!state) return;
    active = null;
    const captured = pointerId;
    if (releaseCapture) pointerId = undefined;
    leave?.();
    leave = undefined;
    core.voice.release();
    try {
      if (commit) state.finish?.();
    } finally {
      state.exit?.();
      index.clearPreview();
      if (
        releaseCapture &&
        captured !== undefined &&
        host.hasPointerCapture?.(captured)
      ) {
        host.releasePointerCapture(captured);
      }
    }
  }
  function enter(next: StateNode) {
    const { kind } = next;
    const draws =
      kind === 'erase' ||
      kind === 'arrow' ||
      kind === 'pen' ||
      kind === 'place';
    leave = core.replaceInteraction({
      cancel: () => exit(false, false),
      kind: draws ? 'draw' : 'drag',
    });
    active = next;
    core.voice.hold(kind === 'box');
  }
  const atPointer = () => core.boardPointAt(pointer);
  const pan: StateNode = {
    kind: 'pan',
    move: (_, previous) => {
      const { camera } = core.state();
      core.setCamera({
        ...camera,
        x: camera.x - (pointer.x - previous.x) / camera.zoom,
        y: camera.y - (pointer.y - previous.y) / camera.zoom,
      });
    },
  };
  const erase = (from: BoardPlace) =>
    core.markErasing(
      core.shapesAlong(core.boardPointAt(from), atPointer()).filter(writable)
    );
  const arrowEndAt = (at: BoardPlace) => arrowEndOn(at, core.shapeAt(at));
  const heldBox = (ids: Iterable<string>, includeArrows = false) =>
    unionOf(
      [...ids].flatMap((id) => {
        const layout = index.byId(id);

        return layout && (includeArrows || layout.kind !== 'arrow')
          ? [layout.box]
          : [];
      })
    );

  const pick = (keys: readonly NodeKey[]) => {
    if (keys.length > 0) core.select(keys);
    else core.deselectOnBoard();
    core.voice.hold(true);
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
    if (active) return;
    pressed = undefined;
    lastPress = 'blocked';
    swallow = undefined;
    const { button, target } = event;
    if (
      (button !== 0 && button !== 1) ||
      !isDOMElement(target) ||
      target.closest('[data-board-toolbar], [data-editor-root-chrome-ignore]')
    ) {
      return;
    }
    core.measure();
    const { tool, nextStyle: style } = core.state();
    const press = client(event);
    pointer = press;
    modifiers = modifiersOf(event);
    free = event.ctrlKey || event.metaKey;
    const at = atPointer();
    const name = target.closest<HTMLElement>('[data-board-handle]')?.dataset
      .boardHandle;
    const handle = CORNERS_CLOCKWISE.find((c) => c === name);
    const { element, shape } = pressTargetAt(target, at, !!handle);
    const selecting = tool === 'select';
    const spacePan = !(core.writable() && core.editedShape()) && spaceHeld();
    if (selecting && button === 0 && !spacePan && buttonOwnsPress(target)) {
      return;
    }
    if (
      !button &&
      !spacePan &&
      !handle &&
      (selecting || tool === 'text') &&
      shape &&
      core.editedShape()?.key === shape.key
    ) {
      pressed = shape;
      lastPress = 'shape';
      const edge = element && nonTextEdgeInEditedShape(element, event);
      if (edge) {
        // native-override: keep the caret in the edited shape when its padding is pressed
        event.preventDefault();
        event.stopPropagation();
        core.edit(shape.key, edge);
      }
      return;
    }
    const layer = core.zoomLayer();
    const rank = previewRank();
    const field = (except: ReadonlySet<string>) => ({
      boxesIn: (area: BoardBox) => index.snapTargets(area, except),
      view: core.viewBox(),
      zoom: core.state().camera.zoom,
    });
    let moved = false;
    const started = () => {
      moved ||= dragged(press, pointer);
      return moved;
    };
    if (button === 1 || tool === 'hand' || spacePan) {
      if (tool === 'hand' && !inOwnText(activeElementOf(host))) {
        core.focusBoard();
      }
      enter(pan);
    } else if (selecting && element && shape && handle) {
      if (!core.shapeWritable(shape.key)) return;
      core.focusBoard();
      const { id, keepsRatio } = shape;
      const grow = index.placementOf(id)?.grow ?? 'none';
      const textFit = grow !== 'none';
      if (textFit) core.syncTextSize(id);
      const start = index.byId(id)?.box ?? shape.box;
      const lines = previewGuides(layer, rank);
      const except = new Set([id]);
      let placed = start;
      const restore = () => restoreResizeElement(index, id, element);
      enter({
        kind: 'resize',
        writable: () => writable(id),
        follow: () => {
          const p = atPointer();
          const dx = p.x - at.x;
          const dy = p.y - at.y;
          const { zoom } = core.state().camera;
          if (!started() || (Math.abs(dx) <= 1e-6 && Math.abs(dy) <= 1e-6)) {
            placed = start;
            drawGuides(lines, [], zoom);
            restore();
            index.clearPreview();
            return;
          }
          const mods = keepsRatio
            ? { ...modifiers, keepRatio: true }
            : modifiers;
          const measure = (box: BoardBox) =>
            resizeBoxes(element, grow, box, start, handle, zoom, mods.center);
          let boxes = measure(resized(start, handle, dx, dy, mods));
          let guides: readonly SnapGuide[] = [];
          if (!free) {
            const solve = (lockY: boolean) => {
              const snap = snapResize(
                start,
                handle,
                { x: dx, y: dy },
                mods,
                field(except),
                {
                  lockY,
                  drawnBox: textFit ? (box) => measure(box).drawn : undefined,
                }
              );
              return { ...measure(snap.rect), guides: snap.guides };
            };
            const locked = boxes.drawn.height > boxes.placed.height;
            let result = solve(locked);
            if (locked !== result.drawn.height > result.placed.height) {
              const other = solve(!locked);
              if (!locked || other.drawn.height <= other.placed.height) {
                result = other;
              }
            }
            boxes = result;
            ({ guides } = result);
          }
          ({ placed } = boxes);
          drawGuides(lines, guides, zoom);
          if (sameBox(placed, start)) {
            restore();
            index.clearPreview();
          } else applyResizePreview(index, id, placed, boxes.drawn, element);
        },
        finish: () => {
          if (!sameBox(placed, start)) {
            core.resize(id, placed);
          }
        },
        exit: () => {
          lines.remove();
          restore();
        },
      });
    } else if (selecting && element && shape) {
      pressed = shape;
      lastPress = 'shape';
      const selected = core.selectedShapes();
      const held = selected.some((s) => s.key === shape.key);
      let moving = held ? selected : [shape];
      if (event.shiftKey) {
        moving = held ? [] : [...selected, shape];
        core.toggleSelected(shape.key);
      } else if (held) core.focusBoard();
      else core.select([shape.key]);
      const ids = moving.map((s) => s.id);
      const carried = index.withFrameMembers(ids);
      const { altKey: copy } = event;
      const canMove = () =>
        copy ||
        !core.hasLocks() ||
        [...carried].every((id) => !index.byId(id) || writable(id));
      if (ids.length && core.writable() && canMove()) {
        const elements = [
          ...host.querySelectorAll<HTMLElement>('[data-board-shape]'),
        ].filter((el) => carried.has(el.dataset.boardShape ?? ''));
        const ghosts = copy
          ? elements.map((el) => previewCopy(el, layer, rank))
          : elements
              .filter(
                (el) =>
                  index.byId(el.dataset.boardShape ?? '')?.kind !== 'arrow'
              )
              .map(hostOf);
        const copied = copy ? heldBox(ids) : null;
        const lines = previewGuides(layer, rank);
        let delta = { x: 0, y: 0 };
        const shift = (box: BoardBox) => ({
          ...box,
          x: box.x + delta.x,
          y: box.y + delta.y,
        });
        enter({
          kind: 'move',
          writable: canMove,
          follow: () => {
            const p = atPointer();
            const raw = started()
              ? { x: p.x - at.x, y: p.y - at.y }
              : { x: 0, y: 0 };
            const group = copy ? copied : heldBox(ids);
            const result =
              moved && !free && group
                ? snapMove(group, raw, field(copy ? NOTHING : carried))
                : { delta: raw, guides: [] };
            ({ delta } = result);
            drawGuides(lines, result.guides, core.state().camera.zoom);
            for (const el of ghosts) {
              el.style.translate = `${delta.x}px ${delta.y}px`;
            }
            if (!copy) {
              index.previewArrows(
                [...carried],
                (id) => {
                  const box = carried.has(id) ? index.byId(id)?.box : undefined;
                  return box && shift(box);
                },
                delta
              );
            }
          },
          finish: () => {
            if (!moved) return;
            if (copy) {
              const box = heldBox(carried, true);
              const slice = core.slice(ids);
              if (slice && box) core.land(slice, shift(box));
            } else if (delta.x || delta.y) {
              core.move(ids, delta);
            }
          },
          exit: () => {
            lines.remove();
            for (const el of ghosts) {
              if (copy) el.remove();
              else el.style.translate = '';
            }
          },
        });
      }
    } else if (selecting) {
      if (!handle) lastPress = 'empty';
      if (event.pointerType === 'touch') {
        core.deselectOnBoard();
        enter(pan);
      } else {
        const base = event.shiftKey
          ? core.selectedShapes().map((s) => s.key)
          : [];
        pick(base);
        const outline = previewSelectBox(layer, at, rank);
        enter({
          kind: 'box',
          exit: () => outline.remove(),
          follow: () => {
            const span = spanOf({ start: at, end: atPointer() });
            const keys = new Set(base.filter((key) => index.layout(key)));
            placeElement(outline, span);
            for (const key of index.search(span)) {
              const layout = index.layout(key);
              if (layout && holds(span, layout.box)) keys.add(key);
            }
            const selected = core.selectedShapes();
            if (
              keys.size !== selected.length ||
              selected.some((s) => !keys.has(s.key))
            ) {
              pick([...keys]);
            }
          },
        });
      }
    } else if (!core.writable()) return;
    else if (tool === 'pen') {
      core.deselectOnBoard();
      enter(
        penStroke(core, event, at, previewStroke(layer, rank, core.penStyle()))
      );
    } else if (tool === 'eraser') {
      core.deselectOnBoard();
      erase(press);
      enter({
        kind: 'erase',
        move: (_, prev) => erase(prev),
        exit: () => core.clearErasing(),
        finish: () => {
          index.update();
          const ids = core
            .clearErasing()
            .filter((id) => writable(id) && index.byId(id)?.kind !== 'frame');
          if (ids.length) core.remove(ids);
        },
      });
    } else if (tool === 'arrow') {
      const start = arrowEndAt(at);
      const line = previewArrowLine(layer, at, rank);
      enter({
        kind: 'arrow',
        exit: () => line.ownerSVGElement?.remove(),
        follow: () => {
          const p = atPointer();
          line.setAttribute('x2', String(p.x));
          line.setAttribute('y2', String(p.y));
        },
        finish: () => {
          if (!dragged(press, pointer)) return;
          const end = arrowEndAt(atPointer());
          core.arrow(start, end, style);
        },
      });
    } else {
      const outline = previewPlaceOutline(layer, at, rank, tool, style.geo);
      const rect = () => draggedBox(at, atPointer(), modifiers);
      enter({
        kind: 'place',
        exit: () => outline.remove(),
        follow: () =>
          placeElement(
            outline,
            dragged(press, pointer) ? rect() : { ...at, width: 0, height: 0 }
          ),
        finish: () => {
          const { width, height } = BOARD_PLACE_SIZE[tool];
          const p = atPointer();
          const drag = dragged(press, pointer);
          const box = drag
            ? rect()
            : {
                x: tool === 'text' ? p.x : p.x - width / 2,
                y: p.y - height / 2,
                width,
                height,
              };
          core.place(tool, box, {
            style,
            ...(tool === 'text' ? { autoSize: !drag, ephemeral: !drag } : {}),
          });
        },
      });
    }
    ({ pointerId } = event);
    clicker = button === 0 ? pointerId : undefined;
    // native-override: capture the gesture before the browser selects text or starts middle-button scrolling
    event.preventDefault();
    event.stopPropagation();
    host.setPointerCapture(pointerId);
  };

  function route(event: PointerEvent) {
    const up = event.type === 'pointerup';
    if (up && event.pointerId === clicker) swallow = clicker;
    if (
      event.pointerId !== pointerId ||
      (event.type === 'lostpointercapture' && event.target !== host)
    ) {
      return;
    }
    if (event.type === 'pointercancel' || event.type === 'lostpointercapture') {
      exit();
      pointerId = undefined;
      clicker = undefined;
      return;
    }
    const node = active;
    if (!node) {
      if (up) {
        if (host.hasPointerCapture?.(event.pointerId)) {
          host.releasePointerCapture(event.pointerId);
        }
        pointerId = undefined;
        clicker = undefined;
      }
      return;
    }
    const previous = pointer;
    pointer = client(event);
    modifiers = modifiersOf(event);
    free = event.ctrlKey || event.metaKey;
    if (
      !up ||
      node.kind === 'erase' ||
      node.kind === 'place' ||
      node.kind === 'resize'
    ) {
      if (up && node.kind === 'resize') core.measure();
      node.move?.(event, previous);
      node.follow?.();
    }
    if (up && node === active) exit(true);
  }

  const onClick = (event: MouseEvent, target: EventTarget | null) => {
    if (
      swallow === undefined ||
      !event.detail ||
      !isDOMNode(target) ||
      !host.contains(target)
    ) {
      return;
    }
    if ('pointerId' in event && event.pointerId !== swallow) return;
    swallow = undefined;
    // native-override: a captured drag must not activate a link in its shape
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

  const events = [
    'pointermove',
    'pointerup',
    'pointercancel',
    'lostpointercapture',
  ] as const;
  const down = listen(host, 'pointerdown', onPointerDown, true);
  const stop = listen(host, events, route);
  return {
    onClick,
    onDoubleClick,
    follow: () => active?.follow?.(),
    onModifierKey: (event: KeyboardEvent) => {
      if (!['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) return;
      modifiers = modifiersOf(event);
      free = event.ctrlKey || event.metaKey;
      active?.follow?.();
    },
    refuseWrites: () => {
      if (!active || active.kind === 'pan' || active.kind === 'box') return;
      if (!core.writable() || active.writable?.() === false) exit();
      else if (active.kind === 'erase') core.pruneErasing(writable);
    },
    detach: () => {
      exit();
      down();
      stop();
    },
  };
};
