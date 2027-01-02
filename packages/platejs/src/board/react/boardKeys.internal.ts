import type * as React from 'react';

import type { BoardPlace, BoardRestackDirection } from '..';
import {
  blocksIn,
  elementOf,
  hasPlugin,
  pluginOptions,
  selectionOf,
  setProps,
} from '../../core';
import {
  usesAppleDOMHotkeys as isApple,
  isComposingKeyEvent,
  isHotkey,
} from '../../dom';
import type { BoardShapeLayout } from '../boardIndex.internal';
import type { BoardStyleSize } from '../boardStyle.internal';
import { unionOf } from '../lib/boardBounds.internal';
import {
  BOARD_PLACE_SIZE,
  freePointFrom,
  frontmostAround,
  pickInDirection,
} from '../lib/boardPick.internal';
import {
  attachBoardConnect,
  attachBoardPicking,
  attachBoardResize,
  revealShape,
} from './boardModes.internal';
import type {
  BoardPlaceTool,
  BoardTool,
  BoardViewCore,
} from './boardViewTypes.internal';
import { activeElementOf } from './boardVoice.internal';
import {
  boardLetterOf,
  listen,
  isDOMElement,
  isDOMNode,
  isOpenPopupBlockingEscape,
  OPEN_POPUP,
} from './boardWindow.internal';

const usesAppleDOMHotkeys = (event: KeyboardEvent) =>
  isApple(event.view ?? undefined);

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

const MODIFIER_KEYS = /^(Alt|AltGraph|CapsLock|Control|Meta|Shift)$/;
const PLACE_GAP = 24;

const TOOLBAR_CONTROLS =
  'a[href], button, input:not([type="hidden"]), select, textarea';

const TEXT_INPUT_TYPES = /^(email|number|password|search|tel|text|url)$/;
const isTextField = (target: Element) =>
  target.localName === 'textarea' ||
  (target.localName === 'input' &&
    TEXT_INPUT_TYPES.test((target as HTMLInputElement).type)) ||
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
  const connect = attachBoardConnect(core);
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

  function historyKey(event: KeyboardEvent) {
    const redo = usesAppleDOMHotkeys(event)
      ? 'mod+shift+z'
      : ['mod+shift+z', 'ctrl+y'];
    const action = isHotkey('mod+z', event)
      ? 'undo'
      : isHotkey(redo, event)
        ? 'redo'
        : undefined;
    if (action && connect.active()) core.cancelInteraction();
    return action;
  }
  const toolbarKey = (
    event: KeyboardEvent,
    target: Element,
    bar: HTMLElement
  ) => {
    if (historyKey(event)) return false;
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
  const reveal = (shape: BoardShapeLayout) => revealShape(core, shape);
  function adjacent(
    from: BoardShapeLayout | undefined,
    back: boolean,
    wrap: boolean
  ) {
    const entries = index.entries();
    const at = (from ? index.position(from.key) : -1) + (back ? -1 : 1);
    const entry = entries[wrap ? (at + entries.length) % entries.length : at];
    return entry && index.layout(entry.key);
  }
  function nearest(from: BoardShapeLayout | undefined, direction: BoardPlace) {
    const start = from?.box ?? { ...core.viewCenter(), height: 0, width: 0 };
    const own = from && index.entries()[index.position(from.key)];
    const frame = own?.kind === 'shape' ? own.frame : undefined;
    const layouts = index.ahead(start, direction).filter((e) => e.id !== frame);
    return (
      pickInDirection(layouts, start, direction) ??
      (from
        ? undefined
        : (core.shapeAt(start) ?? frontmostAround(layouts, start)))
    );
  }
  function placeWith(tool: BoardPlaceTool) {
    core.cancelInteraction();
    const around = unionOf(core.selectedShapes().map((s) => s.box));
    const { x, y } = core.viewCenter();
    const size = BOARD_PLACE_SIZE[tool];
    const center = { x: x - size.width / 2, y: y - size.height / 2 };
    const frame = tool === 'frame';
    const box =
      frame && around
        ? {
            height: around.height + PLACE_GAP * 2,
            width: around.width + PLACE_GAP * 2,
            x: around.x - PLACE_GAP,
            y: around.y - PLACE_GAP,
          }
        : null;
    const point = frame
      ? center
      : freePointFrom(
          around
            ? { x: around.x + around.width + PLACE_GAP, y: around.y }
            : center,
          size,
          index.entries()
        );
    if (
      !point ||
      !core.place(tool, box ?? { ...point, ...size }, {
        style: core.state().nextStyle,
        takesShapes: !!box,
        ephemeral: tool === 'text',
      })
    ) {
      core.voice.repeatSelection();
      return;
    }
    const shape = core.selectedShapes()[0] ?? core.editedShape();

    if (tool === 'text' && shape) core.voice.sayShape(shape.key);
    if (shape) reveal(shape);
  }

  function aimInOrder(backward: boolean) {
    const choices = connect.candidates();
    if (!choices.length) {
      connect.sayPlaced();
      return;
    }
    const allIds = core.index
      .entries()
      .filter((entry) => entry.kind !== 'arrow')
      .map((entry) => entry.id);
    const originId = connect.aimFrom()?.id;
    const startAt = originId ? allIds.indexOf(originId) : -1;
    const byId = new Map(choices.map((choice) => [choice.id, choice]));
    if (startAt !== -1) {
      const step = backward ? -1 : 1;
      for (let offset = 1; offset <= allIds.length; offset += 1) {
        const candidate = byId.get(
          allIds[(startAt + step * offset + allIds.length) % allIds.length]
        );
        if (candidate) {
          connect.aimAt(candidate);
          return;
        }
      }
    }
    connect.aimAt(choices[backward ? choices.length - 1 : 0]);
  }

  type KeyInput = {
    event: KeyboardEvent;
    shapes: readonly BoardShapeLayout[];
    delta: BoardPlace;
    direction: BoardPlace;
  };
  type Action = (input: KeyInput) => boolean | void;
  const widths: readonly BoardStyleSize[] = ['s', 'm', 'l', 'xl'];
  const idsOf = (shapes: readonly BoardShapeLayout[]) =>
    shapes.map((shape) => shape.id);
  const layer =
    (direction: BoardRestackDirection): Action =>
    ({ shapes }) => {
      const step = direction === 'forward' || direction === 'backward';
      if (step && core.state().tool === 'pen' && core.writable()) {
        const at = widths.indexOf(core.penStyle().strokeWidth ?? 'm');
        const strokeWidth = widths[at + (direction === 'forward' ? 1 : -1)];
        if (strokeWidth) core.setStyle({ strokeWidth });
      } else if (shapes.length) core.restack(idsOf(shapes), direction);
      else return step;
      return true;
    };
  const once =
    (action: () => void): Action =>
    ({ event }) => {
      if (!event.repeat) action();
    };
  const page =
    (by: number): Action =>
    ({ event }) =>
      core.pan(event.shiftKey ? { x: by, y: 0 } : { x: 0, y: by });
  const remove: Action = ({ shapes }) => {
    if (shapes.length) {
      core.remove(idsOf(shapes));
    }
  };
  const enter: Action = ({ event, shapes }) => {
    const { tool } = core.state();
    const [shape] = shapes;
    if (core.writable() && Object.hasOwn(BOARD_PLACE_SIZE, tool)) {
      if (!event.repeat) placeWith(tool as BoardPlaceTool);
    } else if (
      core.writable() &&
      tool === 'arrow' &&
      (shapes.length !== 1 || shape.kind !== 'arrow')
    ) {
      if (event.repeat) return true;
      if (shapes.length > 1) core.voice.repeatSelection();
      else if (shape) connect.start(shape);
      else connect.startFree();
    } else if (!shape) return selectFirst();
    else if (
      !event.repeat &&
      shapes.length === 1 &&
      shape.takesText &&
      core.shapeWritable(shape.key)
    ) {
      core.edit(shape.key);
    }
    return true;
  };
  const move: Action = ({ event, delta, shapes }) => {
    if (!shapes.length) return false;
    const ids = idsOf(shapes);
    const merge = !!(
      event.repeat &&
      heldNudge?.key === event.key &&
      heldNudge.ids.length === ids.length &&
      heldNudge.ids.every((id, i) => id === ids[i])
    );
    heldNudge = { ids, key: event.key };
    core.move(ids, delta, merge);
    return true;
  };

  const keymap: Record<string, Record<string, Action>> = {
    resize: {
      Tab: ({ event }) => resize.turn(event.shiftKey),
      Arrow: ({ delta }) => resize.move(delta),
      Enter: once(resize.finish),
      s: ({ event }) => event.repeat,
    },
    pick: {
      Space: () => true,
      Tab: ({ event }) => {
        const next = adjacent(picking.shape(), event.shiftKey, true);
        if (next) picking.moveTo(next);
      },
      ModArrow: ({ direction }) => {
        const next = nearest(picking.shape(), direction);
        if (next) picking.moveTo(next);
        else picking.sayAgain();
      },
      Enter: once(core.cancelInteraction),
    },
    connect: {
      Tab: ({ event }) => aimInOrder(event.shiftKey),
      ModArrow: ({ direction }) => {
        const from = connect.searchFrom();
        const next =
          from && pickInDirection(connect.candidates(), from, direction);
        if (next) connect.aimAt(next);
        else connect.sayPlaced();
      },
      Arrow: ({ delta }) => connect.move(delta),
      Enter: once(connect.finish),
    },
    board: {
      Enter: enter,
      ShiftEnter: ({ event }) => event.repeat || focusToolbar(),
      Escape: ({ event }) => {
        if (event.repeat) return;
        if (core.state().tool === 'select') core.selectBoard();
        else core.setTool('select');
      },
      Tab: ({ event, shapes }) => {
        if (!shapes.length) return false;
        const back = event.shiftKey;
        const next = adjacent(back ? shapes[0] : shapes.at(-1), back, false);
        if (!next) return core.leaveBoard(back);
        reveal(next);
        core.select([next.key]);
        return true;
      },
      Arrow: move,
      ModArrow: ({ shapes, direction }) => {
        const next = nearest(shapes[0], direction);
        if (!next) {
          core.voice.repeatSelection();
          return;
        }
        reveal(next);
        core.select([next.key]);
      },
      ModA: () => {
        const keys = index.entries().map((e) => e.key);
        if (keys.length) core.select(keys);
        else core.voice.repeatSelection();
      },
      ModD: ({ event, shapes }) => {
        if (event.repeat || !core.writable()) return;
        if (!shapes.length) {
          core.voice.repeatSelection();
          return;
        }
        core.cancelInteraction();
        const slice = core.slice(idsOf(shapes));
        if (slice) core.land(slice);
      },
      q: once(() => core.setToolLocked(!core.state().toolLocked)),
      s: ({ event, shapes }) => {
        const [shape] = shapes;
        if (
          shapes.length === 1 &&
          shape.kind !== 'arrow' &&
          core.shapeWritable(shape.key) &&
          !connect.active() &&
          !event.repeat
        ) {
          resize.start(shape);
        }
      },
      '=': core.zoomIn,
      '+': core.zoomIn,
      '-': core.zoomOut,
      Shift0: core.resetZoom,
      Shift1: core.fit,
      PageDown: page(0.8),
      PageUp: page(-0.8),
      '[': layer('backward'),
      ']': layer('forward'),
      Front: layer('front'),
      Back: layer('back'),
      Backspace: remove,
      Delete: remove,
    },
  };
  function chord(event: KeyboardEvent) {
    const { key, shiftKey, code } = event;
    const letter = boardLetterOf(event);
    if (!plainKey(event)) {
      if (event.altKey) return '';
      if (shiftKey && ARROWS[key]?.y) {
        return ARROWS[key].y < 0 ? 'Front' : 'Back';
      }
      if (ARROWS[key] && pickKey(event)) return 'ModArrow';
      if (isDuplicateKey(event)) return 'ModD';
      return !shiftKey && letter === 'a' ? 'ModA' : '';
    }
    if (shiftKey) {
      if (code === 'Digit0') return 'Shift0';
      if (code === 'Digit1' && key !== '+') return 'Shift1';
      if (key === 'Enter') return 'ShiftEnter';
    }
    if (ARROWS[key]) return 'Arrow';
    if (isSpace(event) && !shiftKey) return 'Space';
    return letter ? (shiftKey ? '' : letter) : key;
  }
  function boardTakes(event: KeyboardEvent, target: Element) {
    if (!inThisBoard(target)) return false;
    if (event.key === 'Escape' && selectEdited()) return true;
    const direction = ARROWS[event.key];
    const step = event.shiftKey ? 10 : 1;
    const delta = direction && { x: direction.x * step, y: direction.y * step };
    const key = chord(event);
    const mode = core.interactionKind();
    const run = (name: string, shapes: readonly BoardShapeLayout[]) => {
      const map = keymap[name];
      return (
        Object.hasOwn(map, key) &&
        map[key]({ event, shapes, delta, direction }) !== false
      );
    };
    if (mode === 'pick' || mode === 'resize') {
      if (run(mode, [])) return true;
      if (MODIFIER_KEYS.test(event.key)) return false;
      core.cancelInteraction();
    }
    const shapes = core.selectedShapes();
    const focused = target === core.focusTarget.current;
    if (!focused && !shapes.length) return false;
    const replay = focused && historyKey(event);
    if (replay) {
      core[replay]();
      return true;
    }
    if (mode === 'connect' && run(mode, shapes)) return true;
    if (Object.hasOwn(TOOL_KEYS, key)) {
      core.setTool(TOOL_KEYS[key]);
      return true;
    }
    return run('board', shapes) || (plainKey(event) && event.key?.length === 1);
  }
  const boardKey = (event: KeyboardEvent) => {
    if (!plainKey(event) || !core.boardSelected()) return false;
    if (event.key === 'Tab' && !event.shiftKey) {
      core.focusBoard();
      return true;
    }
    return event.key === 'Enter' && (selectFirst() || core.deselectOnBoard());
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
    if (!MODIFIER_KEYS.test(event.key) && !(event.key in ARROWS)) {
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

  return {
    cancelDrag,
    detach: listen(host, 'focusout', onFocusOut),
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

function indentText(
  core: BoardViewCore,
  key: BoardShapeLayout['key'],
  delta: number
) {
  const { editor } = core;
  const sel = selectionOf(editor);
  if (
    sel?.kind !== 'text' ||
    !hasPlugin(editor, 'indent') ||
    !core.shapeWritable(key)
  ) {
    return false;
  }
  const block = elementOf(editor, key);
  const { anchor, focus } = sel.range;
  if (
    !block ||
    [anchor, focus].some(
      (p) => p.root !== block.root || p.pos < block.start || p.pos > block.end
    )
  ) {
    return false;
  }
  const max = pluginOptions<{ indentMax?: number }>(
    editor,
    'indent'
  )?.indentMax;
  const limit = typeof max === 'number' && Number.isFinite(max) ? max : 8;
  return core.write((tx) => {
    let changed = false;
    for (const entry of blocksIn(tx, sel.range)) {
      const { indent } = entry.node;
      const before =
        typeof indent === 'number' && Number.isFinite(indent) ? indent : 0;
      const next = Math.max(0, Math.min(limit, before + delta));
      if (next === before) continue;
      setProps(tx, entry.key, { indent: next || null });
      changed = true;
    }
    return changed;
  });
}
export function takeTextTab(core: BoardViewCore, event: React.KeyboardEvent) {
  if (
    event.key !== 'Tab' ||
    event.isDefaultPrevented() ||
    !plainKey(event.nativeEvent) ||
    isComposingKeyEvent(event.nativeEvent)
  ) {
    return;
  }
  const shape = core.editedShape();
  if (!shape) return;
  // native-override: Tab changes indentation or returns focus to the board.
  event.preventDefault();
  if (!shape.takesText) core.deselectOnBoard();
  else if (
    shape.kind !== 'shape' ||
    !indentText(core, shape.key, event.shiftKey ? -1 : 1)
  ) {
    core.select([shape.key]);
  }
}
