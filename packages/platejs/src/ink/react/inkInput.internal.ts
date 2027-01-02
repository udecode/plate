import { inkRemove } from '..';
import { historyOf } from '../../core';
import { focusEditor, isComposingKeyEvent } from '../../dom';
import type { InkXY } from '../lib/inkGeometry.internal';
import { isInkHighlighter } from '../lib/inkPen.internal';
import type { InkTool } from '../types';
import { moveMarks } from './inkAnchor.internal';
import {
  type createInkLaser,
  type InkGesture,
  type InkStage,
  pickedOf,
  startErase,
  startLasso,
  startStroke,
} from './inkGestures.internal';
import {
  activeHosts,
  capturePointer,
  frameOf,
  listen,
  pointIn,
} from './inkPage.internal';
import { type InkPlaced, placedBounds, svgElement } from './inkPaint.internal';
import {
  inkSetPicked,
  inkSetTool,
  inkStateOf,
  inkToggleLastTool,
  toolOf,
} from './inkState.internal';

const LINES = [
  { stroke: 'rgba(255,255,255,.92)', 'stroke-width': 2.5 },
  { stroke: 'rgba(17,17,17,.7)', 'stroke-width': 1 },
];
const lookOf = (tool: Exclude<InkTool, { type: 'lasso' }>) => {
  if (tool.type === 'erase') {
    const color = 'rgba(128,128,128,.08)';
    return { color, kind: 'eraser', size: Math.max(tool.size, 12) };
  }
  if (tool.type === 'laser') {
    return { color: tool.color ?? '#ef4444', kind: 'pen', size: 10 };
  }
  const { color, size } = tool.brush;
  const kind = isInkHighlighter(tool.brush) ? 'highlighter' : 'pen';
  return { color, kind, size: Math.max(size, 7) };
};
export const createInkCursor = (layer: HTMLElement) => {
  let svg: SVGSVGElement | null = null;
  return {
    hide: () => {
      if (svg) svg.style.opacity = '0';
    },
    moveTo: ([x, y]: InkXY) => {
      if (!svg) return;
      svg.style.opacity = '1';
      svg.style.transform = `translate(${x}px,${y}px)`;
    },
    show: (tool: InkTool | null) => {
      svg?.remove();
      svg = null;
      if (!tool || tool.type === 'lasso') return;
      const { color, kind, size } = lookOf(tool);
      const half = Math.ceil(size / 2 + 5);
      const across = Math.max(6, Math.round(size * 0.45));
      svg = svgElement(layer, 'svg', {
        'aria-hidden': true,
        'data-ink-brush-cursor': kind,
        'data-size': Math.round(size),
        height: 2 * half,
        style: `margin:${-half}px`,
        viewBox: `${-half} ${-half} ${2 * half} ${2 * half}`,
        width: 2 * half,
      });
      for (const line of LINES) {
        svgElement(svg, 'rect', {
          ...line,
          fill: line === LINES[0] && kind !== 'pen' ? color : 'none',
          'fill-opacity': tool.type === 'draw' ? tool.brush.opacity : null,
          height: size,
          rx: kind === 'highlighter' ? 2 : size / 2,
          width: kind === 'highlighter' ? across : size,
          x: kind === 'highlighter' ? -across / 2 : -size / 2,
          y: -size / 2,
        });
        if (kind === 'eraser') {
          svgElement(svg, 'path', { ...line, d: 'M-3 0H3M0-3V3' });
        }
      }
      if (kind === 'pen') {
        const r = Math.min(2.2, Math.max(1.2, size * 0.22));
        svgElement(svg, 'circle', { fill: color, r });
      }
    },
  };
};
type InkCursor = ReturnType<typeof createInkCursor>;
const TAP_MS = 350;
const TAP_SLACK = 16;
const isEraserEnd = ({ button, buttons, pointerType }: PointerEvent) =>
  pointerType === 'pen' && (button === 5 || (buttons & 32) !== 0);
const isBarrelPress = ({ button, buttons, pointerType }: PointerEvent) =>
  pointerType === 'pen' && (button === 2 || (buttons & 2) !== 0);
/** iOS says of each touch whether it is the pen. */
const isStylus = (touch: Touch) =>
  (touch as Touch & { touchType?: string }).touchType === 'stylus';
export const createInkRouter = (
  stage: InkStage,
  cursor: InkCursor,
  ring: SVGCircleElement,
  laser: ReturnType<typeof createInkLaser>
) => {
  const { announce, host } = stage;
  const { editor, layer } = host;
  const page = layer.ownerDocument;
  let held: Readonly<{
    gesture: InkGesture;
    id: number;
    isEraserEnd: boolean;
    isStroke: boolean;
    type: string;
  }> | null = null;
  let barrelAt = Number.NEGATIVE_INFINITY;
  let taps: {
    readonly at: number;
    readonly fingers: Map<number, Touch>;
    isOff: boolean;
  } | null = null;
  const cancel = () => {
    const last = held;
    held = null;
    last?.gesture.cancel();
    cursor.hide();
  };
  const cancelTouch = () => {
    if (held?.type === 'touch') cancel();
  };
  /** A control under the layer that still takes presses, such as an answer to a suggestion. */
  const controlUnder = ({ clientX, clientY }: PointerEvent) => {
    const control = page
      .elementsFromPoint(clientX, clientY)
      .find((element) => !layer.contains(element))
      ?.closest<HTMLElement>('[data-ink-passthrough]');
    const isOff = control?.matches(':disabled,[aria-disabled="true"]');
    return isOff ? null : control;
  };
  const press = (event: PointerEvent, control: HTMLElement) => {
    // native-override: a press on a control under the layer neither draws nor takes the focus
    event.preventDefault();
    const again = new PointerEvent('pointerdown', event);
    if (control.dispatchEvent(again)) control.click();
  };
  const isOnTool = ({ target }: PointerEvent) =>
    target instanceof Element &&
    target.closest('[data-ink-ruler],[data-ink-selection-box]') !== null;
  const end = (event: PointerEvent) => {
    if (held?.id !== event.pointerId) return;
    const { gesture } = held;
    held = null;
    gesture.end(event, frameOf(layer));
    if (event.pointerType === 'mouse' && !layer.contains(page.activeElement)) {
      layer.focus({ preventScroll: true });
    }
  };
  const start = (event: PointerEvent) => {
    const { button, pointerId, pointerType } = event;
    const tool = toolOf(editor);
    if (pointerType === 'pen') cancelTouch();
    if (!tool || held || event.defaultPrevented) return;
    const isErasing = isEraserEnd(event);
    const isBarrel = !isErasing && isBarrelPress(event);
    const isDrawing =
      !isErasing &&
      !isBarrel &&
      button === 0 &&
      (pointerType !== 'touch' || inkStateOf(editor).get('fingerDraws'));
    if (isOnTool(event)) cursor.hide();
    if (isOnTool(event) || !(isErasing || isBarrel || isDrawing)) return;
    if (isBarrel && event.timeStamp - barrelAt <= TAP_MS) {
      barrelAt = Number.NEGATIVE_INFINITY;
      // native-override: two presses of the pen's button switch tools without a context menu
      event.preventDefault();
      if (inkToggleLastTool(editor)) announce('Switched ink tool');
      return;
    }
    if (isBarrel) barrelAt = event.timeStamp;
    const control = isDrawing ? controlUnder(event) : null;
    if (control) {
      cursor.hide();
      press(event, control);
      return;
    }
    // native-override: a tool neither selects text nor drags it
    event.preventDefault();
    activeHosts.set(page, host);
    capturePointer(layer, pointerId);
    const frame = frameOf(layer);
    const own = isDrawing ? tool : null;
    const isEraser = isErasing || own?.type === 'erase';
    const hasRing = isErasing || pointerType === 'touch';
    const gesture = isEraser
      ? startErase(stage, tool, event, frame, hasRing ? ring : null)
      : own?.type === 'draw'
        ? startStroke(stage, own, event)
        : own?.type === 'laser'
          ? laser(own, event, frame)
          : startLasso(stage, event, frame);
    held = {
      gesture,
      id: pointerId,
      isEraserEnd: isErasing,
      isStroke: own?.type === 'draw',
      type: pointerType,
    };
  };
  const move = (event: PointerEvent) => {
    if (!toolOf(editor)) return;
    const own = held?.id === event.pointerId ? held : null;
    const isAway =
      event.pointerType === 'touch' ||
      isEraserEnd(event) ||
      (own ? own.isEraserEnd : isOnTool(event) || controlUnder(event));
    const frame = frameOf(layer);
    // The pointer went up where the page could not see it.
    if (own && event.buttons === 0 && !own.isStroke) cancel();
    else own?.gesture.move(event, frame);
    if (isAway) cursor.hide();
    else cursor.moveTo(pointIn(frame, event));
  };
  const fingersOf = (touches: TouchList) =>
    [...touches].filter((touch) => !isStylus(touch));
  const holdStill = (event: TouchEvent) => {
    const isDrawing =
      [...event.touches].some(isStylus) ||
      (event.touches.length < 2 && inkStateOf(editor).get('fingerDraws'));
    // native-override: a stroke neither scrolls nor opens a callout
    if (event.cancelable && isDrawing) event.preventDefault();
  };
  const stops = [
    listen(
      layer,
      {
        touchmove: (event) => {
          if (!toolOf(editor)) return;
          holdStill(event);
          for (const { clientX, clientY, identifier } of event.changedTouches) {
            const from = taps?.fingers.get(identifier);
            const [dx, dy] = from
              ? [clientX - from.clientX, clientY - from.clientY]
              : [0, 0];
            if (taps && Math.hypot(dx, dy) > TAP_SLACK) taps.isOff = true;
          }
        },
        touchstart: (event) => {
          const fingers = fingersOf(event.touches);
          if (!toolOf(editor)) return;
          if (fingers.length > 1) cancelTouch();
          holdStill(event);
          if (fingers.length === 0) return;
          taps ??= { at: event.timeStamp, fingers: new Map(), isOff: false };
          for (const finger of fingers) {
            const known = taps.fingers.get(finger.identifier) ?? finger;
            taps.fingers.set(finger.identifier, known);
          }
        },
      },
      { passive: false }
    ),
    listen(layer, {
      lostpointercapture: end,
      pointercancel: ({ pointerId }) => {
        if (held?.id === pointerId) cancel();
      },
      pointerdown: start,
      pointerleave: () => cursor.hide(),
      pointermove: move,
      pointerup: end,
      touchcancel: () => {
        taps = null;
      },
      touchend: (event) => {
        if (!taps || fingersOf(event.touches).length > 0) return;
        const { at, fingers, isOff } = taps;
        const history = historyOf(editor);
        const isTap = !isOff && event.timeStamp - at <= TAP_MS;
        taps = null;
        if (!history || !isTap || !toolOf(editor)) return;
        if (fingers.size === 2) {
          history.undo();
          announce('Undid ink action');
        } else if (fingers.size === 3) {
          history.redo();
          announce('Redid ink action');
        }
      },
    }),
  ];
  return {
    cancel,
    check: () => held?.gesture.check?.(),
    destroy: () => {
      cancel();
      for (const stop of stops) stop();
    },
  };
};
const ARROWS: Readonly<Record<string, InkXY>> = {
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
};
export const takesKeys = (target: Element, editable: HTMLElement) =>
  target.matches(
    'textarea,select,input:not([type=button],[type=checkbox],[type=color],[type=file],[type=image],[type=radio],[type=range],[type=reset],[type=submit])'
  ) ||
  target.closest('[role="dialog"],[role="alertdialog"]') !== null ||
  (!editable.contains(target) &&
    target.closest('[contenteditable]:not([contenteditable="false"])') !==
      null);
const inReadingOrder = (items: readonly InkPlaced[]) =>
  items.toSorted((a, b) => {
    const [first, second] = [placedBounds(a), placedBounds(b)];
    const below = first.top - second.top;
    return Math.abs(below) > 6 ? below : first.left - second.left;
  });

/** Handles the keys of a view while one of its tools is on. */
export const createInkKeys = (
  { announce, host, painter, placer }: InkStage,
  cancel: () => void
) => {
  const {
    editor,
    layer,
    mounted: { host: editable },
  } = host;
  const page = layer.ownerDocument;
  let held: string | undefined;
  const isOwn = (target: EventTarget | null) =>
    target instanceof Element &&
    !takesKeys(target, editable) &&
    (layer.contains(target) ||
      (
        editable.closest('[data-slot="editor-container"]') ??
        editable.parentElement
      )?.contains(target) ||
      (target.contains(page.body) && activeHosts.get(page) === host));
  /** Whether the key did something, and nothing else may hear of it. */
  const press = ({
    key,
    metaKey,
    ctrlKey,
    altKey,
    shiftKey,
  }: KeyboardEvent) => {
    const { picked } = inkStateOf(editor).get();
    if (altKey) return false;
    if (metaKey || ctrlKey) {
      const history = historyOf(editor);
      const letter = key.toLowerCase();
      const isRedo = shiftKey ? letter === 'z' : ctrlKey && letter === 'y';
      const isUndo = !shiftKey && letter === 'z';
      if (!history || metaKey === ctrlKey) return false;
      if (isRedo) history.redo();
      else if (isUndo) history.undo();
      return isRedo || isUndo;
    }
    if (toolOf(editor)?.type === 'lasso') {
      if (key === 'Tab') {
        const items = inReadingOrder(placer.placed());
        const at = items.findIndex(({ mark }) => mark.id === picked[0]);
        // Back from none goes to the last one.
        const before = Math.max(at, 0) - 1 + items.length;
        const next = (shiftKey ? before : at + 1) % items.length;
        if (items.length === 0) return false;
        const { author, id } = items[next].mark;
        inkSetPicked(editor, [id]);
        announce(`Ink mark ${next + 1} of ${items.length} by ${author}`);
        return true;
      }
      const arrow = ARROWS[key];
      if (arrow && picked.length > 0) {
        const step = shiftKey ? 16 : 4;
        const moved = moveMarks(
          host,
          pickedOf(host, placer.placed()),
          ([x, y]) => [x + arrow[0] * step, y + arrow[1] * step],
          painter.flash
        );
        if (moved.length > 0) {
          placer.now();
          announce(
            `Moved ${moved.length} ink ${moved.length === 1 ? 'mark' : 'marks'}`
          );
        }
        return true;
      }
    }
    if (key === 'Escape') {
      held = key;
      cancel();
      if (picked.length > 0) inkSetPicked(editor, []);
      else {
        inkSetTool(editor, null);
        focusEditor(editor);
      }
      return true;
    }
    if (key !== 'Backspace' && key !== 'Delete') return false;
    const removed = pickedOf(host, placer.placed()).map(({ mark }) => mark.id);
    held = key;
    cancel();
    if (removed.length > 0) {
      inkRemove(editor, removed);
      inkSetPicked(editor, []);
    }
    return true;
  };
  return (event: KeyboardEvent) => {
    const isHeld = event.repeat && event.key === held;
    if (!event.repeat) held = undefined;
    if (
      event.defaultPrevented ||
      isComposingKeyEvent(event) ||
      (!isHeld && (!toolOf(editor) || !isOwn(event.target) || !press(event)))
    ) {
      return;
    }
    // native-override: a key of a tool neither edits the text nor scrolls the page
    event.preventDefault();
    event.stopPropagation();
  };
};
