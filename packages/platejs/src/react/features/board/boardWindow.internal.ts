import { isImeConfirmKeyEvent } from '../../utils/dispatchPlateShortcut.internal';

export const OPEN_POPUP =
  '[aria-expanded="true"], [popover], [role="dialog"], [role="listbox"], [role="menu"], dialog';

export type BoardWindowHandlers = Readonly<{
  cancelDrag: () => boolean;
  host: HTMLElement;
  onAncestorKeyDown: (event: KeyboardEvent, target: Element) => boolean;
  onBlur: () => void;
  onClick: (event: MouseEvent, target: EventTarget | null) => void;
  onClipboard: (
    kind: 'copy' | 'cut' | 'paste',
    event: ClipboardEvent,
    target: EventTarget | null
  ) => void;
  onDoubleClick: (event: MouseEvent, target: EventTarget | null) => void;
  onKeyDown: (event: KeyboardEvent, target: Element) => boolean;
  onKeyDownTrack: (event: KeyboardEvent, target: EventTarget | null) => void;
  onKeyUp: (event: KeyboardEvent, target: EventTarget | null) => void;
  onPointerDown: (event: PointerEvent, target: EventTarget | null) => void;
}>;

export const composedTargetOf = (event: Event): EventTarget | null =>
  event.composedPath?.()[0] ?? event.target;

const elementOfTarget = (target: EventTarget | null): Element | null =>
  target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null;

const containsFlat = (ancestor: Node, descendant: Node | null): boolean => {
  let node: Node | null = descendant;

  while (node) {
    if (ancestor.contains(node)) return true;

    const root = node.getRootNode();

    node =
      typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot
        ? root.host
        : null;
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

    node =
      typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot
        ? root.host
        : null;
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
    const rawTarget = composedTargetOf(event);
    const target = elementOfTarget(rawTarget);

    for (const entry of boards.values()) {
      entry.onKeyDownTrack(event, rawTarget);
    }
    if (event.defaultPrevented || isImeConfirmKeyEvent(event) || !target) {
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
      const barPopup = inOwnBar ? target.closest(OPEN_POPUP) : null;

      if (barPopup && bar?.contains(barPopup)) return;
      if (!target.closest(OPEN_POPUP)) {
        for (const entry of boards.values()) {
          if ((!inOwnBar || entry !== owner) && entry.cancelDrag()) {
            taken = true;
            break;
          }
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

    if (!taken) return;
    // native-override: block browser default actions for keyboard shortcuts and Escape cancels already handled by a board
    event.preventDefault();
    event.stopPropagation();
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
      entry.onPointerDown(event, rawTarget);
    }
  };

  const onBlur = () => {
    for (const entry of boards.values()) {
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
      const owner = closestBoard(rawTarget, boards);

      if (owner) {
        owner.onClipboard(kind, event, rawTarget);

        return;
      }
      for (const entry of boards.values()) {
        entry.onClipboard(kind, event, rawTarget);
        if (event.defaultPrevented) return;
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
