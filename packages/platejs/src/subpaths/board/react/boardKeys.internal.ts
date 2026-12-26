import type * as React from 'react';

import {
  type Editor,
  hasPlugin,
  isElementNode,
  nodesGet,
  pluginOptions,
  selectionGet,
  nodesSet,
} from '../../../core';
import {
  isComposingKeyEvent,
  isHotkey,
  usesAppleDOMHotkeys as isApple,
} from '../../../dom';
import type {
  BoardPlace,
  BoardRestackDirection,
  BoardSize,
} from '../../../features/board';
import type {
  BoardBox,
  BoardShapeLayout,
} from '../../../features/board/boardIndex.internal';
import type { BoardStyleSize } from '../../../features/board/boardStyle.internal';
import { attachBoardConnect } from './boardConnect.internal';
import {
  BOARD_PLACE_SIZE,
  freePointFrom,
  frontmostAround,
  pickInDirection,
} from './boardPick.internal';
import { attachBoardPicking } from './boardPicking.internal';
import { attachBoardResize } from './boardResize.internal';
import type {
  BoardPlaceTool,
  BoardTool,
  BoardViewCore,
} from './boardView.internal';
import { activeElementOf } from './boardVoice.internal';
import {
  boardLetterOf,
  isDOMElement,
  isDOMNode,
  isOpenPopupBlockingEscape,
  OPEN_POPUP,
} from './boardWindow.internal';

const usesAppleDOMHotkeys = (event: KeyboardEvent) =>
  isApple(event.view ?? event.target);

const Hotkeys = {
  isRedo: (event: KeyboardEvent) =>
    usesAppleDOMHotkeys(event)
      ? isHotkey('mod+shift+z', event)
      : isHotkey(['mod+shift+z', 'ctrl+y'], event),
  isUndo: (event: KeyboardEvent) => isHotkey('mod+z', event),
};

const TOOL_KEYS: Readonly<Record<string, BoardTool>> = {
  a: 'arrow',
  e: 'eraser',
  f: 'frame',
  h: 'hand',
  n: 'note',
  p: 'pen',
  r: 'geo',
  t: 'text',
  v: 'select',
};

const ARROWS: Readonly<Record<string, BoardPlace>> = {
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
};

const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Meta',
  'Shift',
]);

const PLACE_GAP = 24;

const NUDGE = 1;
const SHIFT_NUDGE = 10;

const RESTACK_KEYS: Readonly<Record<string, BoardRestackDirection>> = {
  '[': 'backward',
  ']': 'forward',
};

const TOOLBAR_CONTROLS =
  'a[href], button, input:not([type="hidden"]), select, textarea';

const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'email',
  'number',
  'password',
  'search',
  'tel',
  'text',
  'url',
]);

const isTextField = (target: Element) =>
  target.localName === 'textarea' ||
  (target.localName === 'input' &&
    TEXT_INPUT_TYPES.has((target as HTMLInputElement).type)) ||
  ('isContentEditable' in target && target.isContentEditable === true);

const plainKey = (event: KeyboardEvent) =>
  !event.altKey && !event.ctrlKey && !event.metaKey;

const isSpace = (event: KeyboardEvent) =>
  event.code === 'Space' || event.key === ' ';

const pickKey = (event: KeyboardEvent) =>
  !event.altKey &&
  !event.shiftKey &&
  (usesAppleDOMHotkeys(event) ? event.metaKey : event.ctrlKey);

const isDuplicateKey = (event: KeyboardEvent) =>
  pickKey(event) &&
  !(usesAppleDOMHotkeys(event) ? event.ctrlKey : event.metaKey) &&
  boardLetterOf(event) === 'd';

export const attachBoardKeys = (host: HTMLElement, core: BoardViewCore) => {
  const { index } = core;
  const connect = attachBoardConnect(host, core);
  const resize = attachBoardResize(host, core);
  const picking = attachBoardPicking(host, core);
  let spacePress: { action: 'start' | 'toggle' | null } | null = null;
  let heldNudge: { ids: readonly string[]; key: string } | null = null;
  const cancelDrag = () =>
    (core.interactionKind() === 'drag' || core.interactionKind() === 'draw') &&
    core.cancelInteraction();

  const inThisBoard = (element: Element) =>
    element.closest('[data-board]') === host;

  const toolbar = () =>
    host.querySelector<HTMLElement>(':scope > [data-board-toolbar]');

  const toolbarControls = () =>
    [
      ...(toolbar()?.querySelectorAll<HTMLElement>(TOOLBAR_CONTROLS) ?? []),
    ].filter(
      (control) =>
        !control.matches(':disabled, [aria-disabled="true"]') &&
        !control.closest('[hidden], [inert]') &&
        // Safari before 17.4 has no checkVisibility.
        (typeof control.checkVisibility !== 'function' ||
          control.checkVisibility({ visibilityProperty: true }))
    );

  const focusToolbar = () => {
    const [first] = toolbarControls();

    first?.focus({ preventScroll: true });

    return !!first;
  };

  const selectEdited = () => {
    const edited = core.editedShape();

    if (edited) core.select([edited.key]);

    return !!edited;
  };

  const endConnectOnHistoryKey = (event: KeyboardEvent) => {
    const history = Hotkeys.isUndo(event) || Hotkeys.isRedo(event);

    if (history && connect.active()) core.cancelInteraction();

    return history;
  };

  // Shift+Tab leaves the toolbar here instead of through the browser, because
  // Firefox moves focus before a roving-focus toolbar takes its own container
  // out of the Tab order, and the container sends focus back to the control.
  const toolbarKey = (
    event: KeyboardEvent,
    target: Element,
    bar: HTMLElement
  ) => {
    if (endConnectOnHistoryKey(event)) return false;
    if (event.key === 'Escape') {
      const popup = target.closest(OPEN_POPUP);

      if (popup && bar.contains(popup)) return false;
      if (event.repeat) return true;
      core.cancelInteraction();

      return core.focusBoard();
    }
    if (event.key !== 'Tab' || !event.shiftKey || !plainKey(event)) {
      return false;
    }

    return (
      !toolbarControls().some(
        (control) =>
          control !== target &&
          control.tabIndex >= 0 &&
          control.compareDocumentPosition(target) &
            control.DOCUMENT_POSITION_FOLLOWING
      ) && core.focusBoard()
    );
  };

  const selectFirst = () => {
    const [first] = index.entries();

    if (first) core.select([first.key]);

    return !!first;
  };

  const stepOut = (event: KeyboardEvent) => {
    if (event.repeat) return;
    if (core.state().tool === 'select') core.selectBoard();
    else core.setTool('select');
  };

  const historyKey = (event: KeyboardEvent) => {
    if (!endConnectOnHistoryKey(event)) return false;
    if (Hotkeys.isUndo(event)) core.undo();
    else core.redo();

    return true;
  };

  const tab = (shapes: readonly BoardShapeLayout[], backward: boolean) => {
    const entries = index.entries();
    const at = entries.findIndex(
      (entry) => entry.key === (backward ? shapes[0] : shapes.at(-1))?.key
    );
    const next = index.layout(entries[at + (backward ? -1 : 1)]?.key ?? '');

    if (next) {
      if (!core.inView(next)) core.reveal([at + (backward ? -1 : 1)]);
      core.select([next.key]);

      return true;
    }

    return core.leaveBoard(backward);
  };

  const pick = (
    from: BoardBox | undefined,
    direction: BoardPlace,
    layouts: readonly BoardShapeLayout[]
  ) => {
    const start = from ?? { height: 0, width: 0, ...core.viewCenter() };

    return (
      pickInDirection(layouts, start, direction) ??
      (from
        ? undefined
        : (core.shapeAt(start) ?? frontmostAround(layouts, start)))
    );
  };

  const nearestFrom = (
    from: BoardShapeLayout | undefined,
    direction: BoardPlace
  ) => {
    const entries = index.entries();
    const own = from && entries.find(({ key }) => key === from.key);
    const frame = own?.kind === 'shape' ? own.frame : undefined;

    return pick(
      from?.box,
      direction,
      entries.flatMap(({ id, key }) =>
        id === frame ? [] : (index.layout(key) ?? [])
      )
    );
  };

  const pickSelection = (
    shapes: readonly BoardShapeLayout[],
    direction: BoardPlace
  ) => {
    const next = nearestFrom(shapes[0], direction);

    if (!next) {
      core.voice.repeatSelection();

      return true;
    }
    if (!core.inView(next)) {
      core.reveal([index.entries().findIndex(({ key }) => key === next.key)]);
    }
    core.select([next.key]);

    return true;
  };

  const spanOfShapes = (shapes: readonly BoardShapeLayout[]) => {
    if (shapes.length === 0) return undefined;

    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;

    for (const { box } of shapes) {
      left = Math.min(left, box.x);
      top = Math.min(top, box.y);
      right = Math.max(right, box.x + box.width);
      bottom = Math.max(bottom, box.y + box.height);
    }

    return { height: bottom - top, width: right - left, x: left, y: top };
  };

  const centeredOnView = (size: BoardSize): BoardBox => {
    const center = core.viewCenter();

    return {
      height: size.height,
      width: size.width,
      x: center.x - size.width / 2,
      y: center.y - size.height / 2,
    };
  };

  const placeBeside = (
    tool: Exclude<BoardPlaceTool, 'frame'>,
    around?: BoardBox
  ) => {
    const size = BOARD_PLACE_SIZE[tool];
    const start = around
      ? { x: around.x + around.width + PLACE_GAP, y: around.y }
      : centeredOnView(size);
    const point = freePointFrom(start, size, index.entries());

    return (
      !!point &&
      core.place(
        tool,
        { ...point, ...size },
        {
          ...(tool === 'text' ? { ephemeral: true } : {}),
          style: core.state().nextStyle,
        }
      )
    );
  };

  const placeFrame = (around?: BoardBox) =>
    around
      ? core.place(
          'frame',
          {
            height: around.height + 2 * PLACE_GAP,
            width: around.width + 2 * PLACE_GAP,
            x: around.x - PLACE_GAP,
            y: around.y - PLACE_GAP,
          },
          { style: core.state().nextStyle, takesShapes: true }
        )
      : core.place('frame', centeredOnView(BOARD_PLACE_SIZE.frame), {
          style: core.state().nextStyle,
        });

  const placeWith = (tool: BoardPlaceTool) => {
    core.cancelInteraction();

    const around = spanOfShapes(core.selectedShapes());
    const placed =
      tool === 'frame' ? placeFrame(around) : placeBeside(tool, around);

    if (!placed) {
      core.voice.repeatSelection();

      return;
    }

    const shape = core.selectedShapes()[0] ?? core.editedShape();

    if (tool === 'text' && shape) core.voice.sayShape(shape.key);
    if (shape && !core.inView(shape)) {
      core.reveal([index.entries().findIndex(({ key }) => key === shape.key)]);
    }
  };

  const placeKey = (event: KeyboardEvent) => {
    const { tool } = core.state();

    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      !plainKey(event) ||
      (tool !== 'frame' &&
        tool !== 'geo' &&
        tool !== 'note' &&
        tool !== 'text') ||
      !core.writable()
    ) {
      return false;
    }
    if (!event.repeat) placeWith(tool);

    return true;
  };

  const aimInOrder = (backward: boolean) => {
    const entries = index.entries();
    const { length } = entries;
    const from = connect.aimFrom();
    const found = from ? entries.findIndex(({ key }) => key === from.key) : -1;
    const step = backward ? -1 : 1;
    let at = found === -1 && backward ? length : found;

    for (let moved = 0; moved < length; moved++) {
      at = (at + step + length) % length;
      const next = connect.aimable(entries[at]);

      if (next) {
        connect.aimAt(next);

        return;
      }
    }
    connect.sayPlaced();
  };

  const connectKey = (
    event: KeyboardEvent,
    selected: readonly BoardShapeLayout[]
  ) => {
    const arrow = ARROWS[event.key];
    const enter = event.key === 'Enter' && !event.shiftKey && plainKey(event);

    if (connect.active()) {
      if (event.key === 'Tab' && plainKey(event)) {
        aimInOrder(event.shiftKey);
      } else if (arrow && pickKey(event)) {
        const next = pick(connect.searchFrom(), arrow, connect.candidates());

        if (next) connect.aimAt(next);
        else connect.sayPlaced();
      } else if (arrow && plainKey(event)) {
        const step = event.shiftKey ? SHIFT_NUDGE : NUDGE;

        connect.move({ x: arrow.x * step, y: arrow.y * step });
      } else if (enter) {
        if (!event.repeat) connect.finish();
      } else return false;

      return true;
    }
    if (!enter || core.state().tool !== 'arrow' || !core.writable()) {
      return false;
    }
    if (selected.length > 1) {
      if (!event.repeat) core.voice.repeatSelection();

      return true;
    }

    const [from] = selected;

    if (!from) {
      if (!event.repeat) connect.startFree();

      return true;
    }
    if (from.kind === 'arrow') return false;
    if (!event.repeat) connect.start(from);

    return true;
  };

  const resizeKey = (event: KeyboardEvent) => {
    const arrow = ARROWS[event.key];
    const heldStart =
      event.repeat && boardLetterOf(event) === 's' && !event.shiftKey;

    if (!plainKey(event)) return false;
    if (event.key === 'Tab') resize.turn(event.shiftKey);
    else if (arrow) {
      const step = event.shiftKey ? SHIFT_NUDGE : NUDGE;

      resize.move({ x: arrow.x * step, y: arrow.y * step });
    } else if (event.key === 'Enter' && !event.shiftKey) {
      if (!event.repeat) resize.finish();
    } else return heldStart;

    return true;
  };

  const pickingKey = (event: KeyboardEvent) => {
    const arrow = ARROWS[event.key];
    const from = picking.shape();

    if (!from) return false;
    if (isSpace(event) && !event.shiftKey && plainKey(event)) return true;
    if (event.key === 'Tab' && plainKey(event)) {
      const entries = index.entries();
      const { length } = entries;
      const at = entries.findIndex(({ key }) => key === from.key);
      const next = index.layout(
        entries[(at + (event.shiftKey ? length - 1 : 1)) % length]?.key ?? ''
      );

      if (next) picking.moveTo(next);
    } else if (arrow && pickKey(event)) {
      const next = nearestFrom(from, arrow);

      if (next) picking.moveTo(next);
      else picking.sayAgain();
    } else if (event.key === 'Enter' && !event.shiftKey && plainKey(event)) {
      if (!event.repeat) core.cancelInteraction();
    } else return false;

    return true;
  };

  const startResizeKey = (
    event: KeyboardEvent,
    selected: readonly BoardShapeLayout[]
  ) => {
    const [shape] = selected;

    if (
      boardLetterOf(event) !== 's' ||
      event.shiftKey ||
      !plainKey(event) ||
      selected.length !== 1 ||
      !shape ||
      shape.kind === 'arrow' ||
      !core.shapeWritable(shape.key) ||
      connect.active()
    ) {
      return false;
    }
    if (!event.repeat) resize.start(shape);

    return true;
  };

  // Shift with 0 or 1 types another character on many layouts, such as = for
  // Shift+0 on a German one, so those two read the physical key. A Swiss
  // layout types + only with Shift+1, so a + there zooms in.
  const cameraKey = (event: KeyboardEvent) => {
    if (!plainKey(event)) return false;
    if (event.shiftKey && event.code === 'Digit0') core.resetZoom();
    else if (event.shiftKey && event.code === 'Digit1' && event.key !== '+') {
      core.fit();
    } else if (event.key === '=' || event.key === '+') core.zoomIn();
    else if (event.key === '-') core.zoomOut();
    else if (event.key === 'PageDown' || event.key === 'PageUp') {
      const page = event.key === 'PageDown' ? 0.8 : -0.8;

      core.pan(event.shiftKey ? { x: page, y: 0 } : { x: 0, y: page });
    } else return false;

    return true;
  };

  const PEN_WIDTH_ORDER: readonly BoardStyleSize[] = ['s', 'm', 'l', 'xl'];

  const stepPenWidth = (
    current: BoardStyleSize,
    delta: -1 | 1
  ): BoardStyleSize =>
    PEN_WIDTH_ORDER[
      Math.min(
        PEN_WIDTH_ORDER.length - 1,
        Math.max(0, PEN_WIDTH_ORDER.indexOf(current) + delta)
      )
    ] ?? current;

  const shapeKey = (
    event: KeyboardEvent,
    shapes: readonly BoardShapeLayout[]
  ) => {
    const ids = shapes.map((shape) => shape.id);
    const mod = event.ctrlKey || event.metaKey;
    const arrow = ARROWS[event.key];
    const letter = !event.shiftKey ? boardLetterOf(event) : undefined;

    if (event.altKey) return false;
    if (mod && event.shiftKey && arrow?.y) {
      core.commit({
        direction: arrow.y < 0 ? 'front' : 'back',
        ids,
        kind: 'restack',
      });
    } else if (mod) {
      return false;
    } else if (event.key === 'Tab') {
      return tab(shapes, event.shiftKey);
    } else if (event.key === 'Escape') {
      stepOut(event);
    } else if (arrow) {
      const step = event.shiftKey ? SHIFT_NUDGE : NUDGE;
      const merge = Boolean(
        event.repeat &&
        heldNudge &&
        heldNudge.key === event.key &&
        heldNudge.ids.length === ids.length &&
        heldNudge.ids.every((id, at) => id === ids[at])
      );

      heldNudge = { ids, key: event.key };
      core.commit({
        delta: { x: arrow.x * step, y: arrow.y * step },
        ids,
        kind: 'move',
        merge,
      });
    } else if (letter === 'q') {
      if (!event.repeat) core.setToolLocked(!core.state().toolLocked);
    } else if (letter && TOOL_KEYS[letter]) {
      core.setTool(TOOL_KEYS[letter]);
    } else if (
      (event.key === '[' || event.key === ']') &&
      core.state().tool === 'pen' &&
      core.writable()
    ) {
      const current = core.penStyle().strokeWidth ?? 'm';
      const next = stepPenWidth(current, event.key === ']' ? 1 : -1);

      if (next !== current) core.setStyle({ strokeWidth: next });
    } else if (RESTACK_KEYS[event.key]) {
      core.commit({ direction: RESTACK_KEYS[event.key], ids, kind: 'restack' });
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      core.commit({ ids, kind: 'remove' });
    } else if (event.key === 'Enter') {
      if (
        !event.repeat &&
        shapes.length === 1 &&
        shapes[0].takesText &&
        core.shapeWritable(shapes[0].key)
      ) {
        core.edit(shapes[0].key);
      }
    } else if (typeof event.key !== 'string' || event.key.length !== 1) {
      return false;
    }

    return true;
  };

  const focusKey = (event: KeyboardEvent) => {
    const letter = !event.shiftKey ? boardLetterOf(event) : undefined;

    if (event.altKey || event.ctrlKey || event.metaKey) {
      return false;
    } else if (event.key === 'Enter') {
      return selectFirst();
    } else if (event.key === 'Escape') {
      stepOut(event);
    } else if (letter === 'q') {
      if (!event.repeat) core.setToolLocked(!core.state().toolLocked);
    } else if (letter && TOOL_KEYS[letter]) {
      core.setTool(TOOL_KEYS[letter]);
    } else if (
      (event.key === '[' || event.key === ']') &&
      core.state().tool === 'pen' &&
      core.writable()
    ) {
      const current = core.penStyle().strokeWidth ?? 'm';
      const next = stepPenWidth(current, event.key === ']' ? 1 : -1);

      if (next !== current) core.setStyle({ strokeWidth: next });
    } else if (
      // WebKit navigates back on Backspace outside an editable element.
      event.key !== 'Backspace' &&
      event.key !== 'Delete' &&
      (typeof event.key !== 'string' || event.key.length !== 1)
    ) {
      return false;
    }

    return true;
  };

  const duplicate = (
    event: KeyboardEvent,
    selected: readonly BoardShapeLayout[]
  ) => {
    if (event.repeat || !core.writable()) return;
    if (selected.length === 0) {
      core.voice.repeatSelection();

      return;
    }
    core.cancelInteraction();

    const slice = core.slice(selected.map(({ id }) => id));

    if (slice) core.land(slice);
  };

  const boardKey = (event: KeyboardEvent) => {
    if (!plainKey(event) || !core.boardSelected()) return false;
    if (event.key === 'Tab' && !event.shiftKey) {
      core.focusBoard();

      return true;
    }

    return event.key === 'Enter' && (selectFirst() || core.deselectOnBoard());
  };

  const takes = (
    event: KeyboardEvent,
    selected: readonly BoardShapeLayout[],
    target: Element
  ) => {
    const onTarget = target === core.focusTarget.current;

    if (onTarget && historyKey(event)) return true;
    if (
      (onTarget || selected.length > 0) &&
      event.key === 'Enter' &&
      event.shiftKey &&
      plainKey(event)
    ) {
      return event.repeat || focusToolbar();
    }

    if (
      (onTarget || selected.length > 0) &&
      (placeKey(event) ||
        connectKey(event, selected) ||
        startResizeKey(event, selected))
    ) {
      return true;
    }

    const arrow = ARROWS[event.key];

    if ((onTarget || selected.length > 0) && arrow && pickKey(event)) {
      return pickSelection(selected, arrow);
    }
    if (
      (onTarget || selected.length > 0) &&
      !event.altKey &&
      !event.shiftKey &&
      (event.ctrlKey || event.metaKey) &&
      boardLetterOf(event) === 'a'
    ) {
      const entries = index.entries();

      if (entries.length > 0) core.select(entries.map((entry) => entry.key));
      else core.voice.repeatSelection();

      return true;
    }
    if ((onTarget || selected.length > 0) && isDuplicateKey(event)) {
      duplicate(event, selected);

      return true;
    }
    if ((onTarget || selected.length > 0) && cameraKey(event)) return true;
    if (selected.length > 0) return shapeKey(event, selected);

    return onTarget && focusKey(event);
  };

  const boardTakes = (event: KeyboardEvent, target: Element) => {
    if (!inThisBoard(target)) return false;
    if (event.key === 'Escape' && selectEdited()) return true;
    const modeKey = resize.active()
      ? resizeKey
      : picking.active() && pickingKey;

    if (modeKey) {
      if (modeKey(event)) return true;
      if (MODIFIER_KEYS.has(event.key)) return false;
      core.cancelInteraction();
    }

    return takes(event, core.selectedShapes(), target);
  };

  const keyTaken = (event: KeyboardEvent, target: Element) => {
    const bar = target.closest<HTMLElement>('[data-board-toolbar]');

    if (bar && inThisBoard(bar)) return toolbarKey(event, target, bar);
    if (
      event.key === 'Escape' &&
      !isOpenPopupBlockingEscape(target, host) &&
      core.cancelInteraction()
    ) {
      return true;
    }

    return !bar && boardTakes(event, target);
  };

  const holdSpace = (event: KeyboardEvent, rawTarget: EventTarget | null) => {
    if (!isDOMNode(rawTarget) || !host.contains(rawTarget)) {
      spacePress = null;
    } else if (event.repeat) {
      spacePress ??= { action: null };
    } else if (
      rawTarget !== core.focusTarget.current ||
      event.shiftKey ||
      !plainKey(event)
    ) {
      spacePress = { action: null };
    } else {
      const kind = core.interactionKind();

      spacePress = {
        action:
          kind === undefined ? 'start' : kind === 'pick' ? 'toggle' : null,
      };
    }
  };

  const onKeyDownTrack = (
    event: KeyboardEvent,
    rawTarget: EventTarget | null
  ) => {
    if (isSpace(event)) holdSpace(event, rawTarget);
    else if (spacePress) spacePress.action = null;
    if (!MODIFIER_KEYS.has(event.key) && !(event.key in ARROWS)) {
      heldNudge = null;
    }
  };

  const onKeyUp = (event: KeyboardEvent, rawTarget: EventTarget | null) => {
    if (heldNudge && event.key === heldNudge.key) heldNudge = null;
    if (!isSpace(event)) return;

    const press = spacePress;

    spacePress = null;
    if (rawTarget !== core.focusTarget.current) return;
    if (press?.action === 'toggle' && picking.active()) picking.toggle();
    if (press?.action === 'start' && !picking.active()) picking.start();
  };

  const releaseKeys = () => {
    spacePress = null;
    heldNudge = null;
  };

  // A window that loses focus fires focusout with no relatedTarget and keeps
  // its active element, so keyboard modes go on when the window comes back.
  const onFocusOut = ({ relatedTarget }: FocusEvent) => {
    if (!connect.active() && !resize.active() && !picking.active()) return;
    const next = isDOMNode(relatedTarget)
      ? relatedTarget
      : activeElementOf(host);

    if (core.isClipboardBridge(next)) return;
    if (!(isDOMElement(next) && inThisBoard(next))) {
      core.cancelInteraction();
    }
  };

  const onPointerDown = () => {
    if (spacePress) spacePress.action = null;
    heldNudge = null;
    if (!resize.active() && !picking.active()) return;
    core.cancelInteraction();
    core.voice.quiet();
  };

  host.addEventListener('focusout', onFocusOut);

  return {
    cancelDrag,
    detach: () => {
      host.removeEventListener('focusout', onFocusOut);
    },
    onAncestorKeyDown: (event: KeyboardEvent) => boardKey(event),
    onBlur: releaseKeys,
    onKeyDown: keyTaken,
    onKeyDownTrack,
    onKeyUp,
    onPointerDown,
    spaceHeld: () => !!spacePress,
  };
};

// Outside a text field, Chrome on macOS goes Back on Command with Left and
// Forward on Command with Right. The toolbar wrapper runs this after the
// control's own handler, because a control such as a Radix menu trigger, which
// opens on Mod with Down, skips a key that is already prevented.
export const keepToolbarArrowFromBrowser = (event: React.KeyboardEvent) => {
  if (
    !event.isDefaultPrevented() &&
    ARROWS[event.key] &&
    pickKey(event.nativeEvent) &&
    isDOMElement(event.target) &&
    !isTextField(event.target)
  ) {
    // native-override: stop browser navigation and page jumps on Mod+Arrow over non-text board toolbar controls
    event.preventDefault();
  }
};

export const takeTextTab = (
  core: BoardViewCore,
  _shapes: Editor,
  event: React.KeyboardEvent
) => {
  if (
    event.key !== 'Tab' ||
    event.isDefaultPrevented() ||
    isComposingKeyEvent(event.nativeEvent) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  ) {
    return;
  }

  const edited = core.editedShape();

  if (!edited) return;
  if (!edited.takesText) {
    // native-override: deselect non-text board shape on Tab instead of moving focus outside the board
    event.preventDefault();
    core.deselectOnBoard();
    return;
  }

  const editor = core.mounted;
  const indentEntry = hasPlugin(editor, 'indent');
  if (
    indentEntry &&
    edited.kind === 'shape' &&
    core.shapeWritable(edited.key)
  ) {
    const sel = selectionGet(editor);
    if (sel?.kind === 'text') {
      const selRoot = 'root' in sel ? sel.root : undefined;
      const shapeEntry = nodesGet(editor, edited.key, selRoot);
      if (shapeEntry && isElementNode(shapeEntry[0])) {
        const shapePath = shapeEntry[1];
        const aPath = sel.anchor.path;
        const fPath = sel.focus.path;
        const inShape =
          aPath.length > shapePath.length &&
          fPath.length > shapePath.length &&
          shapePath.every((n, i) => aPath[i] === n && fPath[i] === n);
        if (inShape) {
          const startIdx = Math.min(
            aPath[shapePath.length] ?? 0,
            fPath[shapePath.length] ?? 0
          );
          const endIdx = Math.max(
            aPath[shapePath.length] ?? 0,
            fPath[shapePath.length] ?? 0
          );
          const opts =
            pluginOptions<{ readonly indentMax?: number }>(editor, 'indent') ??
            {};
          const indentMax =
            typeof opts.indentMax === 'number' &&
            Number.isFinite(opts.indentMax)
              ? opts.indentMax
              : 8;
          const delta = event.shiftKey ? -1 : 1;
          const changed = core.write((tx) => {
            let didChange = false;
            for (let idx = startIdx; idx <= endIdx; idx += 1) {
              const blockPath = [...shapePath, idx];
              const block = nodesGet(tx, blockPath, selRoot)?.[0];
              if (!block || !isElementNode(block)) continue;
              const cur =
                typeof (block as { indent?: unknown }).indent === 'number' &&
                Number.isFinite((block as { indent?: number }).indent)
                  ? ((block as { indent?: number }).indent as number)
                  : 0;
              const next = Math.max(0, Math.min(indentMax, cur + delta));
              if (next === cur) continue;
              nodesSet(
                tx,
                { indent: next > 0 ? next : undefined },
                { at: blockPath, root: selRoot }
              );
              didChange = true;
            }
            return didChange;
          });
          if (changed) {
            // native-override: consume Tab after updating block indentation inside shape text
            event.preventDefault();
            return;
          }
        }
      }
    }
  }

  // native-override: exit shape text editing into shape selection instead of letting native Tab focus escape the board
  event.preventDefault();
  core.select([edited.key]);
};
