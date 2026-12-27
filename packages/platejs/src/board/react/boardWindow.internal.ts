import { isComposingKeyEvent } from '../../dom';
import { writeDOMSelectionPoints } from '../../dom/selection-writes';
import { BOARD_SHAPES_SLOT } from '../boardGeometry.internal';

export const SHAPES_EDITABLE = `[data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] [data-editor="true"][contenteditable="true"]`;

export const isDOMNode = (value: unknown): value is globalThis.Node =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { readonly nodeType?: unknown }).nodeType === 'number';

export const isDOMElement = (value: unknown): value is globalThis.Element =>
  isDOMNode(value) && value.nodeType === 1;

export const isElementFocused = (
  element: globalThis.Element | null
): boolean => {
  if (!element) return false;
  const root = element.getRootNode();
  const active =
    root && 'activeElement' in root
      ? (root as Document | ShadowRoot).activeElement
      : element.ownerDocument?.activeElement;

  return active === element;
};

export type DOMSelectionSnapshot = Readonly<{
  anchorNode: globalThis.Node;
  anchorOffset: number;
  focusNode: globalThis.Node;
  focusOffset: number;
}>;

export const selectionOfTree = (
  tree: Document | ShadowRoot
): globalThis.Selection | null => {
  if ('getSelection' in tree && typeof tree.getSelection === 'function') {
    return tree.getSelection();
  }
  const doc = 'ownerDocument' in tree ? tree.ownerDocument : (tree as Document);

  return doc?.defaultView?.getSelection?.() ?? doc?.getSelection?.() ?? null;
};

export const captureDOMSelection = (
  tree: Document | ShadowRoot
): DOMSelectionSnapshot | null => {
  const sel = selectionOfTree(tree);

  if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) {
    return null;
  }

  return {
    anchorNode: sel.anchorNode,
    anchorOffset: sel.anchorOffset,
    focusNode: sel.focusNode,
    focusOffset: sel.focusOffset,
  };
};

export const writeEditableDOMSelection = (
  editable: HTMLElement,
  range: Readonly<{
    anchor: readonly [globalThis.Node, number];
    focus: readonly [globalThis.Node, number];
  }>
): boolean => {
  const root = editable.getRootNode();
  const tree =
    root.nodeType === 9 || root.nodeType === 11
      ? (root as Document | ShadowRoot)
      : editable.ownerDocument;
  const sel = selectionOfTree(tree);

  if (!sel) return false;
  try {
    writeDOMSelectionPoints(
      sel,
      range.anchor[0],
      range.anchor[1],
      range.focus[0],
      range.focus[1]
    );

    return true;
  } catch {
    return false;
  }
};

export const OPEN_POPUP =
  '[aria-expanded="true"], [popover], [role="dialog"], [role="listbox"], [role="menu"], dialog';

export const isOpenPopupBlockingEscape = (
  target: Element,
  host: HTMLElement | null | undefined
): boolean => {
  const popup = target.closest(OPEN_POPUP);

  return !!popup && (!host || host.contains(popup));
};

export const boardLetterOf = (event: KeyboardEvent): string | undefined => {
  if (
    typeof event.key === 'string' &&
    event.key.length === 1 &&
    /^[a-z]$/i.test(event.key)
  ) {
    return event.key.toLowerCase();
  }
  if (typeof event.code === 'string' && /^Key[A-Z]$/.test(event.code)) {
    return event.code.slice(3).toLowerCase();
  }

  return undefined;
};

export type BoardWindowHandlers = Readonly<{
  cancelDrag: () => boolean;
  disarmClipboardBridge: (restoreFocus: boolean) => void;
  focusTarget: () => HTMLElement | null;
  host: HTMLElement;
  isBridgeRepeatKey: (event: KeyboardEvent) => boolean;
  onAncestorKeyDown: (event: KeyboardEvent, target: Element) => boolean;
  onBlur: () => void;
  onClick: (event: MouseEvent, target: EventTarget | null) => void;
  onClipboard: (
    kind: 'copy' | 'cut' | 'paste',
    event: ClipboardEvent,
    target: EventTarget | null
  ) => boolean | void;
  onClipboardKeyDown: (event: KeyboardEvent, target: Element) => void;
  onDoubleClick: (event: MouseEvent, target: EventTarget | null) => void;
  onKeyDown: (event: KeyboardEvent, target: Element) => boolean;
  onKeyDownTrack: (event: KeyboardEvent, target: EventTarget | null) => void;
  onKeyUp: (event: KeyboardEvent, target: EventTarget | null) => void;
  onPointerDown: (event: PointerEvent, target: EventTarget | null) => void;
  ownsClipboardBridge: (target: EventTarget | null) => boolean;
}>;

const composedTargetOf = (event: Event): EventTarget | null =>
  event.composedPath?.()[0] ?? event.target;

const isShadowRootNode = (node: Node): node is ShadowRoot =>
  node.nodeType === 11 && 'host' in node;

const elementOfTarget = (target: EventTarget | null): Element | null =>
  isDOMElement(target)
    ? target
    : isDOMNode(target)
      ? target.parentElement
      : null;

const containsFlat = (ancestor: Node, descendant: Node | null): boolean => {
  let node: Node | null = descendant;

  while (node) {
    if (ancestor.contains(node)) return true;

    const root = node.getRootNode();

    node = isShadowRootNode(root) ? root.host : null;
  }

  return false;
};

const closestBoard = (
  target: EventTarget | null,
  boards: ReadonlyMap<HTMLElement, BoardWindowHandlers>
): BoardWindowHandlers | undefined => {
  let node = elementOfTarget(target);

  while (node) {
    const host = node.closest<HTMLElement>('[data-board]');

    if (host) {
      const entry = boards.get(host);

      if (entry) return entry;
      node = host.parentElement;
      continue;
    }

    const root = node.getRootNode();

    node = isShadowRootNode(root) ? root.host : null;
  }

  return undefined;
};

type WindowRouter = Readonly<{
  boards: Map<HTMLElement, BoardWindowHandlers>;
  detach: () => void;
}>;

const routers = new WeakMap<Window, WindowRouter>();

const routerFor = (view: Window): WindowRouter => {
  const existing = routers.get(view);

  if (existing) return existing;

  const boards = new Map<HTMLElement, BoardWindowHandlers>();

  const onKeyDown = (event: KeyboardEvent) => {
    let rawTarget = composedTargetOf(event);

    for (const entry of boards.values()) {
      if (entry.ownsClipboardBridge(rawTarget)) {
        if (entry.isBridgeRepeatKey(event)) return;
        entry.disarmClipboardBridge(true);
        rawTarget = entry.focusTarget() ?? rawTarget;
      } else {
        entry.disarmClipboardBridge(false);
      }
    }

    const target = elementOfTarget(rawTarget);

    for (const entry of boards.values()) {
      entry.onKeyDownTrack(event, rawTarget);
    }
    if (event.defaultPrevented || isComposingKeyEvent(event) || !target) {
      return;
    }

    const owner = closestBoard(rawTarget, boards);
    let taken = false;

    if (event.key === 'Escape') {
      const bar = owner
        ? target.closest<HTMLElement>('[data-board-toolbar]')
        : null;
      const inOwnBar =
        !!bar && !!owner && bar.closest('[data-board]') === owner.host;

      if (isOpenPopupBlockingEscape(target, owner?.host)) return;
      for (const entry of boards.values()) {
        if ((!inOwnBar || entry !== owner) && entry.cancelDrag()) {
          taken = true;
          break;
        }
      }
      if (!taken && owner) {
        taken = owner.onKeyDown(event, target);
      }
    } else {
      if (owner) taken = owner.onKeyDown(event, target);
      if (!taken) {
        for (const entry of boards.values()) {
          if (
            entry !== owner &&
            containsFlat(target, entry.host) &&
            entry.onAncestorKeyDown(event, target)
          ) {
            taken = true;
            break;
          }
        }
      }
    }

    if (taken) {
      // native-override: block browser default actions for keyboard shortcuts and Escape cancels already handled by a board
      event.preventDefault();
      event.stopPropagation();

      return;
    }

    owner?.onClipboardKeyDown(event, target);
  };

  const onKeyUp = (event: KeyboardEvent) => {
    const rawTarget = composedTargetOf(event);

    for (const entry of boards.values()) {
      entry.onKeyUp(event, rawTarget);
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    const rawTarget = composedTargetOf(event);

    for (const entry of boards.values()) {
      entry.disarmClipboardBridge(false);
      entry.onPointerDown(event, rawTarget);
    }
  };

  const onBlur = () => {
    for (const entry of boards.values()) {
      entry.disarmClipboardBridge(false);
      entry.onBlur();
    }
  };

  const onClick = (event: MouseEvent) => {
    const rawTarget = composedTargetOf(event);

    for (const entry of boards.values()) {
      entry.onClick(event, rawTarget);
    }
  };

  const onDoubleClick = (event: MouseEvent) => {
    const rawTarget = composedTargetOf(event);

    closestBoard(rawTarget, boards)?.onDoubleClick(event, rawTarget);
  };

  const onClipboard =
    (kind: 'copy' | 'cut' | 'paste') => (event: ClipboardEvent) => {
      const rawTarget = composedTargetOf(event);

      for (const entry of boards.values()) {
        if (entry.ownsClipboardBridge(rawTarget)) {
          entry.onClipboard(kind, event, rawTarget);

          return;
        }
      }

      const owner = closestBoard(rawTarget, boards);

      if (owner) {
        const handled = owner.onClipboard(kind, event, rawTarget);
        if (handled || event.defaultPrevented) return;
      }
      for (const entry of boards.values()) {
        if (entry === owner) continue;
        const handled = entry.onClipboard(kind, event, rawTarget);
        if (handled || event.defaultPrevented) return;
      }
    };

  const onCopy = onClipboard('copy');
  const onCut = onClipboard('cut');
  const onPaste = onClipboard('paste');

  view.addEventListener('keydown', onKeyDown, true);
  view.addEventListener('keyup', onKeyUp, true);
  view.addEventListener('pointerdown', onPointerDown, true);
  view.addEventListener('blur', onBlur);
  view.addEventListener('click', onClick, true);
  view.addEventListener('dblclick', onDoubleClick, true);
  view.addEventListener('copy', onCopy, true);
  view.addEventListener('cut', onCut, true);
  view.addEventListener('paste', onPaste, true);

  const router: WindowRouter = {
    boards,
    detach: () => {
      view.removeEventListener('keydown', onKeyDown, true);
      view.removeEventListener('keyup', onKeyUp, true);
      view.removeEventListener('pointerdown', onPointerDown, true);
      view.removeEventListener('blur', onBlur);
      view.removeEventListener('click', onClick, true);
      view.removeEventListener('dblclick', onDoubleClick, true);
      view.removeEventListener('copy', onCopy, true);
      view.removeEventListener('cut', onCut, true);
      view.removeEventListener('paste', onPaste, true);
      routers.delete(view);
    },
  };

  routers.set(view, router);

  return router;
};

export const attachBoardWindow = (handlers: BoardWindowHandlers) => {
  const view = handlers.host.ownerDocument.defaultView;

  if (!view) return () => {};

  const router = routerFor(view);

  router.boards.set(handlers.host, handlers);

  return () => {
    if (router.boards.get(handlers.host) === handlers) {
      router.boards.delete(handlers.host);
    }
    if (router.boards.size === 0) router.detach();
  };
};
