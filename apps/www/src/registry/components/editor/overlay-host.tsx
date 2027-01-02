'use client';

import { cn } from 'cn';
import { getEditableElement, resolveWindow } from 'platejs/dom';
import { useOptionalEditor } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  createTimer,
  listen,
  readEditorMobileInsetBottom,
  resolveKeyboardAwareAvailableHeight,
  scrollAncestorsBy,
  softKeyboardUp,
  virtualKeyboardHeight,
  virtualKeyboardOf,
  VISUAL_VIEWPORT_PADDING_PX,
} from '@/registry/components/editor/keyboard-bar';
import { observeResize } from '@/registry/lib/resize-observer';

export type OverlaySide = 'bottom' | 'left' | 'right' | 'top';
export type OverlayAlign = 'center' | 'end' | 'start';
export type Box = Readonly<Record<OverlaySide, number>>;

/** What an overlay sits beside: an element, or a box that a function reads. */
export type OverlayAnchor =
  | Element
  | {
      /** Decides the container, and what moves or clips it moves or clips the box. */
      contextElement?: Element;
      /** Null keeps the overlay out of sight until there is a box. */
      getBoundingClientRect: () => Box | null;
      /** Runs when the page moved, so a box from before that is wrong. */
      invalidate?: () => void;
    };

/** An `instanceof` check fails for a node of another window, such as one in an iframe. */
export const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && !!value && 'nodeType' in value;
const isShadowRoot = (node: Node | null): node is ShadowRoot =>
  node?.nodeType === 11 && 'host' in node;

export const elementOf = (target: unknown): Element | null =>
  isNode(target)
    ? target.nodeType === 1
      ? (target as Element)
      : target.parentElement
    : null;
export const holds = (outer: Node | null | undefined, target: unknown) =>
  !!outer && isNode(target) && outer.contains(target);
export const contextOf = (anchor: OverlayAnchor | null): Element | null =>
  isNode(anchor) ? anchor : (anchor?.contextElement ?? null);

/** The parent that an element shows in, across slots and shadow roots. */
export function flatParentOf(element: Element): Element | null {
  const parent = element.assignedSlot ?? element.parentNode;

  return isShadowRoot(parent)
    ? parent.host
    : parent?.nodeType === 1
      ? (parent as Element)
      : null;
}

/** A modal dialog makes everything outside of it inert, so its overlays go inside of it. */
export function resolveOverlayPortalContainer(
  anchor: Element | null | undefined
): Element | DocumentFragment | null {
  if (!anchor) return null;

  const modal = anchor.closest(
    'dialog[open], [role="dialog"][aria-modal="true"], [data-slot="dialog-content"]'
  );
  if (modal) return modal;

  const root = anchor.getRootNode();
  if (!isShadowRoot(root)) return anchor.ownerDocument?.body ?? null;

  // The outermost element of the shadow tree carries its theme.
  let top = anchor;
  while (top.parentElement) top = top.parentElement;

  return top === anchor ? root : top;
}

const noSubscribe = () => () => {};
const getClientBody = () => document.body;
const getServerBody = () => null;

export function useOverlayPortalContainer(
  node: Node | null | undefined,
  container?: Element | DocumentFragment | null,
  fallbackNode?: Node | null
): Element | DocumentFragment | null {
  const editor = useOptionalEditor();
  const body = React.useSyncExternalStore(
    noSubscribe,
    getClientBody,
    getServerBody
  );
  if (container) return container;

  for (const each of [
    node,
    fallbackNode,
    editor && getEditableElement(editor),
  ]) {
    if (!each) continue;
    const found =
      each.nodeType === 9
        ? (each as Document).body
        : (resolveOverlayPortalContainer(elementOf(each)) ??
          each.ownerDocument?.body);
    if (found) return found;
  }

  return (editor && resolveWindow(editor)?.document.body) ?? body;
}

const isSet = (value: string | undefined) => !!value && value !== 'none';
const isContainingBlock = (style: CSSStyleDeclaration) =>
  isSet(style.transform) ||
  isSet(style.perspective) ||
  isSet(style.filter) ||
  isSet(style.getPropertyValue('backdrop-filter')) ||
  /\b(content|layout|paint|strict)\b/.test(style.contain ?? '') ||
  /\b(filter|perspective|transform)\b/.test(style.willChange ?? '');

type Clipper = Readonly<{ element: Element; x: boolean; y: boolean }>;

/** The elements that cut off another one, from the inside out, and the one that its `position: fixed` starts from. */
export function surroundingsOf(element: Element, stop?: Element | null) {
  const clippers: Clipper[] = [];
  let origin: Element | null = null;
  const { body, defaultView: view, documentElement } = element.ownerDocument;
  if (!view) return { clippers, origin };
  let { position } = view.getComputedStyle(element);

  for (
    let each = flatParentOf(element);
    each && each !== stop && each !== body && each !== documentElement;
    each = flatParentOf(each)
  ) {
    const style = view.getComputedStyle(each);
    const isOrigin = isContainingBlock(style);
    const isPositioned = /absolute|fixed|relative|sticky/.test(style.position);
    if (isOrigin) origin ??= each;
    else if (position === 'fixed') continue;
    else if (position === 'absolute' && !isPositioned) continue;

    ({ position } = style);
    if (/^(contents|inline)$/.test(style.display)) continue;
    const clips = /auto|clip|hidden|overlay|scroll/;
    const x = clips.test(style.overflowX);
    const y = clips.test(style.overflowY);
    if (x || y) clippers.push({ element: each, x, y });
  }

  return { clippers, origin };
}

type InnerBox = Box & Readonly<{ scaleX: number; scaleY: number }>;

/** The box inside of an element's borders and scrollbars. */
function innerBoxOf(element: Element): InnerBox {
  const box = element.getBoundingClientRect();
  const { clientHeight, clientLeft, clientTop, clientWidth } = element;
  const { offsetHeight, offsetWidth } = element as Partial<HTMLElement>;
  const scaleX = offsetWidth && box.width > 0 ? box.width / offsetWidth : 1;
  const scaleY = offsetHeight && box.height > 0 ? box.height / offsetHeight : 1;
  const left = box.left + clientLeft * scaleX;
  const top = box.top + clientTop * scaleY;

  return {
    bottom: clientHeight ? top + clientHeight * scaleY : box.bottom,
    left,
    right: clientWidth ? left + clientWidth * scaleX : box.right,
    scaleX,
    scaleY,
    top,
  };
}

/** What is left of a box inside of the elements that clip it. */
export function clipBox(box: Box, clippers: readonly Clipper[]): Box {
  let { bottom, left, right, top } = box;

  for (const { element, x, y } of clippers) {
    const clip = innerBoxOf(element);
    // A box without a size belongs to a wrapper that does not lay out its content.
    if (clip.right <= clip.left || clip.bottom <= clip.top) continue;
    if (x) {
      left = Math.max(left, clip.left);
      right = Math.min(right, clip.right);
    }
    if (y) {
      top = Math.max(top, clip.top);
      bottom = Math.min(bottom, clip.bottom);
    }
  }

  return { bottom, left, right, top };
}

/** The page without its scrollbars. A soft keyboard covers a part of it. */
export function pageBoxOf(doc: Document): Box {
  const { clientHeight, clientWidth } = doc.documentElement;

  return {
    bottom: clientHeight || (doc.defaultView?.innerHeight ?? 0),
    left: 0,
    right: clientWidth || (doc.defaultView?.innerWidth ?? 0),
    top: 0,
  };
}

/** The part of the page that a soft keyboard and a pinch zoom leave on the screen. */
function screenBoxOf(doc: Document): Box {
  const vkHeight = virtualKeyboardHeight(doc.defaultView);
  const viewport = doc.defaultView?.visualViewport;
  if (!viewport) {
    const page = pageBoxOf(doc);
    return vkHeight > 0
      ? { ...page, bottom: Math.max(page.top, page.bottom - vkHeight) }
      : page;
  }
  const { height, offsetLeft: left, offsetTop: top, width } = viewport;

  return {
    bottom: Math.max(top, top + height - vkHeight),
    left,
    right: left + width,
    top,
  };
}

const misses = (from: number, to: number, low: number, high: number) =>
  from === to ? from < low || from > high : to <= low || from >= high;
const isApart = (a: Box, b: Box) =>
  misses(a.top, a.bottom, b.top, b.bottom) ||
  misses(a.left, a.right, b.left, b.right);

const EDGE = 8;
const OPPOSITE = {
  bottom: 'top',
  center: 'center',
  end: 'start',
  left: 'right',
  right: 'left',
  start: 'end',
  top: 'bottom',
} as const;
const clamp = (low: number, value: number, high: number) =>
  Math.max(low, Math.min(value, high));

type Collision = 'dock' | 'flip' | 'none';
type Placement = Readonly<{
  align: OverlayAlign;
  alignOffset: number;
  collision: Collision;
  offset: number;
  side: OverlaySide;
}>;

/** Beside the anchor or on its other side, and moved along it to stay on the page. */
function placeBeside(
  anchor: Box,
  { height, width }: Readonly<{ height: number; width: number }>,
  {
    dock,
    isRtl,
    page,
    slide,
  }: { isRtl: boolean } & Record<'dock' | 'page' | 'slide', Box>,
  { align, alignOffset, collision, offset, side }: Placement
) {
  const isStacked = side === 'top' || side === 'bottom';
  const [low, high] = isStacked
    ? (['left', 'right'] as const)
    : (['top', 'bottom'] as const);
  const length = isStacked ? height : width;
  const across = isStacked ? width : height;
  const room = {
    bottom: page.bottom - anchor.bottom,
    left: anchor.left - page.left,
    right: page.right - anchor.right,
    top: anchor.top - page.top,
  };
  const canFlip =
    collision === 'flip' &&
    room[side] < length + offset + EDGE &&
    room[OPPOSITE[side]] > room[side];
  const at = canFlip ? OPPOSITE[side] : side;

  const physical = (to: OverlayAlign) =>
    isRtl && isStacked ? OPPOSITE[to] : to;
  const along = (to: OverlayAlign) =>
    ({
      center: (anchor[low] + anchor[high] - across) / 2,
      end: anchor[high] - across - alignOffset,
      start: anchor[low] + alignOffset,
    })[physical(to)];
  const fits = (to: OverlayAlign) =>
    along(to) >= page[low] + EDGE && along(to) + across <= page[high] - EDGE;
  const to =
    collision === 'flip' && !fits(align) && fits(OPPOSITE[align])
      ? OPPOSITE[align]
      : align;
  const cross = clamp(
    anchor[low] - across,
    clamp(slide[low], along(to), slide[high] - across),
    anchor[high]
  );

  const isAfter = at === 'bottom' || at === 'right';
  let spot = isAfter ? anchor[at] + offset : anchor[at] - offset - length;
  if (collision === 'dock') {
    // It stops at the edge of the page, and never leaves its anchor for that.
    spot = isAfter
      ? Math.max(anchor[OPPOSITE[at]], Math.min(spot, dock[at] - EDGE - length))
      : Math.min(
          anchor[OPPOSITE[at]] - length,
          Math.max(spot, dock[at] + EDGE)
        );
  }

  const share = { center: '50%', end: '100%', start: '0%' }[physical(to)];
  const near = isAfter ? '0%' : '100%';

  return {
    align: to,
    origin: isStacked ? `${share} ${near}` : `${near} ${share}`,
    side: at,
    x: isStacked ? cross : spot,
    y: isStacked ? spot : cross,
  };
}

/** The text column of a padded boundary, such as an editor, as far as a popup has the room to stay in it. */
function columnOf(boundary: Element, page: Box, width: number): Box {
  const { paddingLeft = '', paddingRight = '' } =
    boundary.ownerDocument.defaultView?.getComputedStyle(boundary) ?? {};
  const box = innerBoxOf(boundary);
  const shown = clipBox(page, [{ element: boundary, x: true, y: true }]);
  const wishes = [paddingLeft, paddingRight].map((padding) =>
    Math.max(EDGE, Number.parseFloat(padding) || 0)
  );
  const spare = Math.max(0, shown.right - shown.left - width);
  const extra = wishes[0] + wishes[1] - 2 * EDGE;
  const base = Math.min(EDGE, Math.floor(spare / 2));
  const share = extra ? clamp(0, (spare - 2 * EDGE) / extra, 1) : 0;
  const [left, right] =
    box.right > box.left
      ? wishes.map((wish) => Math.floor(base + (wish - EDGE) * share))
      : [EDGE, EDGE];

  return {
    bottom: shown.bottom - EDGE,
    left: shown.left + left,
    right: shown.right - right,
    top: shown.top + EDGE,
  };
}

/** The scroll area whose edge a docked overlay stays on. */
function dockBoxOf(
  context: Element | null,
  boundary: Element | null | undefined,
  page: Box
): Box {
  const view = context?.ownerDocument.defaultView;
  if (!view) return page;
  const container =
    boundary ?? context?.closest('[data-slot="editor-container"]');
  let area = boundary;
  let bottom = view.innerHeight;

  for (
    let each = container ?? context?.parentElement;
    each && each !== view.document.body;
    each = each.parentElement
  ) {
    if (
      // A table that scrolls sideways computes to `overflow-y: auto` as well.
      each.matches('[data-table-scroll="true"]') ||
      !/auto|scroll|overlay/.test(view.getComputedStyle(each).overflowY)
    ) {
      continue;
    }
    if (each === boundary) break;
    const box = each.getBoundingClientRect();
    const isScrollable = each.scrollHeight > each.clientHeight + 1;
    const isArea =
      isScrollable ||
      (each !== container && box.height >= 240 && box.bottom <= bottom + 2);
    if (
      !isArea ||
      box.bottom <= 0 ||
      (!isScrollable && box.bottom > bottom + 2) ||
      box.top >= bottom
    ) {
      continue;
    }
    bottom = Math.min(bottom, box.bottom);
    area = each;
  }

  return area ? clipBox(page, [{ element: area, x: true, y: true }]) : page;
}

function openPopoverOf(element: Element | null) {
  try {
    return element?.closest(':popover-open') ?? null;
  } catch {
    // An engine without popovers does not know the selector.
    return null;
  }
}

/** The kind of overlay that an element is in. An overlay that opens from there has to show above it. */
export const overlayLayerOf = (element: Element | null) =>
  openPopoverOf(element)
    ? 'top-layer'
    : element?.closest('[data-slot="popover-content"]')
      ? 'popover'
      : 'none';

/** Puts an element above the browser's own top layer, and returns false when the page refused that. */
function promote(element: HTMLElement) {
  try {
    element.setAttribute('popover', 'manual');
    element.showPopover();
  } catch {
    // The check below handles an engine without popovers.
  }
  // A `beforetoggle` listener can cancel this without an error, and a closed
  // popover has no box.
  if (openPopoverOf(element) === element) return true;
  element.removeAttribute('popover');

  return false;
}

/**
 * Tells when something else on the page moves an element, which sends no event.
 * It cuts the area that the browser watches to the box of the element, so any
 * move changes how much of it is inside.
 */
function watchPlace(element: Element, onMove: () => void) {
  const doc = element.ownerDocument;
  const Observer = doc.defaultView?.IntersectionObserver;
  if (!Observer) return () => {};

  let observer: IntersectionObserver;
  let isStopped = false;
  const arm = (share = 1) => {
    const { bottom, left, right, top } = element.getBoundingClientRect();
    const page = pageBoxOf(doc);
    const edges = [top, page.right - right, page.bottom - bottom, left];
    let isArmed = false;
    observer = new Observer(
      ([entry]) => {
        // Firefox and WebKit still call an observer that was disconnected in the same frame.
        if (isStopped || !entry) return;
        const { intersectionRatio: ratio } = entry;
        const isClipped = !isArmed && Math.abs(ratio - share) > 0.001;
        if (!isArmed && !isClipped) {
          isArmed = true;
          return;
        }
        observer.disconnect();
        arm(isClipped ? ratio : 1);
        if (!isClipped) onMove();
      },
      {
        root: doc,
        rootMargin: edges.map((edge) => `${-Math.floor(edge)}px`).join(' '),
        threshold: [share, Math.min(1, share + 0.001)],
      }
    );
    observer.observe(element);
  };
  arm();

  return () => {
    isStopped = true;
    observer.disconnect();
  };
}

/** Whether a menu, a listbox or a dialog that a popover did not open from may want the Escape key. */
export function hasOtherOverlay(
  content: Element | null,
  anchor: Element | null
) {
  const doc = (content ?? anchor)?.ownerDocument;
  const layers = doc?.querySelectorAll(
    '[role="menu"], [role="listbox"], [role="alertdialog"], [role="dialog"]'
  );

  return [...(layers ?? [])].some(
    (layer) =>
      layer !== content &&
      !layer.hasAttribute('hidden') &&
      !holds(layer, anchor) &&
      !(layer.matches('[role="dialog"]') && holds(content, layer))
  );
}

export function runWithOutsideFocusRestore(
  rootEl: Element | null | undefined,
  callback: () => void
) {
  rootEl?.setAttribute('data-editor-outside-focus-restore', '');
  try {
    callback();
  } finally {
    rootEl?.removeAttribute('data-editor-outside-focus-restore');
  }
}

/** Hands a node to every ref, and takes it back the way each ref wants. */
export function useComposedRef<T>(
  first: React.Ref<T> | undefined,
  second: React.Ref<T>
): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      const cleanups = [first, second].map((ref) => {
        if (typeof ref === 'function') return ref(node) ?? (() => ref(null));
        if (ref) ref.current = node;
        return () => {
          if (ref) ref.current = null;
        };
      });

      return () => {
        for (const cleanup of cleanups) cleanup();
      };
    },
    [first, second]
  );
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

type UnscaledPlace = Readonly<{
  box: Box | null;
  container: Element | DocumentFragment;
  scale: number;
}>;
/**
 * The part of the screen that shows an element with something transformed
 * around it, such as a zoom, for controls that must not scale with it. Null
 * without one, when they can stay next to the element.
 */
export function useUnscaledPlace(host: HTMLElement | null, enabled: boolean) {
  const [place, setPlace] = React.useState<UnscaledPlace | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!host || !enabled) return undefined;

    const doc = host.ownerDocument;
    let key = '';
    const watched = new Map<Element, () => void>();
    const syncResizeWatchers = (targets: readonly Element[]) => {
      const nextSet = new Set(targets);
      for (const [el, stop] of watched) {
        if (!nextSet.has(el)) {
          stop();
          watched.delete(el);
        }
      }
      for (const el of nextSet) {
        if (!watched.has(el)) {
          watched.set(el, observeResize(el, measure));
        }
      }
    };
    const measure = () => {
      const container = resolveOverlayPortalContainer(host) ?? doc.body;
      const stop = 'nodeType' in container ? (container as Element) : null;
      let zoom: Element | null = null;
      for (let each: Element | null = host; each;) {
        each = surroundingsOf(each, stop).origin;
        zoom = each ?? zoom;
      }
      const { clippers } = surroundingsOf(zoom ?? host, stop);
      syncResizeWatchers([
        host,
        ...(zoom ? [zoom] : []),
        ...clippers.map((clipper) => clipper.element),
      ]);
      const { height = 0, width = 0 } = zoom?.getBoundingClientRect() ?? {};
      const box = zoom && {
        ...clipBox(pageBoxOf(doc), [
          { element: zoom, x: true, y: true },
          ...clippers,
        ]),
      };
      const isShown =
        box && height && width && box.right > box.left && box.bottom > box.top;
      const scale =
        height / ((zoom as HTMLElement | null)?.offsetHeight || height);
      const next = JSON.stringify([!!zoom, isShown && box, scale]);
      if (next === key) return;
      key = next;
      setPlace(
        zoom && { box: isShown ? box : null, container, scale: scale || 1 }
      );
    };
    measure();
    const on = { capture: true, passive: true };
    const stops = [
      listen([doc.defaultView], 'resize scroll transitionend', measure, on),
      watchPlace(host, measure),
      () => {
        for (const stop of watched.values()) stop();
        watched.clear();
      },
    ];

    return () => stops.forEach((stop) => stop());
  }, [enabled, host]);

  return enabled ? place : null;
}

export type FloatingToolbarYieldMode = 'all' | 'desktop';
export type FloatingToolbarSurface = 'desktop' | 'keyboard';
export type FloatingToolbarYieldSnapshot = {
  dismissActive: boolean;
  dismissSeq: number;
  yielded: boolean;
};

/** An open overlay of an editor. A `yields` of false leaves the floating toolbars open. */
type OverlayEntry = {
  dismissOnClose: boolean;
  yields: FloatingToolbarYieldMode | false;
};
type ToolbarEntry = { element: HTMLElement; kind: 'fixed' | 'floating' };
type EditorOverlays = {
  entries: Set<OverlayEntry>;
  listeners: Set<() => void>;
  snapshots: Record<FloatingToolbarSurface, FloatingToolbarYieldSnapshot>;
  toolbars: ToolbarEntry[];
};

const NO_YIELD: FloatingToolbarYieldSnapshot = {
  dismissActive: false,
  dismissSeq: 0,
  yielded: false,
};
const editorOverlays = new WeakMap<object, EditorOverlays>();

export function overlaysOf(editor: object): EditorOverlays {
  let overlays = editorOverlays.get(editor);
  if (!overlays) {
    overlays = {
      entries: new Set(),
      listeners: new Set(),
      snapshots: { desktop: NO_YIELD, keyboard: NO_YIELD },
      toolbars: [],
    };
    editorOverlays.set(editor, overlays);
  }

  return overlays;
}

function publish({ entries, listeners, snapshots }: EditorOverlays) {
  const all = [...entries];
  const dismissActive = all.some((entry) => entry.dismissOnClose);
  const last = snapshots.desktop;
  const dismissSeq =
    last.dismissSeq + (last.dismissActive && !dismissActive ? 1 : 0);

  for (const surface of ['desktop', 'keyboard'] as const) {
    const yielded = all.some(({ yields }) =>
      surface === 'desktop' ? yields : yields === 'all'
    );
    const shown = snapshots[surface];
    if (
      shown.yielded !== yielded ||
      shown.dismissActive !== dismissActive ||
      shown.dismissSeq !== dismissSeq
    ) {
      snapshots[surface] = { dismissActive, dismissSeq, yielded };
    }
  }
  for (const listener of listeners) listener();
}

function useOverlayEntry(active: boolean, options: OverlayEntry) {
  const { dismissOnClose, yields } = options;
  const editor = useOptionalEditor();
  const [entry] = React.useState(() => ({ ...options }));

  // The entry stays while its options change, because its removal counts as a close.
  useIsomorphicLayoutEffect(() => {
    Object.assign(entry, { dismissOnClose, yields });
    if (editor && overlaysOf(editor).entries.has(entry)) {
      publish(overlaysOf(editor));
    }
  }, [dismissOnClose, editor, entry, yields]);
  useIsomorphicLayoutEffect(() => {
    if (!editor || !active) return undefined;

    const overlays = overlaysOf(editor);
    overlays.entries.add(entry);
    publish(overlays);

    return () => {
      overlays.entries.delete(entry);
      publish(overlays);
    };
  }, [active, editor, entry]);
}

function useOverlaySnapshot<T>(read: (overlays: EditorOverlays) => T, none: T) {
  const editor = useOptionalEditor();

  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        const listeners = editor && overlaysOf(editor).listeners;
        listeners?.add(onChange);

        return () => {
          listeners?.delete(onChange);
        };
      },
      [editor]
    ),
    () => (editor ? read(overlaysOf(editor)) : none),
    () => none
  );
}

export const useYieldFloatingToolbar = (
  active: boolean,
  options?: { dismissOnClose?: boolean; mode?: FloatingToolbarYieldMode }
) =>
  useOverlayEntry(active, {
    dismissOnClose: options?.dismissOnClose ?? false,
    yields: options?.mode ?? 'all',
  });

export const useEditorOverlay = (active: boolean) =>
  useOverlayEntry(active, { dismissOnClose: false, yields: false });

export const useEditorOverlayOpen = () =>
  useOverlaySnapshot(
    ({ entries }) => [...entries].some(({ yields }) => !yields),
    false
  );

export const useFloatingToolbarYielded = (surface: FloatingToolbarSurface) =>
  useOverlaySnapshot(({ snapshots }) => snapshots[surface], NO_YIELD);

const PARKED = 'translate(0, -200%)';
const MAX_READS = 10;
const SLOW_READ_MS = 100;
const REVEAL_DELAY_MS = 200;

export type OverlayHostProps = Omit<
  React.ComponentProps<'div'>,
  'onAbort' | 'popover' | 'ref'
> &
  Partial<Placement> & {
    anchor: OverlayAnchor | null;
    /** The overlay slides along its anchor to stay in this element. */
    boundary?: Element | null;
    container: Element | DocumentFragment;
    /** `clamp` keeps the overlay above a soft keyboard, and `reveal` scrolls its anchor there too. */
    keyboard?: 'clamp' | 'reveal';
    /** The part of the page that the overlay may use. */
    limits?: () => Box | undefined;
    /** Hides the overlay while its anchor is scrolled out of view, and tells its owner. */
    onClip?: (isClipped: boolean) => void;
    /** Runs once for each anchor, after the overlay moved beside it. */
    onPlaced?: () => void;
    open?: boolean;
    /** Places the overlay again when it changes. */
    repositionKey?: unknown;
  };

/** Keeps its child beside an anchor. It writes the place to the DOM, so a scroll renders nothing. */
export function OverlayHost({
  align = 'center',
  alignOffset = 0,
  anchor,
  boundary,
  children,
  className,
  collision = 'flip',
  container,
  keyboard,
  limits,
  offset = 4,
  onClip,
  onPlaced,
  open = true,
  repositionKey,
  side = 'bottom',
  style,
  ...props
}: OverlayHostProps) {
  const editor = useOptionalEditor();
  const hostRef = React.useRef<HTMLDivElement>(null);
  const placeRef = React.useRef<(() => void) | null>(null);
  const placedForRef = React.useRef<OverlayAnchor | null>(null);

  const place = React.useEffectEvent(
    (
      host: HTMLElement,
      box: Box,
      around: ReturnType<typeof surroundingsOf> | null
    ) => {
      const doc = host.ownerDocument;
      const context = contextOf(anchor);
      const screen = clipBox(screenBoxOf(doc), around?.clippers ?? []);
      const page = limits?.() ?? screen;
      const { height, width } = host.getBoundingClientRect();
      const slide = boundary
        ? columnOf(boundary, page, width)
        : {
            bottom: page.bottom - EDGE,
            left: page.left + EDGE,
            right: page.right - EDGE,
            top: page.top + EDGE,
          };
      const dock =
        collision === 'dock' ? dockBoxOf(context, boundary, page) : page;
      const next = placeBeside(
        box,
        { height, width },
        {
          dock,
          isRtl: doc.defaultView?.getComputedStyle(host).direction === 'rtl',
          page,
          slide,
        },
        { align, alignOffset, collision, offset, side }
      );

      let { y } = next;
      const inset = readEditorMobileInsetBottom(doc);
      if (keyboard && (inset > 0 || softKeyboardUp(doc))) {
        const padding =
          keyboard === 'reveal' ? VISUAL_VIEWPORT_PADDING_PX : EDGE;
        const top =
          collision === 'dock'
            ? Math.max(screen.top + padding, dock.top + EDGE)
            : screen.top + padding;
        const lowest = screen.bottom - inset - padding - height;
        y = Math.max(top, Math.min(y, lowest));
      }

      const free =
        next.side === 'bottom'
          ? page.bottom - y
          : next.side === 'top'
            ? y + height - page.top
            : Number.POSITIVE_INFINITY;
      const available = Math.min(
        free - EDGE,
        page.bottom - page.top - 2 * EDGE
      );
      const shown = keyboard
        ? resolveKeyboardAwareAvailableHeight(doc, available, {
            minVisualHeight: keyboard === 'reveal' ? 0 : undefined,
            paddingMultiplier: keyboard === 'reveal' ? 2 : 1,
          })
        : available;
      const ratio = doc.defaultView?.devicePixelRatio || 1;
      const snap = (value: number) => Math.round(value * ratio) / ratio;
      const from = around?.origin ? innerBoxOf(around.origin) : null;
      const scaleX = from?.scaleX ?? 1;
      const scaleY = from?.scaleY ?? 1;

      host.style.transform = `translate(${snap((next.x - (from?.left ?? 0)) / scaleX)}px, ${snap((y - (from?.top ?? 0)) / scaleY)}px)`;
      const values = {
        '--floating-popover-anchor-width': (box.right - box.left) / scaleX,
        '--floating-popover-available-height': shown / scaleY,
        '--floating-popover-boundary-width': boundary
          ? Math.max(
              0,
              Math.floor(
                (boundary.getBoundingClientRect().width - 2 * EDGE) / scaleX
              )
            )
          : null,
        '--popover-available-height': shown / scaleY,
      };
      for (const [name, value] of Object.entries(values)) {
        if (value === null) host.style.removeProperty(name);
        else host.style.setProperty(name, `${value}px`);
      }
      host.style.setProperty('--transform-origin', next.origin);
      host.firstElementChild?.setAttribute('data-align', next.align);
      host.firstElementChild?.setAttribute('data-side', next.side);

      return next.y - y;
    }
  );
  const tellClip = React.useEffectEvent((isClipped: boolean) =>
    onClip?.(isClipped)
  );
  const tellPlaced = React.useEffectEvent(() => {
    if (placedForRef.current === anchor) return;
    placedForRef.current = anchor;
    onPlaced?.();
  });
  const clips = !!onClip;

  React.useLayoutEffect(() => {
    const host = hostRef.current;
    const doc = host?.ownerDocument;
    const view = doc?.defaultView;
    if (!host || !doc || !view || !anchor || !open) return undefined;

    const context = contextOf(anchor);
    const needsTop = overlayLayerOf(context) === 'top-layer';
    const isOnTop = needsTop && promote(host);
    const failedTop = needsTop && !isOnTop;
    // Nothing on the page clips or moves what is in the top layer.
    const around = isOnTop ? null : surroundingsOf(host);
    const clippers = context ? surroundingsOf(context).clippers : [];
    const inView = context && [
      ...clippers,
      { element: context, x: false, y: true },
    ];
    let frame = 0;
    let isMoved = false;
    let reads = 0;
    let lift = 0;
    let wasClipped: boolean | null = null;
    const slowRead = createTimer();
    const revealSoon = createTimer();

    const run = () => {
      view.cancelAnimationFrame(frame);
      slowRead.stop();
      frame = 0;

      const box = anchor.getBoundingClientRect();
      if (box) {
        isMoved = false;
        reads = 0;
        lift = place(host, box, around);
      } else {
        host.style.transform = PARKED;
        reads += 1;
        // A block that renders again has no box for a moment, and nothing tells when it gets one.
        if (reads <= MAX_READS) frame = view.requestAnimationFrame(run);
        else slowRead.start(run, SLOW_READ_MS);
      }
      if (clips || failedTop) {
        const isAway =
          clips &&
          (box
            ? !!inView && isApart(box, clipBox(pageBoxOf(doc), inView))
            : isMoved);
        // What stays below the top layer is behind the overlay of its anchor.
        const isClipped = isAway || failedTop;
        host.style.visibility = isClipped ? 'hidden' : '';
        host.style.pointerEvents = isClipped ? 'none' : '';
        host.inert = failedTop;
        host.toggleAttribute('data-clipped', isClipped);
        if (clips && isClipped !== wasClipped) tellClip(isClipped);
        wasClipped = isClipped;
      }
      if (box && !failedTop) tellPlaced();
    };
    const later = () => {
      reads = 0;
      if (!frame) frame = view.requestAnimationFrame(run);
    };
    const onMove = () => {
      reads = 0;
      isMoved = true;
      if (!isNode(anchor)) anchor.invalidate?.();
      run();
    };
    const reveal = (delay: number) => {
      if (keyboard !== 'reveal' || !softKeyboardUp(doc)) return;
      revealSoon.start(() => {
        if (!softKeyboardUp(doc) || Math.abs(lift) <= 1) return;
        scrollAncestorsBy(context, lift);
        run();
      }, delay);
    };

    placeRef.current = run;
    run();
    reveal(0);

    const on = { capture: true, passive: true };
    const onScroll = ({ currentTarget, target }: Event) => {
      if (holds(host, target)) return;
      const isPage = target === currentTarget || target === doc;
      let each = context;
      while (each && each !== target) each = flatParentOf(each);
      if (each || !context || isPage) onMove();
    };
    // A scroll inside of a shadow root does not reach the window.
    const roots: EventTarget[] = [view];
    for (
      let root = context?.getRootNode() ?? null;
      isShadowRoot(root);
      root = root.host.getRootNode()
    ) {
      roots.push(root);
    }
    const sizeOf = (element: Element | null) =>
      `${element?.clientWidth} ${element?.clientHeight}`;
    let size = sizeOf(context);
    const onViewport = () => {
      onMove();
      reveal(REVEAL_DELAY_MS);
    };
    const stops = [
      listen(roots, 'scroll', onScroll, on),
      listen([view], 'resize', onMove, on),
      listen([view.visualViewport], 'resize scroll', onViewport, on),
      listen([virtualKeyboardOf(view)], 'geometrychange', onViewport, on),
      observeResize([host, context], () => {
        // An observer also reports the first size, which moved nothing.
        if (size === sizeOf(context)) run();
        else onMove();
        size = sizeOf(context);
      }),
      ...[context, ...clippers.map(({ element }) => element)].map((each) =>
        each ? watchPlace(each, onMove) : () => {}
      ),
    ];
    const unsubscribe = editor?.subscribe(later);

    return () => {
      unsubscribe?.();
      for (const stop of stops) stop();
      revealSoon.stop();
      slowRead.stop();
      view.cancelAnimationFrame(frame);
      placeRef.current = null;
      host.style.transform = PARKED;
      host.style.visibility = '';
      host.style.pointerEvents = '';
      host.inert = false;
      host.removeAttribute('data-clipped');
      if (openPopoverOf(host) === host) host.hidePopover();
      host.removeAttribute('popover');
    };
  }, [anchor, clips, container, editor, keyboard, open]);

  React.useLayoutEffect(() => {
    placeRef.current?.();
  }, [align, alignOffset, boundary, collision, offset, repositionKey, side]);

  return createPortal(
    <div
      ref={hostRef}
      {...props}
      className={cn(
        'fixed top-0 left-0 m-0 min-w-max overflow-visible border-0 p-0 text-inherit data-[clipped]:pointer-events-none data-[clipped]:invisible',
        className
      )}
      style={{ transform: PARKED, ...style }}
    >
      {children}
    </div>,
    container
  );
}
