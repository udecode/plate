import { isComposingKeyEvent } from '../../dom';
import { BOARD_SHAPES_SLOT } from '../boardGeometry.internal';

export function sharedBoardElement<T extends Node>(
  make: (root: T) => HTMLElement
) {
  const mounted = new WeakMap<T, { element: HTMLElement; count: number }>();
  function mount(root: T) {
    let entry = mounted.get(root);
    if (!entry) {
      entry = { element: make(root), count: 0 };
      mounted.set(root, entry);
    }
    entry.count += 1;
    return () => {
      entry.count -= 1;
      if (!entry.count) {
        entry.element.remove();
        mounted.delete(root);
      }
    };
  }
  return { mount, get: (root: T) => mounted.get(root)?.element };
}

type BoardEvents = WindowEventMap & DocumentEventMap & HTMLElementEventMap;
export function listen<K extends keyof BoardEvents>(
  target: EventTarget,
  names: K | readonly K[],
  handler: (event: BoardEvents[K]) => void,
  options?: boolean | AddEventListenerOptions
) {
  const events = typeof names === 'string' ? [names] : names;
  for (const name of events) {
    target.addEventListener(name, handler as EventListener, options);
  }
  return () => {
    for (const name of events) {
      target.removeEventListener(name, handler as EventListener, options);
    }
  };
}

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

const selectionOfTree = (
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

function closestBoard(
  target: EventTarget | null,
  boards: ReadonlyMap<HTMLElement, BoardWindowHandlers>
) {
  let node = elementOfTarget(target);
  while (node) {
    const found = boards.get(node as HTMLElement);
    if (found) return found;
    const tree = node.getRootNode();
    node = node.parentElement ?? (isShadowRootNode(tree) ? tree.host : null);
  }
  return undefined;
}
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
    const escape = event.key === 'Escape';
    let taken = false;

    if (escape) {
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
    }
    if (!taken && owner) taken = owner.onKeyDown(event, target);
    if (!taken && !escape) {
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
    if (taken) {
      // native-override: block browser default actions for keyboard shortcuts and Escape cancels already handled by a board
      event.preventDefault();
      event.stopPropagation();

      return;
    }

    owner?.onClipboardKeyDown(event, target);
  };

  const capture = <K extends keyof BoardEvents>(
    type: K,
    handler: (event: BoardEvents[K], target: EventTarget | null) => void
  ) => listen(view, type, (e) => handler(e, composedTargetOf(e)), true);
  const dispose = [
    listen(view, 'keydown', onKeyDown, true),
    capture('keyup', (e, t) => {
      for (const entry of boards.values()) entry.onKeyUp(e, t);
    }),
    capture('pointerdown', (e, t) => {
      for (const entry of boards.values()) {
        entry.disarmClipboardBridge(false);
        entry.onPointerDown(e, t);
      }
    }),
    listen(view, 'blur', () => {
      for (const entry of boards.values()) {
        entry.disarmClipboardBridge(false);
        entry.onBlur();
      }
    }),
    capture('click', (e, t) => {
      for (const entry of boards.values()) entry.onClick(e, t);
    }),
    capture('dblclick', (e, t) => closestBoard(t, boards)?.onDoubleClick(e, t)),
    ...(['copy', 'cut', 'paste'] as const).map((kind) =>
      capture(kind, (event, target) => {
        const handle = (entry: BoardWindowHandlers) =>
          entry.onClipboard(kind, event, target) || event.defaultPrevented;
        for (const entry of boards.values()) {
          if (entry.ownsClipboardBridge(target)) {
            handle(entry);
            return;
          }
        }
        const owner = closestBoard(target, boards);
        if (owner && handle(owner)) return;
        for (const entry of boards.values()) {
          if (entry !== owner && handle(entry)) return;
        }
      })
    ),
  ];
  const router: WindowRouter = {
    boards,
    detach: () => {
      for (const remove of dispose) remove();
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
