import type { BoardPlace } from '..';
import { copySlice, createEditor, select, span } from '../../core';
import {
  usesAppleDOMHotkeys as isApple,
  isComposingKeyEvent,
  mountEditor,
  writeDataTransferFragment,
} from '../../dom';
import type { BoardViewCore } from './boardViewTypes.internal';
import { activeElementOf } from './boardVoice.internal';
import {
  boardLetterOf,
  listen,
  isDOMElement,
  isDOMNode,
  isElementFocused,
} from './boardWindow.internal';

const hasEditableTarget = (
  target: EventTarget | null
): target is globalThis.Node => {
  if (!isDOMNode(target)) return false;
  const el = isDOMElement(target) ? target : target.parentElement;

  return Boolean(
    el &&
    !el.closest('input, textarea, select, button, [data-board-toolbar]') &&
    el
      .closest('[contenteditable]')
      ?.matches('[data-editor="true"][contenteditable="true"]')
  );
};

const CLIPBOARD_BRIDGE_TIMEOUT_MS = 150;
const MODAL_CONTAINER_SELECTOR =
  'dialog, [role="dialog"][aria-modal="true"], [aria-modal="true"]';

type ClipboardKind = 'copy' | 'cut' | 'paste';

const clipboardCommandOf = (event: KeyboardEvent): ClipboardKind | null => {
  if (event.defaultPrevented || isComposingKeyEvent(event)) return null;

  const apple = isApple(event.view ?? undefined);
  const hasMod = apple
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;

  if (!hasMod) return null;

  const letter = boardLetterOf(event);

  if (letter === 'v') {
    return !event.altKey || (apple && event.shiftKey) ? 'paste' : null;
  }
  if (event.altKey || event.shiftKey) return null;
  if (letter === 'c') return 'copy';
  if (letter === 'x') return 'cut';

  return null;
};

const resolveBridgeContainer = (
  host: HTMLElement
): Element | ShadowRoot | null => {
  const root = host.getRootNode();
  let outerEditable: HTMLElement | null = null;

  for (let node: HTMLElement | null = host; node; node = node.parentElement) {
    if (node.dataset.editor === 'true' || node.isContentEditable) {
      outerEditable = node;
    }
  }

  const aboveEditable = outerEditable?.parentElement ?? host.parentElement;
  const modal = aboveEditable?.closest<HTMLElement>(MODAL_CONTAINER_SELECTOR);

  if (modal) return modal;
  if (root.nodeType === 11 && 'host' in root) return root as ShadowRoot;

  return host.ownerDocument.body ?? host.ownerDocument.documentElement;
};

export const attachBoardClipboard = (
  host: HTMLElement,
  core: BoardViewCore
) => {
  const { editor } = core;
  let bridge: HTMLDivElement | null = null;
  let releaseBridge: (() => void) | undefined;
  let bridgeKind: ClipboardKind | null = null;
  let hover: BoardPlace | null = null;

  const ownsBridge = (rawTarget: EventTarget | null) =>
    !!bridge &&
    (rawTarget === bridge ||
      (isDOMNode(rawTarget) && bridge.contains(rawTarget)));

  const focused = (el: HTMLElement) =>
    isElementFocused(el) ||
    activeElementOf(host) === el ||
    host.ownerDocument.activeElement === el;
  const isBridgeTarget = (rawTarget: EventTarget | null) =>
    ownsBridge(rawTarget) || (!!bridge && focused(bridge));

  const disarmBridge = (restoreFocus: boolean) => {
    const el = bridge;

    if (!el) return;
    bridge = null;
    bridgeKind = null;

    const stillOnBridge = focused(el);
    releaseBridge?.();
    releaseBridge = undefined;
    el.remove();

    if (
      restoreFocus &&
      stillOnBridge &&
      core.focusTarget.current?.isConnected
    ) {
      core.focusTarget.current.focus({ preventScroll: true });
    }
  };

  // iOS Safari drops Cmd+V/C/X clipboard events when focus sits on a
  // non-editable element. Focusing an offscreen contenteditable bridge with
  // inputmode="none" inside the board's own root tree lets WebKit dispatch the
  // clipboard event without mutating the document Selection.
  const armBridge = (kind: ClipboardKind) => {
    const container = resolveBridgeContainer(host);

    if (!container) return;
    disarmBridge(false);

    const el = host.ownerDocument.createElement('div');

    el.contentEditable = 'true';
    el.tabIndex = -1;
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('data-board-clipboard-bridge', '');
    el.setAttribute('inputmode', 'none');
    el.style.cssText =
      'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;white-space:pre;font-size:16px';
    container.append(el);
    bridge = el;
    bridgeKind = kind;

    const range = span(1, kind === 'paste' ? 1 : 2);
    const bridgeEditor = createEditor({
      initialSelection: {
        kind: 'text',
        range,
      },
      initialValue: [{ children: [{ text: ' ' }], type: 'paragraph' }],
    });
    const bridgeMount = mountEditor(el, bridgeEditor);
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('inputmode', 'none');
    el.focus({ preventScroll: true });
    bridgeEditor.update((tx) => {
      select(tx, range);
    });
    bridgeMount.view.focus();

    const timer = globalThis.setTimeout(() => {
      disarmBridge(true);
    }, CLIPBOARD_BRIDGE_TIMEOUT_MS);
    releaseBridge = () => {
      globalThis.clearTimeout(timer);
      bridgeMount.destroy();
      bridgeEditor.destroy();
    };
  };

  const isBridgeRepeatKey = (event: KeyboardEvent) =>
    event.repeat &&
    bridgeKind !== null &&
    clipboardCommandOf(event) === bridgeKind;

  const onClipboardKeyDown = (event: KeyboardEvent, target: Element) => {
    if (event.repeat) return;

    const kind = clipboardCommandOf(event);

    if (!kind) return;

    const focusTarget = core.focusTarget.current;

    if (
      !focusTarget ||
      target !== focusTarget ||
      activeElementOf(host) !== focusTarget
    ) {
      return;
    }
    if (kind === 'paste') {
      if (!core.writable()) return;
    } else {
      const shapes = core.selectedShapes();

      if (shapes.length === 0) return;
      if (kind === 'cut' && !core.canRemove(shapes.map(({ id }) => id))) {
        return;
      }
    }

    armBridge(kind);
  };

  // Firefox fires clipboard events at the body when a shape selection leaves
  // no DOM range, and Chromium and Firefox fire them at the start of a
  // document range that focus left for the board. The focused element names
  // the view they are for.
  const clipboardTarget = (rawTarget: EventTarget | null) => {
    if (isBridgeTarget(rawTarget)) return core.focusTarget.current;
    if (
      isDOMNode(rawTarget) &&
      rawTarget.parentElement?.closest('[data-board-toolbar]')
    ) {
      return null;
    }

    const active = activeElementOf(host);

    return active !== core.focusTarget.current && hasEditableTarget(rawTarget)
      ? rawTarget
      : active;
  };
  const copy = (
    event: ClipboardEvent,
    rawTarget: EventTarget | null,
    cut: boolean
  ) => {
    const target = clipboardTarget(rawTarget);
    const ids = core.selectedShapes().map((s) => s.id);
    const focusedBoard = target && target === core.focusTarget.current;
    const { clipboardData } = event;
    if (cut) {
      if (
        !focusedBoard &&
        (!ids.length || !hasEditableTarget(target) || !host.contains(target))
      ) {
        return false;
      }
    } else if (!focusedBoard || !ids.length || !clipboardData) return false;
    // native-override: a cut must never fall through to a stale document range.
    event.preventDefault();
    event.stopPropagation();
    if (clipboardData && ids.length && (!cut || core.canRemove(ids))) {
      writeDataTransferFragment(
        editor,
        clipboardData,
        core.slice(ids) ?? copySlice(editor),
        cut ? 'cut' : 'copy'
      );
      if (cut) core.remove(ids);
    }
    return true;
  };
  function onPaste(event: ClipboardEvent, rawTarget: EventTarget | null) {
    const target = clipboardTarget(rawTarget);
    const focusedBoard = !!target && target === core.focusTarget.current;
    if (
      !focusedBoard &&
      (!hover ||
        !hasEditableTarget(target) ||
        !(host.contains(target) || target.contains(host)))
    ) {
      return false;
    }
    if (
      !event.clipboardData ||
      !core.paste(event.clipboardData, hover, focusedBoard)
    ) {
      return false;
    }
    // native-override: Keep a handled paste out of the parent editor.
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  const onPointerMove = (event: PointerEvent) => {
    hover = { x: event.clientX, y: event.clientY };
  };
  const onPointerLeave = () => {
    hover = null;
  };

  const down = listen(host, 'pointerdown', onPointerMove, true);
  const move = listen(host, 'pointermove', onPointerMove);
  const leave = listen(host, 'pointerleave', onPointerLeave);
  return {
    detach() {
      disarmBridge(false);
      down();
      move();
      leave();
    },
    disarmBridge,
    isBridgeRepeatKey,
    onClipboard: (
      kind: ClipboardKind,
      event: ClipboardEvent,
      rawTarget: EventTarget | null
    ): boolean => {
      const bridged = isBridgeTarget(rawTarget);

      try {
        return kind === 'paste'
          ? onPaste(event, rawTarget)
          : copy(event, rawTarget, kind === 'cut');
      } finally {
        if (bridged) disarmBridge(true);
      }
    },
    onClipboardKeyDown,
    ownsBridge,
  };
};
