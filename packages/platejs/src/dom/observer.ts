import {
  collectShadowRoots,
  readShadowAwareSelectionPoints,
  type ShadowAwareSelectionPoints,
} from './foreign-surface';
import { getActiveElement } from './platform';
import {
  getSelectionForEditable,
  writeEditableDOMSelection,
} from './selection-writes';
import type { ForeignSurfaceRegistry } from './types';

/** Cached DOM selection endpoints mirrored by DOMObserver. */
export interface DOMSelectionState {
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
}

/** Input backend interface for contenteditable default and optional EditContext plug-in. */
export interface InputBackend {
  readonly attach: (host: HTMLElement) => () => void;
  readonly isComposing: () => boolean;
  readonly kind: 'contenteditable' | 'edit-context';
  readonly syncSelection: () => void;
}

/** Journaled DOM mutation and echo-cached selection observer for an editable host. */
export interface DOMObserver {
  readonly clear: () => void;
  readonly connect: (
    host: HTMLElement,
    shadowRoots?: () => readonly ShadowRoot[],
    onMutations?: (records: readonly MutationRecord[]) => void
  ) => void;
  readonly disconnect: () => void;
  readonly flush: () => readonly MutationRecord[];
  readonly flushSoon: (delayMs?: number) => void;
  readonly ignore: <T>(write: () => T) => T;
  readonly isSpuriousFocusReset: (
    next: ShadowAwareSelectionPoints | null
  ) => boolean;
  readonly noteFocus: () => void;
  readonly readSelection: (pre?: ShadowAwareSelectionPoints | null) => boolean;
  readonly sample: () => ShadowAwareSelectionPoints | null;
  readonly selection: DOMSelectionState;
  readonly writeSelection: (
    anchorNode: Node,
    anchorOffset: number,
    focusNode: Node,
    focusOffset: number,
    options?: {
      readonly backward?: boolean;
      readonly force?: boolean;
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
    if (media?.[m]) media[m]('change', update);
    else media?.[on ? 'addListener' : 'removeListener']?.(update);
    win[m]('beforeprint', update);
    win[m]('afterprint', update);
  };
  cb(Boolean(media?.matches));
  bind(true);
  return () => bind(false);
}

const MUTATION_OPTIONS: MutationObserverInit = {
  characterData: true,
  characterDataOldValue: true,
  childList: true,
  subtree: true,
};

/** Creates a journaled DOMObserver that tracks mutations and selection without observing attributes. */
export function createDOMObserver(): DOMObserver {
  let host: HTMLElement | null = null;
  let mo: MutationObserver | null = null;
  let getShadowRoots: (() => readonly ShadowRoot[]) | undefined;
  let mutationCb: ((records: readonly MutationRecord[]) => void) | undefined;
  let ignoreDepth = 0;
  let focusMarkedAt = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const journal: MutationRecord[] = [];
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
          getShadowRoots ? getShadowRoots() : collectShadowRoots(host),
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
  const stop = () => {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  };
  const drain = () => {
    const r = mo?.takeRecords();
    if (r?.length) journal.push(...r);
  };
  const flush = (): readonly MutationRecord[] => {
    stop();
    if (!ignoreDepth) drain();
    if (!journal.length) return [];
    const batch = journal.splice(0);
    mutationCb?.(batch);
    return batch;
  };
  const obs: DOMObserver = {
    get selection() {
      return sel;
    },
    clear() {
      stop();
      journal.length = 0;
      mo?.takeRecords();
    },
    connect(targetHost, shadowRoots, onMutations) {
      obs.disconnect();
      host = targetHost;
      getShadowRoots = shadowRoots;
      mutationCb = onMutations;
      const MO =
        targetHost.ownerDocument.defaultView?.MutationObserver ??
        globalThis.MutationObserver;
      if (typeof MO === 'function') {
        mo = new MO((records) => {
          if (ignoreDepth || !records.length) return;
          journal.push(...records);
          if (mutationCb) flush();
        });
        mo.observe(targetHost, MUTATION_OPTIONS);
      }
    },
    disconnect() {
      obs.clear();
      mo?.disconnect();
      mo = null;
      host = null;
      getShadowRoots = undefined;
      mutationCb = undefined;
      ignoreDepth = 0;
    },
    flush,
    flushSoon(delayMs = 20) {
      stop();
      flushTimer = setTimeout(flush, delayMs);
    },
    ignore<T>(write: () => T): T {
      if (!ignoreDepth) drain();
      ignoreDepth += 1;
      try {
        return write();
      } finally {
        ignoreDepth -= 1;
        if (!ignoreDepth) {
          mo?.takeRecords();
          if (journal.length && mutationCb) obs.flushSoon(0);
        }
      }
    },
    isSpuriousFocusReset: (next) =>
      !!host &&
      !!next &&
      !!sel.anchorNode &&
      Date.now() - focusMarkedAt <= 200 &&
      next.anchor[0] === next.focus[0] &&
      !next.anchor[1] &&
      !next.focus[1] &&
      (next.anchor[0] === host || next.anchor[0] === host.firstChild) &&
      !same(next),
    noteFocus() {
      focusMarkedAt = Date.now();
    },
    readSelection(pre) {
      const live = pre !== undefined ? pre : sample();
      if (!live || same(live)) return false;
      setSel(live.anchor, live.focus);
      return true;
    },
    sample,
    writeSelection(aN, aO, fN, fO, options) {
      const target = host;
      if (!target) return false;
      const doc = target.ownerDocument;
      const win = doc.defaultView;
      const active = getActiveElement(doc);
      if (!options?.force && active !== target && !target.contains(active)) {
        return false;
      }
      const prevTop = target.scrollTop;
      const prevY = win?.scrollY;
      const wrote = obs.ignore(() =>
        writeEditableDOMSelection(target, aN, aO, fN, fO, {
          backward: options?.backward,
          foreignSurfaces: options?.foreignSurfaces,
          resetRanges: options?.force,
        })
      );
      if (target.scrollTop !== prevTop) target.scrollTop = prevTop;
      if (prevY !== undefined && win && win.scrollY !== prevY) {
        win.scrollTo?.({ behavior: 'instant' as ScrollBehavior, top: prevY });
      }
      if (wrote) {
        const live = sample();
        setSel(live ? live.anchor : [aN, aO], live ? live.focus : [fN, fO]);
      }
      return wrote;
    },
  };
  return obs;
}
