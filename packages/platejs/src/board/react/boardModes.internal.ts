import type {
  BoardArrowEnd,
  BoardArrowSide,
  BoardMemberEntry,
  BoardPlace,
} from '..';
import type { BoardShapeLayout } from '../boardIndex.internal';
import {
  CORNERS_CLOCKWISE,
  centerOf,
  resized,
  sameBox,
  type BoardBox,
  type BoardCorner,
} from '../lib/boardBounds.internal';
import { anchorIn } from '../lib/boardPick.internal';
import {
  applyResizePreview,
  elementOf,
  previewArrowLine,
  previewArrowMark,
  resizeBoxes,
  restoreResizeElement,
} from './boardPreview.internal';
import type { BoardViewCore } from './boardViewTypes.internal';

const clean = (n: number) =>
  Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : n;
const bottom = (box: BoardBox) => box.y + box.height;
const right = (box: BoardBox) => box.x + box.width;

export function attachBoardResize(host: HTMLElement, core: BoardViewCore) {
  const { index, voice } = core;
  let active: ReturnType<typeof begin> | undefined;
  function begin(shape: BoardShapeLayout) {
    const { id } = shape;
    if (index.placementOf(id)?.grow !== 'none') core.syncTextSize(id);
    const element = () => elementOf(host, id);
    let corner: BoardCorner = 'bottomRight';
    let top = 0;
    let left = 0;
    let bottomOffset = 0;
    let rightOffset = 0;
    let anchor = 0;
    const mark = () =>
      element()?.setAttribute('data-board-resize-corner', corner);
    const reset = () => {
      top = 0;
      left = 0;
      bottomOffset = 0;
      rightOffset = 0;
      anchor = 0;
      restoreResizeElement(index, id, element());
      if (index.isPreviewing(id)) index.clearPreview();
    };
    function show(by?: BoardPlace) {
      const layout = index.byId(id);
      if (
        !layout ||
        layout.kind === 'arrow' ||
        !core.shapeWritable(layout.key)
      ) {
        return undefined;
      }
      const { box, keepsRatio: keepRatio } = layout;
      const modifiers = { center: false, keepRatio };
      const held =
        top || left || bottomOffset || rightOffset
          ? resized(
              {
                x: box.x + left,
                y: box.y + top,
                width: box.width - left + rightOffset,
                height: box.height - top + bottomOffset,
              },
              corner,
              0,
              0,
              modifiers
            )
          : box;
      const dragged = by ? resized(held, corner, by.x, by.y, modifiers) : held;
      if (by && sameBox(dragged, held)) {
        return { box, placed: held, drawn: held };
      }
      const el = element();
      const grow = index.placementOf(id)?.grow ?? 'none';
      const { placed, drawn } = resizeBoxes(
        by || !sameBox(dragged, box) ? el : null,
        grow,
        dragged,
        box,
        corner,
        core.state().camera.zoom,
        false,
        anchor
      );
      if (sameBox(placed, box)) {
        if (index.isPreviewing(id) || !sameBox(dragged, box)) reset();
        return { box, placed: box, drawn: box };
      }
      top = clean(placed.y - box.y);
      left = clean(placed.x - box.x);
      rightOffset = clean(right(placed) - right(box));
      bottomOffset = clean(bottom(placed) - bottom(box));
      applyResizePreview(index, id, placed, drawn, el);
      return { box, placed, drawn };
    }
    function announce({ height, width }: BoardBox) {
      voice.resize({ corner, height, width });
    }
    core.replaceInteraction({
      kind: 'resize',
      shape: () => id,
      corner: () => corner,
      follow: () => {
        if (!show()) core.cancelInteraction();
      },
      cancel: () => {
        active = undefined;
        element()?.removeAttribute('data-board-resize-corner');
        reset();
        voice.repeatSelection();
      },
    });
    mark();
    const { height, width } = index.byId(id)?.box ?? shape.box;
    voice.resizing(shape.key, { corner, height, width });
    return {
      finish() {
        const done = show();
        if (done && !sameBox(done.box, done.placed)) {
          core.resize(id, done.placed);
        }
        core.cancelInteraction();
      },
      turn(backward: boolean) {
        const shown = show();
        if (!shown) return;
        const i = CORNERS_CLOCKWISE.indexOf(corner);
        corner = CORNERS_CLOCKWISE[(i + (backward ? 3 : 1)) % 4];
        anchor = clean(bottom(shown.drawn) - bottom(shown.box));
        mark();
        announce(shown.placed);
      },
      move(by: BoardPlace) {
        const shown = show(by);
        if (shown) announce(shown.placed);
      },
    };
  }
  return {
    active: () => !!active,
    start: (shape: BoardShapeLayout) => {
      active = begin(shape);
    },
    move: (by: BoardPlace) => active?.move(by),
    turn: (backward: boolean) => active?.turn(backward),
    finish: () => active?.finish(),
  };
}
export function revealShape(core: BoardViewCore, layout: BoardShapeLayout) {
  if (!core.inView(layout)) {
    core.reveal([core.index.position(layout.key)]);
  }
}
export function attachBoardPicking(host: HTMLElement, core: BoardViewCore) {
  const { index, voice } = core;
  let id: string | undefined;
  const shape = () => (id ? index.byId(id) : undefined);
  const unmark = () => {
    if (id) elementOf(host, id)?.removeAttribute('data-board-cursor');
  };
  function moveTo(layout: BoardShapeLayout, kind: 'pick' | 'picking' = 'pick') {
    unmark();
    ({ id } = layout);
    elementOf(host, id)?.setAttribute('data-board-cursor', '');
    revealShape(core, layout);
    voice[kind](layout.key);
  }
  function sayAgain() {
    const layout = shape();
    if (layout) voice.pick(layout.key);
  }
  return {
    active: () => !!id,
    shape,
    moveTo,
    sayAgain,
    start() {
      const layout =
        core.selectedShapes()[0] ?? index.layout(index.entries()[0]?.key ?? '');
      if (!layout) return;
      core.replaceInteraction({
        kind: 'pick',
        cursor: () => id ?? '',
        follow: () => {
          if (!shape()) core.cancelInteraction();
        },
        cancel: () => {
          unmark();
          id = undefined;
          voice.repeatSelection();
        },
      });
      moveTo(layout, 'picking');
    },
    toggle() {
      const layout = shape();
      if (layout) core.toggleSelected(layout.key);
      sayAgain();
    },
  };
}
type Endpoint = { point: BoardPlace; end: BoardArrowEnd; box?: BoardBox };
function endpoint(point: BoardPlace, target?: BoardShapeLayout): Endpoint {
  if (!target) return { point, end: point };
  const { id: shape, box } = target;
  const rawAnchor = anchorIn(point, box);
  const anchor: readonly [number, number] = [
    Math.abs(rawAnchor[0] - 0.5) < 1e-9 ? 0.5 : rawAnchor[0],
    Math.abs(rawAnchor[1] - 0.5) < 1e-9 ? 0.5 : rawAnchor[1],
  ];
  return {
    point,
    box,
    end: {
      shape,
      anchor,
      x: box.x + anchor[0] * box.width,
      y: box.y + anchor[1] * box.height,
    },
  };
}
export function attachBoardConnect(core: BoardViewCore) {
  const { index, voice } = core;
  let active: ReturnType<typeof begin> | undefined;
  const bindable = (id: string) => {
    const layout = index.byId(id);
    return layout?.kind === 'arrow' ? undefined : layout;
  };
  const targetOf = (point?: Endpoint) =>
    point && 'shape' in point.end ? bindable(point.end.shape) : undefined;
  function follow(point?: Endpoint) {
    if (!point || !('shape' in point.end)) return point;
    const { anchor, shape } = point.end;
    const box = bindable(shape)?.box;
    if (!box) return undefined;
    if (point.box && sameBox(box, point.box)) return point;
    const next = {
      x: box.x + anchor[0] * box.width,
      y: box.y + anchor[1] * box.height,
    };
    return { point: next, box, end: { ...point.end, ...next } };
  }
  function begin(point: BoardPlace, from?: BoardShapeLayout) {
    let side: BoardArrowSide = from ? 'end' : 'start';
    const initial = from ?? core.shapeAt(point);
    const points: { start: Endpoint; end?: Endpoint } = {
      start: endpoint(point, initial),
    };
    const style = core.state().nextStyle;
    const line = previewArrowLine(
      core.zoomLayer(),
      point,
      index.entries().length + 1
    );
    const mark = previewArrowMark(line, point);
    const startShape = () => targetOf(points.start)?.id;
    const connecting = () =>
      voice.connecting(targetOf(points.start)?.key ?? null);
    function draw() {
      const a = points.start.point;
      const b = points.end?.point ?? a;
      mark.setAttribute('cx', String(a.x));
      mark.setAttribute('cy', String(a.y));
      line.setAttribute('x1', String(a.x));
      line.setAttribute('y1', String(a.y));
      line.setAttribute('x2', String(b.x));
      line.setAttribute('y2', String(b.y));
    }
    function sayPlaced() {
      const p = points[side];
      const target = targetOf(p);
      if (!p) connecting();
      else if ('anchor' in p.end && target) {
        voice.aim(target.key, p.end.anchor, side);
      } else voice.free(p.point, side);
    }
    core.replaceInteraction({
      kind: 'connect',
      startShape,
      cancel: () => {
        active = undefined;
        line.ownerSVGElement?.remove();
        voice.repeatSelection();
      },
      follow: () => {
        const start = follow(points.start);
        if (!start || !core.writable()) {
          core.cancelInteraction();
          return;
        }
        points.start = start;
        points.end = follow(points.end);
        draw();
      },
    });
    if (from) connecting();
    else voice.starting(point, initial?.key ?? null);
    const current = () => points[side] ?? points.start;
    const exclude = () => (side === 'end' ? startShape() : undefined);
    return {
      sayPlaced,
      aimFrom: () => targetOf(current()) ?? targetOf(points.start),
      exclude,
      searchFrom() {
        const p = current();
        return 'anchor' in p.end &&
          p.end.anchor.every((n) => Math.abs(n - 0.5) < 1e-9) &&
          p.box
          ? p.box
          : { ...p.point, width: 0, height: 0 };
      },
      place(at: BoardPlace, target?: BoardShapeLayout) {
        points[side] = endpoint(at, target ?? core.shapeAt(at, exclude()));
        draw();
        if (target) revealShape(core, target);
        sayPlaced();
      },
      point: () => current().point,
      finish() {
        const { start, end } = points;
        const lineEnds =
          end && index.resolveArrow({ start: start.end, end: end.end });
        if (
          side === 'start' ||
          !end ||
          !lineEnds ||
          Math.hypot(
            lineEnds.end.x - lineEnds.start.x,
            lineEnds.end.y - lineEnds.start.y
          ) < 1e-6
        ) {
          side = 'end';
          connecting();
        } else {
          core.cancelInteraction();
          core.arrow(start.end, end.end, style);
        }
      },
    };
  }
  const aimable = (entry: BoardMemberEntry) =>
    entry.kind === 'arrow' || entry.id === active?.exclude()
      ? undefined
      : index.layout(entry.key);
  return {
    active: () => !!active,
    aimAt: (shape: BoardShapeLayout) =>
      active?.place(centerOf(shape.box), shape),
    aimFrom: () => active?.aimFrom(),
    candidates: () => index.entries().flatMap((e) => aimable(e) ?? []),
    finish: () => active?.finish(),
    move(by: BoardPlace) {
      if (!active) return;
      const { x, y } = active.point();
      active.place({ x: x + by.x, y: y + by.y });
    },
    sayPlaced: () => active?.sayPlaced(),
    searchFrom: () => active?.searchFrom(),
    start: (shape: BoardShapeLayout) => {
      active = begin(centerOf(shape.box), shape);
    },
    startFree() {
      const { x, y } = core.viewCenter();
      active = begin({ x: Math.round(x), y: Math.round(y) });
    },
  };
}
