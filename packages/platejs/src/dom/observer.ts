import {
  readShadowAwareSelectionPoints,
  type ShadowAwareSelectionPoints,
} from './foreign-surface';
import {
  getSelectionForEditable,
  sameDOMSelectionPoints,
  writeEditableDOMSelection,
} from './selection-writes';
import type { ForeignSurfaceRegistry } from './types';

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

export function createDOMObserver(): DOMObserver {
  let host: HTMLElement | null = null;
  let focusMarkedAt = 0;
  let prev: ShadowAwareSelectionPoints | null = null;
  const sample = (): ShadowAwareSelectionPoints | null =>
    host
      ? readShadowAwareSelectionPoints(
          host,
          getSelectionForEditable(host),
          undefined,
          prev?.anchor ?? null
        )
      : null;
  return {
    connect(targetHost) {
      host = targetHost;
    },
    disconnect() {
      host = null;
    },
    isSpuriousFocusReset(next) {
      if (!host || !next || !prev || Date.now() - focusMarkedAt > 200) {
        return false;
      }
      const [an, ao] = next.anchor;
      return (
        an === next.focus[0] &&
        !ao &&
        !next.focus[1] &&
        (an === host || an === host.firstChild) &&
        !sameDOMSelectionPoints(prev, next)
      );
    },
    noteFocus() {
      focusMarkedAt = Date.now();
    },
    readSelection(live = sample()) {
      if (!live || (prev && sameDOMSelectionPoints(prev, live))) return false;
      prev = live;
      return true;
    },
    sample,
    writeSelection(aN, aO, fN, fO, options) {
      if (!host) return false;
      const win = host.ownerDocument.defaultView;
      const { scrollTop } = host;
      const prevY = win?.scrollY;
      const wrote = writeEditableDOMSelection(host, aN, aO, fN, fO, {
        ...options,
        resetRanges: options?.force,
      });
      if (host.scrollTop !== scrollTop) host.scrollTop = scrollTop;
      if (prevY !== undefined && win && win.scrollY !== prevY) {
        win.scrollTo?.({ behavior: 'instant' as ScrollBehavior, top: prevY });
      }
      if (wrote) prev = sample() ?? { anchor: [aN, aO], focus: [fN, fO] };
      return wrote;
    },
  };
}
