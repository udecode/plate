import { BOARD_SHAPES_SLOT } from '../boardGeometry.internal';
import type { createBoardCamera } from './boardCamera.internal';
import { attachBoardClipboard } from './boardClipboard.internal';
import { attachBoardGestures } from './boardGesture.internal';
import { attachBoardKeys } from './boardKeys.internal';
import {
  type createBoardLanding,
  FILE_DRAG_EVENTS,
} from './boardLanding.internal';
import type { createBoardTextFit } from './boardTextFit.internal';
import type { BoardViewCore } from './boardViewTypes.internal';
import { mountBoardLiveRegion } from './boardVoice.internal';
import { attachBoardWindow } from './boardWindow.internal';

// Prepending a private layer keeps the pointer-events and fill-host rules below
// every host CSS layer and unlayered stylesheet, and keeps them paired so a
// strict style-src-elem CSP that blocks the sheet still leaves visible shapes
// and handles clickable. Keeping the shape slot origin reset unlayered with
// !important prevents host block-spacing rules (such as
// `[data-editor] > :not(:first-child)`) from offsetting shapes when a relative
// `wrapNode` wrapper is present.
const SHAPE_POINTER_EVENTS_RULE = `@layer board-shapes { :where([data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] > [data-editor="true"] > div) { pointer-events: none; } :where([data-board-shape]) { pointer-events: auto; } :where([data-board-fill-host="true"]) { height: 100%; } } :where([data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] > [data-editor="true"] > div) { border: 0 !important; left: 0 !important; margin: 0 !important; padding: 0 !important; position: absolute !important; top: 0 !important; }`;

const mountedPointerStyles = new WeakMap<
  Document | ShadowRoot,
  { count: number; style: HTMLStyleElement }
>();

const isDocumentRoot = (node: globalThis.Node): node is Document =>
  node.nodeType === 9;

const isShadowRootNode = (node: globalThis.Node): node is ShadowRoot =>
  node.nodeType === 11 && 'host' in node;

const mountPointerStyle = (host: HTMLElement) => {
  const root = host.getRootNode();
  const target = isDocumentRoot(root)
    ? root.head
    : isShadowRootNode(root)
      ? root
      : null;
  const key = isDocumentRoot(root) || isShadowRootNode(root) ? root : null;

  if (!target || !key) {
    const style = host.ownerDocument.createElement('style');

    style.setAttribute('data-board-pointer-events', '');
    style.textContent = SHAPE_POINTER_EVENTS_RULE;
    host.prepend(style);

    return () => {
      style.remove();
    };
  }

  let entry = mountedPointerStyles.get(key);

  if (!entry) {
    const style = host.ownerDocument.createElement('style');

    style.setAttribute('data-board-pointer-events', '');
    style.textContent = SHAPE_POINTER_EVENTS_RULE;
    target.prepend(style);
    entry = { count: 0, style };
    mountedPointerStyles.set(key, entry);
  } else if (!entry.style.isConnected) {
    target.prepend(entry.style);
  }
  entry.count += 1;

  return () => {
    entry.count -= 1;
    if (entry.count === 0) {
      entry.style.remove();
      mountedPointerStyles.delete(key);
    }
  };
};

export const createBoardInput = () => {
  let gestures: ReturnType<typeof attachBoardGestures> | null = null;
  let clipboardBridgeCheck: (node: globalThis.Node | null) => boolean = () =>
    false;
  const attach = (
    node: HTMLElement,
    core: BoardViewCore,
    camera: ReturnType<typeof createBoardCamera>,
    landing: ReturnType<typeof createBoardLanding>,
    textFit: ReturnType<typeof createBoardTextFit>
  ) => {
    const host = node.parentElement;

    if (!host) return undefined;
    camera.attach(host, node);

    const unmountPointerStyle = mountPointerStyle(host);
    const unmountRegion = mountBoardLiveRegion(host.ownerDocument);
    const Observer =
      host.ownerDocument.defaultView?.ResizeObserver ??
      globalThis.ResizeObserver;
    const resizeObserver = Observer ? new Observer(camera.measure) : null;

    resizeObserver?.observe(host);

    const onSelectionChange = () => {
      if (core.editedShape()) textFit.scheduleCaretPan();
    };
    const keys = attachBoardKeys(host, core);

    gestures = attachBoardGestures(host, core, keys.spaceHeld);

    const clipboard = attachBoardClipboard(host, core);
    const activeGestures = gestures;

    clipboardBridgeCheck = clipboard.ownsBridge;
    const detachWindow = attachBoardWindow({
      cancelDrag: keys.cancelDrag,
      disarmClipboardBridge: clipboard.disarmBridge,
      focusTarget: () => core.focusTarget.current,
      host,
      isBridgeRepeatKey: clipboard.isBridgeRepeatKey,
      onAncestorKeyDown: keys.onAncestorKeyDown,
      onBlur: keys.onBlur,
      onClick: activeGestures.onClick,
      onClipboard: clipboard.onClipboard,
      onClipboardKeyDown: clipboard.onClipboardKeyDown,
      onDoubleClick: activeGestures.onDoubleClick,
      onKeyDown: keys.onKeyDown,
      onKeyDownTrack: (event, target) => {
        activeGestures.onModifierKey(event);
        keys.onKeyDownTrack(event, target);
      },
      onKeyUp: (event, target) => {
        activeGestures.onModifierKey(event);
        keys.onKeyUp(event, target);
      },
      onPointerDown: keys.onPointerDown,
      ownsClipboardBridge: clipboard.ownsBridge,
    });

    host.addEventListener('wheel', camera.onWheel, { passive: false });
    host.ownerDocument.addEventListener('selectionchange', onSelectionChange);
    for (const type of FILE_DRAG_EVENTS) {
      host.addEventListener(type, landing.onFileDrag, true);
    }

    return () => {
      detachWindow();
      gestures?.detach();
      gestures = null;
      camera.detach();
      textFit.detach();
      unmountPointerStyle();
      unmountRegion();
      resizeObserver?.disconnect();
      host.removeEventListener('wheel', camera.onWheel);
      host.ownerDocument.removeEventListener(
        'selectionchange',
        onSelectionChange
      );
      for (const type of FILE_DRAG_EVENTS) {
        host.removeEventListener(type, landing.onFileDrag, true);
      }
      keys.detach();
      clipboard.detach();
      clipboardBridgeCheck = () => false;
      landing.cancel();
    };
  };

  return {
    attach,
    get gestures() {
      return gestures;
    },
    isClipboardBridge: (node: globalThis.Node | null) =>
      clipboardBridgeCheck(node),
  };
};
