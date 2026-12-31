import { BOARD_SHAPES_SLOT } from '../boardGeometry.internal';
import { attachBoardClipboard } from './boardClipboard.internal';
import { attachBoardGestures } from './boardGesture.internal';
import { attachBoardKeys } from './boardKeys.internal';
import { FILE_DRAG_EVENTS } from './boardLanding.internal';
import type { createBoardTextFit } from './boardTextFit.internal';
import type {
  BoardInteraction,
  BoardViewCore,
} from './boardViewTypes.internal';
import { mountBoardLiveRegion } from './boardVoice.internal';
import {
  listen,
  attachBoardWindow,
  sharedBoardElement,
} from './boardWindow.internal';

// Host spacing rules can offset absolute shapes. Keep the slot reset outside
// the layer so the editor's spacing cannot override it.
const SHAPE_POINTER_EVENTS_RULE = `@layer board-shapes { :where([data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] > [data-editor="true"] > div) { pointer-events: none; } :where([data-board-shape]) { pointer-events: auto; } :where([data-board-fill-host="true"]) { height: 100%; } } :where([data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] > [data-editor="true"] > div) { border: 0 !important; left: 0 !important; margin: 0 !important; padding: 0 !important; position: absolute !important; top: 0 !important; }`;

const styles =
  /*#__PURE__*/
  sharedBoardElement((target: HTMLElement | ShadowRoot) => {
    const style = target.ownerDocument.createElement('style');
    style.dataset.boardPointerEvents = '';
    style.textContent = SHAPE_POINTER_EVENTS_RULE;
    target.prepend(style);
    return style;
  });
function mountPointerStyle(host: HTMLElement) {
  const tree = host.getRootNode();
  return styles.mount(
    tree.nodeType === 9
      ? host.ownerDocument.head
      : tree.nodeType === 11
        ? (tree as ShadowRoot)
        : host
  );
}

export function createInputRouter(resizeChanged: (id: string) => void) {
  let current: BoardInteraction | null = null;
  const notify = (state: BoardInteraction) => {
    if (state.kind === 'resize') resizeChanged(state.shape());
  };
  function cancelInteraction() {
    const held = current;
    if (!held) return false;
    current = null;
    held.cancel();
    notify(held);
    return true;
  }
  function replaceInteraction(next: BoardInteraction) {
    cancelInteraction();
    current = next;
    notify(next);
    return () => {
      if (current !== next) return;
      current = null;
      notify(next);
    };
  }
  let gestures: ReturnType<typeof attachBoardGestures> | null = null;
  let clipboardBridgeCheck: (node: globalThis.Node | null) => boolean = () =>
    false;
  const attach = (
    node: HTMLElement,
    core: BoardViewCore,

    textFit: ReturnType<typeof createBoardTextFit>
  ) => {
    const host = node.parentElement;

    if (!host) return undefined;
    core.attach(host, node);

    const unmountPointerStyle = mountPointerStyle(host);
    const unmountRegion = mountBoardLiveRegion(host.ownerDocument);
    const Observer =
      host.ownerDocument.defaultView?.ResizeObserver ??
      globalThis.ResizeObserver;
    const resizeObserver = Observer ? new Observer(core.measure) : null;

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
      ...keys,
      ...activeGestures,
      ...clipboard,
      disarmClipboardBridge: clipboard.disarmBridge,
      focusTarget: () => core.focusTarget.current,
      host,
      onKeyDownTrack: (event, target) => {
        activeGestures.onModifierKey(event);
        keys.onKeyDownTrack(event, target);
      },
      onKeyUp: (event, target) => {
        activeGestures.onModifierKey(event);
        keys.onKeyUp(event, target);
      },
      ownsClipboardBridge: clipboard.ownsBridge,
    });

    const wheel = listen(host, 'wheel', core.onWheel, { passive: false });
    const selection = listen(
      host.ownerDocument,
      'selectionchange',
      onSelectionChange
    );
    const drag = listen(host, FILE_DRAG_EVENTS, core.onFileDrag, true);
    return () => {
      detachWindow();
      activeGestures.detach();
      gestures = null;
      core.detach();
      textFit.detach();
      unmountPointerStyle();
      unmountRegion();
      resizeObserver?.disconnect();
      wheel();
      selection();
      drag();
      keys.detach();
      clipboard.detach();
      clipboardBridgeCheck = () => false;
      core.cancel();
    };
  };

  return {
    attach,
    cancelInteraction,
    replaceInteraction,
    get current() {
      return current;
    },
    get gestures() {
      return gestures;
    },
    isClipboardBridge: (node: globalThis.Node | null) =>
      clipboardBridgeCheck(node),
  };
}
