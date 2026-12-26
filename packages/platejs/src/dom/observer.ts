import {
  collectShadowRoots,
  readShadowAwareSelectionPoints,
  type ShadowAwareSelectionPoints,
} from './foreign-surface';
import {
  getSelectionForEditable,
  writeEditableDOMSelection,
} from './selection-writes';
import type { ForeignSurfaceRegistry } from './types';

/** Cached DOM selection endpoints mirrored by DOMObserver. */
interface DOMSelectionState {
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
}

/** Echo-cached DOM selection observer for an editable host. */
export interface DOMObserver {
  readonly connect: (host: HTMLElement) => void;
  readonly disconnect: () => void;
  readonly isSpuriousFocusReset: (
    next: ShadowAwareSelectionPoints | null
  ) => boolean;
  readonly noteFocus: () => void;
  readonly readSelection: (pre?: ShadowAwareSelectionPoints | null) => boolean;
  readonly sample: () => ShadowAwareSelectionPoints | null;
  readonly writeSelection: (
    anchorNode: Node,
    anchorOffset: number,
    focusNode: Node,
    focusOffset: number,
    options?: {
      readonly assoc?: -1 | 1;
      readonly backward?: boolean;
      readonly force?: boolean | 'repaint';
      readonly foreignSurfaces?: ForeignSurfaceRegistry;
    }
  ) => boolean;
}

export const getComposedEventTarget = (event: Event): EventTarget | null =>
  event.composedPath?.()[0] ?? event.target;

export function observePrintMedia(
  win: Window | null | undefined,
  cb: (printing: boolean) => void
): () => void {
  if (!win) return () => {};
  const media = win.matchMedia?.('print');
  const update = (e: Event) =>
    cb(
      e.type === 'beforeprint' ||
        (e.type === 'change' && Boolean(media?.matches))
    );
  const bind = (on: boolean) => {
    const m = on ? 'addEventListener' : 'removeEventListener';
    media?.[m]?.('change', update);
    win[m]('beforeprint', update);
    win[m]('afterprint', update);
  };
  cb(Boolean(media?.matches));
  bind(true);
  return () => bind(false);
}

/** Creates an echo-cached selection observer for an editable host. */
export function createDOMObserver(): DOMObserver {
  let host: HTMLElement | null = null;
  let focusMarkedAt = 0;
  const sel: DOMSelectionState = {
    anchorNode: null,
    anchorOffset: 0,
    focusNode: null,
    focusOffset: 0,
  };
  const sample = (): ShadowAwareSelectionPoints | null =>
    host
      ? readShadowAwareSelectionPoints(
          host,
          getSelectionForEditable(host),
          collectShadowRoots(host),
          sel.anchorNode ? [sel.anchorNode, sel.anchorOffset] : null
        )
      : null;
  const same = (b: ShadowAwareSelectionPoints) =>
    sel.anchorNode === b.anchor[0] &&
    sel.anchorOffset === b.anchor[1] &&
    sel.focusNode === b.focus[0] &&
    sel.focusOffset === b.focus[1];
  const setSel = (a: readonly [Node, number], f: readonly [Node, number]) => {
    sel.anchorNode = a[0];
    sel.anchorOffset = a[1];
    sel.focusNode = f[0];
    sel.focusOffset = f[1];
  };
  const obs: DOMObserver = {
    connect(targetHost) {
      host = targetHost;
    },
    disconnect() {
      host = null;
    },
    isSpuriousFocusReset: (next) =>
      Boolean(
        host &&
        next &&
        sel.anchorNode &&
        Date.now() - focusMarkedAt <= 200 &&
        next.anchor[0] === next.focus[0] &&
        !next.anchor[1] &&
        !next.focus[1] &&
        (next.anchor[0] === host || next.anchor[0] === host.firstChild) &&
        !same(next)
      ),
    noteFocus() {
      focusMarkedAt = Date.now();
    },
    readSelection(live = sample()) {
      if (!live || same(live)) return false;
      setSel(live.anchor, live.focus);
      return true;
    },
    sample,
    writeSelection(aN, aO, fN, fO, options) {
      if (!host) return false;
      const target = host;
      const win = target.ownerDocument.defaultView;
      const prevTop = target.scrollTop;
      const prevY = win?.scrollY;
      const wrote = writeEditableDOMSelection(target, aN, aO, fN, fO, {
        ...options,
        resetRanges: options?.force,
      });
      if (target.scrollTop !== prevTop) target.scrollTop = prevTop;
      if (prevY !== undefined && win && win.scrollY !== prevY) {
        win.scrollTo?.({ behavior: 'instant' as ScrollBehavior, top: prevY });
      }
      if (wrote) {
        const live = sample();
        setSel(live?.anchor ?? [aN, aO], live?.focus ?? [fN, fO]);
      }
      return wrote;
    },
  };
  return obs;
}
