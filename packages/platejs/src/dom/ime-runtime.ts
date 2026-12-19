import {
  type Editor,
  HistoryReplayPort,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
} from '../core';
import { readEditableDOMSelectionRange } from './selection-writes';
import type { MountedBlockSlotView } from './types';

/** Mutable state tracking an active IME composition lease on a block. */
export interface CompositionLeaseState {
  active: boolean;
  blockIndex: number;
  bufferedData: string;
  deferredResync: boolean;
  epoch: number;
  startPoint: Point | null;
}

/** DOM and editor callbacks required by the IME composition runtime. */
export interface ImeRuntimeContext {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly fromDOMPoint: (node: Node, offset: number) => Point | null;
  readonly getActiveTextPoint: () => Point | null;
  readonly resyncBlock: (blockIndex: number) => void;
  readonly root?: string;
  readonly slotView: MountedBlockSlotView;
  readonly syncSelectionToDOM: () => void;
}

/** Guards against handling keydown shortcuts during IME composition (standard + Safari/Android keyCode 229). */
export function isComposingKeyEvent(
  event:
    | {
        readonly isComposing?: boolean;
        readonly key?: string;
        readonly keyCode?: number;
        readonly nativeEvent?: {
          readonly isComposing?: boolean;
          readonly keyCode?: number;
        };
      }
    | null
    | undefined,
  composing = false
): boolean {
  if (!event) return Boolean(composing);
  return Boolean(
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.key === 'Process' ||
    Reflect.get(event, 'keyCode') === 229 ||
    event.nativeEvent?.keyCode === 229 ||
    composing
  );
}

/** CM6-style short-delay flush scheduler for iOS Safari composing deletes. */
export function scheduleFlushSoon(fn: () => void, delayMs = 20): () => void {
  const id = setTimeout(fn, delayMs);
  return () => clearTimeout(id);
}

/** CM6-style RAF backoff for Android Gboard Enter/Backspace key handling. */
export function delayAndroidKey(fn: () => void): () => void {
  const raf = globalThis.requestAnimationFrame;
  if (typeof raf === 'function') {
    const id = raf(() => fn());
    return () => globalThis.cancelAnimationFrame?.(id);
  }
  const id = setTimeout(fn, 16);
  return () => clearTimeout(id);
}

/** Measures the current caret viewport rect for scroll-into-view and bidi positioning. */
export function getCaretViewportRect(editable: HTMLElement): DOMRect | null {
  const range = readEditableDOMSelectionRange(editable, 0);
  if (!range) return null;
  if (!editable.contains(range.startContainer)) return null;
  const rects = range.getClientRects?.();
  if (rects && rects.length > 0) {
    const first = rects[0];
    if (first.height > 0 || first.width > 0) return first;
  }
  const rect = range.getBoundingClientRect?.();
  if (rect && (rect.height > 0 || rect.width > 0)) return rect;
  const fallbackEl =
    range.startContainer.nodeType === 1
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  return fallbackEl?.getBoundingClientRect?.() ?? null;
}

const scrollContainerCache = new WeakMap<
  HTMLElement,
  {
    readonly container: HTMLElement | null;
    readonly parent: HTMLElement | null;
  }
>();

function findNearestScrollableContainer(
  editable: HTMLElement
): HTMLElement | null {
  const cached = scrollContainerCache.get(editable);
  if (
    cached &&
    cached.parent === editable.parentElement &&
    (cached.container === null || cached.container.isConnected)
  ) {
    return cached.container;
  }
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  let cur: HTMLElement | null = editable;
  let found: HTMLElement | null = null;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    const ov = win?.getComputedStyle?.(cur)?.overflowY;
    if (
      (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
      cur.scrollHeight > cur.clientHeight + 1
    ) {
      found = cur;
      break;
    }
    cur = cur.parentElement;
  }
  if (editable.isConnected) {
    scrollContainerCache.set(editable, {
      container: found,
      parent: editable.parentElement,
    });
  }
  return found;
}

/** Scrolls `scrollContainer` minimally so the active caret stays visible with `marginPx` padding. */
export function ensureSelectionVisible(
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 24
): void {
  const caretRect = getCaretViewportRect(editable);
  if (!caretRect) return;
  const container = scrollContainer ?? findNearestScrollableContainer(editable);
  if (container) {
    const box = container.getBoundingClientRect?.();
    if (!box || box.height <= 0) return;
    const effectiveMargin = Math.max(
      0,
      Math.min(marginPx, Math.max(0, (box.height - caretRect.height) / 2))
    );
    if (caretRect.top < box.top + effectiveMargin) {
      container.scrollTop -= box.top + effectiveMargin - caretRect.top;
    } else if (caretRect.bottom > box.bottom - effectiveMargin) {
      container.scrollTop += caretRect.bottom - (box.bottom - effectiveMargin);
    }
    return;
  }
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const scrollingEl = doc.scrollingElement as HTMLElement | null;
  if (
    win &&
    win.innerHeight > 0 &&
    scrollingEl &&
    scrollingEl.scrollHeight > win.innerHeight + 1
  ) {
    const effectiveMargin = Math.max(
      0,
      Math.min(marginPx, Math.max(0, (win.innerHeight - caretRect.height) / 2))
    );
    if (caretRect.top < effectiveMargin) {
      win.scrollBy(0, caretRect.top - effectiveMargin);
    } else if (caretRect.bottom > win.innerHeight - effectiveMargin) {
      win.scrollBy(0, caretRect.bottom - (win.innerHeight - effectiveMargin));
    }
    return;
  }
  const fallback = editable.parentElement;
  if (!fallback) return;
  const box = fallback.getBoundingClientRect?.();
  if (!box || box.height <= 0) return;
  const effectiveMargin = Math.max(
    0,
    Math.min(marginPx, Math.max(0, (box.height - caretRect.height) / 2))
  );
  if (caretRect.top < box.top + effectiveMargin) {
    fallback.scrollTop -= box.top + effectiveMargin - caretRect.top;
  } else if (caretRect.bottom > box.bottom - effectiveMargin) {
    fallback.scrollTop += caretRect.bottom - (box.bottom - effectiveMargin);
  }
}

/** Creates an inactive initial IME composition lease state object. */
export function createCompositionLease(): CompositionLeaseState {
  return {
    active: false,
    blockIndex: -1,
    bufferedData: '',
    deferredResync: false,
    epoch: 0,
    startPoint: null,
  };
}

/** Handles Safari autocorrect (`insertReplacementText`), CJK/Android composition, and mobile undo/redo. */
export function handleBeforeInputIme(
  event: InputEvent,
  lease: CompositionLeaseState,
  ctx: ImeRuntimeContext
): boolean {
  const { inputType } = event;

  if (inputType === 'historyUndo' || inputType === 'historyRedo') {
    // native-override: route mobile browser history beforeinput to document session undo/redo stack
    event.preventDefault();
    const history = ctx.editor.getPort(HistoryReplayPort);
    if (history) {
      if (inputType === 'historyUndo') history.undo();
      else history.redo();
      ctx.syncSelectionToDOM();
    }
    return true;
  }

  if (
    inputType === 'insertCompositionText' ||
    inputType === 'deleteCompositionText'
  ) {
    if (!lease.active) {
      lease.active = true;
      lease.epoch += 1;
      lease.startPoint = ctx.getActiveTextPoint();
      lease.blockIndex = lease.startPoint?.path[0] ?? 0;
      ctx.slotView.pinBlock?.(lease.blockIndex, 'composition');
    }
    lease.bufferedData =
      inputType === 'deleteCompositionText' ? '' : (event.data ?? '');
    return true;
  }

  if (inputType === 'insertReplacementText') {
    const replacement =
      event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
    const targetRanges =
      typeof event.getTargetRanges === 'function'
        ? event.getTargetRanges()
        : [];
    let startPt: Point | null = null;
    let endPt: Point | null = null;
    if (targetRanges.length > 0) {
      const tr = targetRanges[0];
      startPt = ctx.fromDOMPoint(tr.startContainer, tr.startOffset);
      endPt = ctx.fromDOMPoint(tr.endContainer, tr.endOffset);
    }
    if (!startPt || !endPt) {
      const pt = ctx.getActiveTextPoint();
      if (!pt) return false;
      startPt = pt;
      endPt = pt;
    }
    if (pathEquals(startPt.path, endPt.path)) {
      // native-override: apply Safari autocorrect replacement through document transaction to preserve model parity
      event.preventDefault();
      const fromOff = Math.min(startPt.offset, endPt.offset);
      const delLen = Math.max(0, Math.abs(endPt.offset - startPt.offset));
      const leaf = ctx.editor.read.node(startPt.path, ctx.root);
      if (!leaf || !isTextNode(leaf)) return true;
      const clampedDel = Math.min(
        delLen,
        Math.max(0, leaf.text.length - fromOff)
      );
      const nextCaretOff = fromOff + replacement.length;
      const targetPath: Path = startPt.path;
      const committed = ctx.editor.tx(
        (tx) => {
          if (clampedDel > 0) {
            tx.deleteText(targetPath, fromOff, clampedDel, ctx.root);
          }
          if (replacement.length > 0) {
            tx.insertText(targetPath, fromOff, replacement, ctx.root);
          }
          tx.setSelection({
            anchor: { offset: nextCaretOff, path: targetPath },
            focus: { offset: nextCaretOff, path: targetPath },
            kind: 'text',
            ...(ctx.root !== undefined ? { root: ctx.root } : {}),
          });
        },
        { merge: false, origin: 'dom:autocorrect' }
      );
      if (!committed) {
        ctx.resyncBlock(targetPath[0] ?? 0);
      }
      ctx.syncSelectionToDOM();
      return true;
    }
  }

  return false;
}
